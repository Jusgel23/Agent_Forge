"""Agent Forge MCP server (step 5b).

Lets MCP clients (Claude Code, Claude Desktop, ...) use Agent Forge: build an agent from
a description, review it, send feedback, approve it, and run it for real.

It is a thin layer over the api (http://api:8000), exactly like the web UI: it holds no
state of its own, and everything it does is logged by the api in Postgres.

Served over Streamable HTTP at http://localhost:8100/mcp. Add it to Claude Code with:
    claude mcp add --transport http agent-forge http://localhost:8100/mcp
"""

import asyncio
import os
import time

import httpx
from mcp.server.mcpserver import *
from mcp.server.transport_security import *

API_URL = os.getenv("API_URL", "http://api:8000")
WAIT_LIMIT_S = int(os.getenv("WAIT_LIMIT_S", "240"))   # how long a tool waits before returning "still working"
PAUSED = {"awaiting_answers", "awaiting_feedback", "approved", "failed", "interrupted"}

server = MCPServer(
    name="agent-forge",
    instructions=(
        "Agent Forge builds Pydantic AI agents from a plain-English description, checks them in a "
        "sandbox, and can run them for real. Typical flow: create_agent -> (answer_questions if it asks any) -> read the plan and code -> "
        "send_feedback (repeat as needed) -> run_agent to try it -> approve. Builds take about a "
        "minute. Specific feedback works best (\"in get_weather, also return the wind speed\")."
    ),
)


# ---------- talking to the api ----------

async def _api(method: str, path: str, **kwargs) -> dict | list:
    async with httpx.AsyncClient(base_url=API_URL, timeout=600) as client:   # asking an agent can take minutes
        response = await client.request(method, path, **kwargs)
        if response.status_code >= 400:
            try:
                detail = response.json().get("detail", response.text)
            except ValueError:
                detail = response.text
            raise ValueError(f"Agent Forge API error {response.status_code}: {detail}")
        return response.json()


def _summary(run: dict) -> dict:
    """The parts of a build an MCP client needs, without the long timeline."""
    sandbox = run.get("sandbox") or {}
    execution = run.get("execution") or {}
    return {
        "run_id": str(run["run_id"]),
        "status": run["status"],
        "revision": run.get("revision"),
        "description": run.get("description"),
        "questions": [{"question": q.get("question"), "suggested_answers": q.get("options")}
                      for q in (run.get("questions") or [])] or None,
        "plan": run.get("scope"),
        "known_resources_used": [{"kind": m.get("kind"), "name": m.get("name")} for m in (run.get("known_matches") or [])],
        "code": run.get("code"),
        "sandbox_check": {"passed": sandbox.get("ok"), "stage": sandbox.get("stage"),
                          "errors": sandbox.get("errors")} if sandbox else None,
        "run_inputs": (sandbox.get("inputs") or {}).get("properties") if sandbox else None,
        "cost_usd_estimate": run.get("cost_usd"),
        "last_run": {"state": execution.get("state"), "revision": execution.get("revision"),
                     "question": execution.get("question"),
                     "exit_code": execution.get("exit_code"), "output": execution.get("stdout"),
                     "errors": (execution.get("stderr") or "")[-3000:] or None,
                     "cost_usd_estimate": execution.get("cost_usd"),
                     "trace": _trace_steps(execution.get("trace"))} if execution else None,
        "next": _next_hint(run),
        "ui": f"http://localhost:3000 (open the build '{(run.get('description') or '')[:40]}')",
    }


def _trace_steps(trace: list | None, limit: int = 400) -> list[dict] | None:
    """A condensed run trace: thinking, tool calls with arguments, tool results, retries."""
    if not trace:
        return None
    clip = lambda v: (v if isinstance(v, str) else repr(v))[:limit]
    steps = []
    for message in trace:
        for part in message.get("parts", []):
            kind = part.get("part_kind")
            if kind == "thinking" and part.get("content"):
                steps.append({"thinking": clip(part["content"])})
            elif kind == "tool-call":
                steps.append({"tool_call": part.get("tool_name"), "args": part.get("args")})
            elif kind == "tool-return":
                steps.append({"tool_result": part.get("tool_name"), "content": clip(part.get("content"))})
            elif kind == "retry-prompt":
                steps.append({"retry": part.get("tool_name"), "reason": clip(part.get("content"))})
    return steps


