"""Runs a build's latest code for real, in the sandbox (on demand, from the UI's Run button).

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

import httpx
from psycopg.rows import *

from app.allowlist import *
from app.config import *
from app.db import *
from app.logs import *
from app.models import *
from app.registry import *

__all__ = ["RUN_COMMAND", "start_execution", "execution_state", "egress_hosts"]

RUN_COMMAND = "run main()"
ASK_COMMAND = "ask"
_running: dict = {}      # run_id -> (start time, revision, question), for executions in progress
_tasks: set = set()
_egress_tokens: dict = {}   # one-time token -> hosts this run may reach (the URLs in its code)


def egress_hosts(token: str) -> list[str] | None:
    """For the egress proxy: the extra hosts a run may reach. None if the token is unknown."""
    return _egress_tokens.get(token)


def _command(revision: int, question: str | None) -> str:
    return f"{ASK_COMMAND} (revision {revision}): {question}" if question else f"{RUN_COMMAND} (revision {revision})"


async def _execute(run_id, code: str, revision: int, question: str | None) -> None:
    current_run_id.set(run_id)
    # This run may reach the hosts written in its code, plus the egress registry (and the
    # default sites, which the proxy knows itself). Register
    # them under a fresh token for the egress proxy; it's forgotten when the run ends.
    token = secrets.token_urlsafe(18)
    _egress_tokens[token] = list(dict.fromkeys(hosts_in_code(code) + registered_hosts()))
    try:
        async with httpx.AsyncClient(timeout=None, proxy=settings.sandbox_proxy) as client:   # sandbox enforces its own limit
            response = await client.post(f"{settings.sandbox_url}/run", json={
                "code": code,
                "question": question,
                "agent_model": settings.agent_model,
                "api_key": settings.agent_run_api_key or settings.anthropic_api_key,
                "egress_token": token,
            })
            response.raise_for_status()
            result = response.json()
    except Exception as exc:
        result = {"exit_code": None, "stdout": "", "stderr": f"Could not run in the sandbox: {exc!r}",
                  "duration_ms": None}
        await log_error("executor", exc)
    trace = result.get("trace")
    await log_sandbox_result(command=_command(revision, question), exit_code=result["exit_code"],
                             stdout=result["stdout"], stderr=result["stderr"], duration_ms=result["duration_ms"],
                             trace=trace, cost_usd=trace_cost(trace))
    _running.pop(str(run_id), None)
    _egress_tokens.pop(token, None)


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


def start_execution(run_id, code: str, revision: int, question: str | None = None) -> bool:
    """Start running the code. False if this run is already executing."""
    if str(run_id) in _running:
        return False
    _running[str(run_id)] = (datetime.datetime.now(datetime.timezone.utc), revision, question)
    task = asyncio.create_task(_execute(run_id, code, revision, question))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return True


async def execution_state(run_id) -> dict | None:
    """In progress, the latest finished run, or None if the code was never run."""
    if str(run_id) in _running:
        started_at, revision, question = _running[str(run_id)]
        return {"state": "running", "started_at": started_at, "revision": revision, "question": question}
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT command, created_at, exit_code, stdout, stderr, duration_ms, trace,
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
