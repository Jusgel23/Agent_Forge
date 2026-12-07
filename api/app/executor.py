"""Runs a build's latest code for real, in the sandbox (on demand, from the UI's Run button).
It's a small LangGraph graph (prepare -> execute -> record), checkpointed and logged like the build.

Either runs the agent's main(), or asks the agent a question you type. The sandbox
executes it with network access only through the egress allowlist proxy. A run happens
in the background; the run payload reports it as running until the result is logged to
logs.sandbox_results. Each result records the revision and the question, e.g.
"run main() (revision 2)" or "ask (revision 2): What is 100 F in Celsius?".
"""

import asyncio
import datetime
import re
import secrets
import types
import typing

import httpx
from langgraph.graph import *
from psycopg.rows import *

from app.agentcfg import *
from app.allowlist import *
from app.integrations import secrets_for_code
from app.config import *
from app.db import *
from app.files import *
from app.logs import *
from app.models import *
from app.registry import *
from app.workflow import *

__all__ = ["RUN_COMMAND", "start_execution", "execution_state", "egress_hosts", "new_egress_token",
           "drop_egress_token", "sandbox_run", "trace_cost", "live_progress", "stop_runs", "get_output"]

RUN_COMMAND = "run main()"
ASK_COMMAND = "ask"
_running: dict = {}      # run_id -> (start time, revision, question), for executions in progress
_tasks: set = set()
_egress_tokens: dict = {}   # one-time token -> hosts this run may reach (the URLs in its code)
_live: dict = {}            # run_id -> {run_key: started_at}: sandbox runs in progress (live progress, Stop)


def egress_hosts(token: str) -> list[str] | None:
    """For the egress proxy: the extra hosts a run may reach. None if the token is unknown."""
    return _egress_tokens.get(token)


def new_egress_token(code: str) -> tuple[str, list]:
    """A one-time egress token for runs of this code: the hosts written in it, plus the egress
    registry (the proxy knows the default sites itself)."""
    token = secrets.token_urlsafe(18)
    hosts = list(dict.fromkeys(hosts_in_code(code) + registered_hosts()))
    _egress_tokens[token] = hosts
    return token, hosts


def drop_egress_token(token: str) -> None:
    _egress_tokens.pop(token, None)


async def sandbox_run(run_id, code: str, question: str | None, inputs: dict | None, token: str) -> dict:
    """Run main(), or ask(question), in the sandbox with the build's documents and the given
    form inputs. Returns the sandbox's result (exit_code, stdout, stderr, duration_ms, trace).
    Uses the agent's model (Fast / Balanced / Best, or automatic) and refuses to start when the
    agent has reached its monthly budget."""
    blocked = await budget_block(run_id)
    if blocked:
        return {"exit_code": None, "stdout": "", "stderr": blocked, "duration_ms": 0, "budget_blocked": True}
    model = (await resolve_model(run_id, await build_state(run_id)))["model"]
    run_key = secrets.token_hex(12)
    _live.setdefault(str(run_id), {})[run_key] = datetime.datetime.now(datetime.timezone.utc)
    try:
        async with httpx.AsyncClient(timeout=None, proxy=settings.sandbox_proxy) as client:   # sandbox enforces its own limit
            response = await client.post(f"{settings.sandbox_url}/run", json={
                "code": code,
                "question": question,
                "inputs": inputs or None,
                "agent_model": model,
                "api_key": settings.agent_run_api_key or settings.anthropic_api_key,
                "egress_token": token,
                "run_key": run_key,
                "secrets": await secrets_for_code(code),   # only the keys this code names
                "files": await _payload(run_id),   # the build's uploaded documents (+ PDF search indexes)
            })
            response.raise_for_status()
            result = response.json()
        result["outputs"] = await _store_outputs(run_id, result.get("outputs") or [])
        return result
    except Exception as exc:
        await log_error("sandbox.run", exc)
        return {"exit_code": None, "stdout": "", "stderr": f"Could not run in the sandbox: {exc!r}",
                "duration_ms": None}
    finally:
        _live.get(str(run_id), {}).pop(run_key, None)


async def _payload(run_id) -> list[dict]:
    files = await run_files(run_id)
    await ensure_indexes(files)
    return files_payload(files)