def _next_hint(run: dict) -> str:
    status = run["status"]
    if status == "awaiting_answers":
        return "It has questions before planning: answer_questions with one answer per question (or skip=true)."
    if status == "awaiting_feedback":
        return "Review the plan and code. Then send_feedback, run_agent to try it, or approve."
    if status == "approved":
        return "Approved. run_agent to try it, or send_feedback to reopen it for another revision."
    if status == "failed":
        return "The build failed (see the UI's Logs tab). retry_build continues from the failed step."
    if status == "running":
        return "Still working. Call get_build again in a little while."
    return ""


async def _wait_until_paused(run_id: str) -> dict:
    """Poll until the build pauses for review (or fails), up to WAIT_LIMIT_S."""
    deadline = time.monotonic() + WAIT_LIMIT_S
    await asyncio.sleep(2)   # give the background task a moment to start
    while True:
        run = await _api("GET", f"/runs/{run_id}")
        if run["status"] in PAUSED or time.monotonic() > deadline:
            return run
        await asyncio.sleep(3)


async def _wait_for_execution(run_id: str) -> dict:
    deadline = time.monotonic() + WAIT_LIMIT_S
    await asyncio.sleep(2)
    while True:
        run = await _api("GET", f"/runs/{run_id}")
        execution = run.get("execution") or {}
        if execution.get("state") == "done" or time.monotonic() > deadline:
            return run
        await asyncio.sleep(3)


# ---------- tools ----------

@server.tool()
async def create_agent(description: str, wait: bool = True) -> dict:
    """Build a new Pydantic AI agent from a plain-English description.

    Agent Forge plans it, writes it using the current Pydantic AI docs, and checks it in a
    sandbox, then pauses for review. Works best when the description names the data
    source, the input and the output, e.g. "An agent that uses the TVmaze API to return
    the 5 highest-rated shows in a genre, each with title, rating and network."

    Args:
        description: What the agent should do.
        wait: Wait (up to a few minutes) until the first version is ready. If false,
            returns immediately with the run_id; check it with get_build.
    """
    started = await _api("POST", "/runs", json={"description": description})
    run_id = str(started["run_id"])
    if not wait:
        return {"run_id": run_id, "status": "running", "next": "Call get_build to see progress."}
    return _summary(await _wait_until_paused(run_id))


@server.tool()
async def get_build(run_id: str) -> dict:
    """Get a build's current status, plan, latest code, sandbox check, and last run result."""
    return _summary(await _api("GET", f"/runs/{run_id}"))


@server.tool()
async def list_builds(limit: int = 10) -> list[dict]:
    """List recent builds, newest first, with their status."""
    runs = await _api("GET", "/runs")
    return [{"run_id": str(r["run_id"]), "status": r["status"], "description": r["description"],
             "started_at": r["started_at"]} for r in runs[:max(1, min(limit, 50))]]


@server.tool()
async def send_feedback(run_id: str, feedback: str, wait: bool = True) -> dict:
    """Ask for changes to a build. It revises the code, re-checks it, and pauses again.

    Works on builds waiting for review, and reopens approved builds. Specific
    instructions work best ("in get_weather, also return the wind speed").

    Args:
        run_id: The build to revise.
        feedback: What to change.
        wait: Wait (up to a few minutes) for the new revision.
    """
    await _api("POST", f"/runs/{run_id}/feedback", json={"approved": False, "feedback": feedback})
    if not wait:
        return {"run_id": run_id, "status": "running", "next": "Call get_build to see progress."}
    return _summary(await _wait_until_paused(run_id))