async def _store_outputs(run_id, outputs: list) -> list[dict]:
    """Save the charts/images a run drew; returns [{id, name, mime}] (served at /outputs/<id>)."""
    import base64
    import uuid
    saved = []
    async with pool.connection() as conn:
        for out in outputs:
            output_id = uuid.uuid4()
            await conn.execute("INSERT INTO files.outputs (id, run_id, name, mime, data) VALUES (%s, %s, %s, %s, %s)",
                               (output_id, run_id, out["name"][:200], out["mime"], base64.b64decode(out["data_b64"])))
            saved.append({"id": str(output_id), "name": out["name"][:200], "mime": out["mime"],
                          "size": len(out["data_b64"]) * 3 // 4})
    return saved


async def get_output(output_id) -> dict | None:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT name, mime, data FROM files.outputs WHERE id = %s", (output_id,))
        return await cursor.fetchone()


async def live_progress(run_id, since: dict | None = None) -> dict:
    """What the agent is doing right now, for each of this agent's runs in progress."""
    keys = list(_live.get(str(run_id), {}))
    runs = []
    async with httpx.AsyncClient(timeout=10, proxy=settings.sandbox_proxy) as client:
        for key in keys:
            offset = (since or {}).get(key, 0)
            try:
                data = (await client.get(f"{settings.sandbox_url}/progress/{key}?since={offset}")).json()
            except Exception:
                continue
            runs.append({"run_key": key, "started_at": _live.get(str(run_id), {}).get(key), **data})
    return {"running": bool(keys), "runs": runs}


async def stop_runs(run_id) -> int:
    """Stop every sandbox run of this agent that's in progress. Returns how many were stopped."""
    stopped = 0
    async with httpx.AsyncClient(timeout=10, proxy=settings.sandbox_proxy) as client:
        for key in list(_live.get(str(run_id), {})):
            try:
                stopped += bool((await client.post(f"{settings.sandbox_url}/stop/{key}")).json().get("stopped"))
            except Exception:
                pass
    return stopped


def _command(revision: int, question: str | None) -> str:
    return f"{ASK_COMMAND} (revision {revision}): {question}" if question else f"{RUN_COMMAND} (revision {revision})"


# ---------- the Try it graph:  START -> tryit_prepare -> tryit_execute -> tryit_record -> END ----------

class TryItState(typing.TypedDict, total=False):
    code: str
    revision: int
    question: str | None
    inputs: dict | None  # form values for agents that declare Inputs
    token: str           # one-time egress token for this run
    hosts: list          # sites this run may reach (beyond the defaults)
    result: dict         # what the sandbox returned
    cost_usd: float | None


async def tryit_prepare(state: TryItState):
    """Work out which sites this run may reach: the hosts written in its code, plus the egress
    registry (the proxy knows the default sites itself). Register them under a fresh token."""
    token, hosts = new_egress_token(state["code"])
    return {"token": token, "hosts": hosts}


async def tryit_execute(state: TryItState):
    """Run main(), or ask the agent the question, in the sandbox."""
    try:
        result = await sandbox_run(current_run_id.get(), state["code"], state.get("question"),
                                   state.get("inputs"), state["token"])
    finally:
        drop_egress_token(state["token"])   # the token dies with the run
    return {"result": result}


async def tryit_record(state: TryItState):
    """Store the output, trace and estimated cost."""
    result = state["result"]
    trace = result.get("trace")
    cost = trace_cost(trace)
    await log_sandbox_result(command=_command(state.get("revision", 0), state.get("question")),
                             exit_code=result["exit_code"], stdout=result["stdout"], stderr=result["stderr"],
                             duration_ms=result["duration_ms"], trace=trace, cost_usd=cost,
                             inputs=state.get("inputs"), outputs=result.get("outputs"))
    return {"cost_usd": cost}


def build_tryit_graph():
    graph = StateGraph(TryItState)
    for name, fn in [("tryit_prepare", tryit_prepare), ("tryit_execute", tryit_execute),
                     ("tryit_record", tryit_record)]:
        graph.add_node(name, step(name, fn))
    graph.add_edge(START, "tryit_prepare")
    graph.add_edge("tryit_prepare", "tryit_execute")
    graph.add_edge("tryit_execute", "tryit_record")
    graph.add_edge("tryit_record", END)
    return graph


_tryit_app = None


async def _execute(run_id, code: str, revision: int, question: str | None, inputs: dict | None) -> None:
    global _tryit_app
    current_run_id.set(run_id)
    if _tryit_app is None:   # compiled on first use, sharing the build workflow's Postgres checkpointer
        _tryit_app = build_tryit_graph().compile(checkpointer=get_checkpointer())
    thread = {"configurable": {"thread_id": f"tryit:{run_id}:{secrets.token_hex(4)}"}}
    try:
        await _tryit_app.ainvoke({"code": code, "revision": revision, "question": question, "inputs": inputs}, thread)
    except Exception as exc:
        await log_error("tryit", exc)
    finally:
        _running.pop(str(run_id), None)


def trace_cost(trace) -> float | None:
    """Estimated cost of a run, from the token usage on each model response in its trace."""
    if not trace:
        return None
    total, priced = 0.0, False
    for message in trace:
        if message.get("kind") != "response":
            continue
        usage = message.get("usage") or {}
        cost = estimate_cost(message.get("model_name") or settings.agent_model, types.SimpleNamespace(
            input_tokens=usage.get("input_tokens") or 0, output_tokens=usage.get("output_tokens") or 0,
            cache_read_tokens=usage.get("cache_read_tokens") or 0))
        if cost is not None:
            total, priced = total + cost, True
    return round(total, 6) if priced else None


def start_execution(run_id, code: str, revision: int, question: str | None = None,
                    inputs: dict | None = None) -> bool:
    """Start running the code. False if this run is already executing."""
    if str(run_id) in _running:
        return False
    _running[str(run_id)] = (datetime.datetime.now(datetime.timezone.utc), revision, question, inputs)
    task = asyncio.create_task(_execute(run_id, code, revision, question, inputs))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return True


async def execution_state(run_id) -> dict | None:
    """In progress, the latest finished run, or None if the code was never run."""
    if str(run_id) in _running:
        started_at, revision, question, inputs = _running[str(run_id)]
        return {"state": "running", "started_at": started_at, "revision": revision, "question": question,
                "inputs": inputs}
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT command, created_at, exit_code, stdout, stderr, duration_ms, trace, inputs, outputs,
                      cost_usd::float8 AS cost_usd FROM logs.sandbox_results
               WHERE run_id = %s AND (command LIKE %s OR command LIKE %s) ORDER BY id DESC LIMIT 1""",
            (run_id, f"{RUN_COMMAND}%", f"{ASK_COMMAND} (%"))
        row = await cursor.fetchone()
    if not row:
        return None
    command = row.pop("command")
    match = re.search(r"revision (\d+)\)(?:: (.*))?", command, re.S)
    return {"state": "done", "revision": int(match.group(1)) if match else None,
            "question": match.group(2) if match else None, **row}