@server.tool()
async def answer_questions(run_id: str, answers: list[str], skip: bool = False, wait: bool = True) -> dict:
    """Answer the questions a build asked before planning (status awaiting_answers).

    Args:
        run_id: The build.
        answers: One answer per question, in the order asked (a suggested answer or your own words).
        skip: Skip the questions and let it use its best judgement.
        wait: Wait (up to a few minutes) until it pauses again.
    """
    await _api("POST", f"/runs/{run_id}/answers", json={"answers": answers, "skip": skip})
    if not wait:
        return {"run_id": run_id, "status": "running", "next": "Call get_build to see progress."}
    return _summary(await _wait_until_paused(run_id))


@server.tool()
async def approve(run_id: str) -> dict:
    """Approve a build's current code and finish the build. It can be reopened later with send_feedback."""
    await _api("POST", f"/runs/{run_id}/feedback", json={"approved": True, "feedback": ""})
    return _summary(await _wait_until_paused(run_id))


@server.tool()
async def run_agent(run_id: str, question: str = "", inputs: dict | None = None, wait: bool = True) -> dict:
    """Run a build's latest code for real in the sandbox and return its output or crash.

    The agent calls Claude and its tools' APIs; network access is limited to the sites on
    Agent Forge's allowlist. If it crashes, pass the error to send_feedback to fix it.

    Args:
        run_id: The build to run.
        question: Ask the agent this (for example an edge case to test). Empty runs the
            agent's own main() with its built-in example question.
        inputs: Values for the agent's run inputs, if it has any (see run_inputs in get_build).
        wait: Wait (up to a few minutes) for the result.
    """
    await _api("POST", f"/runs/{run_id}/execute", json={"question": question, "inputs": inputs or {}})
    if not wait:
        return {"run_id": run_id, "next": "Call get_build; last_run shows the result when it finishes."}
    return _summary(await _wait_for_execution(run_id))


@server.tool()
async def list_agents() -> list[dict]:
    """List your finished (approved) agents: id, name, what each does, and whether it's a
    report agent (one fixed update) or answers questions. Use ask_agent to use one."""
    dash = await _api("GET", "/dashboard")
    builds = {b["run_id"]: b for b in dash.get("builds", [])}
    return [{"agent_id": a["run_id"], "description": (builds.get(a["run_id"]) or {}).get("description"),
             "kind": a.get("mode") or "", "total_runs": a.get("total_runs"), "last_run_at": a.get("last_run_at")}
            for a in dash.get("agents", [])]


@server.tool()
async def ask_agent(agent_id: str, question: str = "") -> dict:
    """Use one of your agents and get its answer (for example the golf stats agent or the
    Oilers agent). Leave the question empty for a report agent's regular update.

    Args:
        agent_id: From list_agents.
        question: What to ask it.
    """
    result = await _api("POST", f"/runs/{agent_id}/ask", json={"question": question or None})
    return {"answer": result.get("answer"), "error": result.get("error"),
            "charts": [o.get("url") for o in result.get("outputs") or []], "cost_usd_estimate": result.get("cost_usd")}


@server.tool()
async def retry_build(run_id: str, wait: bool = True) -> dict:
    """Continue a failed build from the step that failed (for example after a model timeout)."""
    await _api("POST", f"/runs/{run_id}/retry")
    if not wait:
        return {"run_id": run_id, "status": "running"}
    return _summary(await _wait_until_paused(run_id))


if __name__ == "__main__":
    server.run(
        transport="streamable-http",
        host="0.0.0.0",
        port=8100,
        stateless_http=True,
        json_response=True,
        # The port is published on localhost only (docker-compose.yml). Accept requests
        # addressed to it under its local names; reject anything else (DNS rebinding).
        transport_security=TransportSecuritySettings(
            allowed_hosts=["localhost:8100", "127.0.0.1:8100"],
            allowed_origins=["http://localhost:8100", "http://127.0.0.1:8100"],
        ),
    )
