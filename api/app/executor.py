"""Runs a build's latest code for real, in the sandbox (on demand, from the UI's Run button).

The sandbox executes the agent's main() with network access only through the egress
allowlist proxy. A run takes minutes on CPU, so it happens in the background; the run
payload reports it as running until the result is logged to logs.sandbox_results.
Each result records which revision of the code was run, e.g. "run main() (revision 2)".
"""

import asyncio
import datetime
import re

import httpx
from psycopg.rows import *

from app.config import *
from app.db import *
from app.logs import *

__all__ = ["RUN_COMMAND", "start_execution", "execution_state"]

RUN_COMMAND = "run main()"
_running: dict = {}      # run_id -> (start time, revision), for executions in progress
_tasks: set = set()


async def _execute(run_id, code: str, revision: int) -> None:
    current_run_id.set(run_id)
    try:
        async with httpx.AsyncClient(timeout=None, proxy=settings.sandbox_proxy) as client:   # sandbox enforces its own limit
            response = await client.post(f"{settings.sandbox_url}/run", json={
                "code": code,
                "agent_model": settings.agent_model,
                "api_key": settings.agent_run_api_key or settings.anthropic_api_key,
            })
            response.raise_for_status()
            result = response.json()
    except Exception as exc:
        result = {"exit_code": None, "stdout": "", "stderr": f"Could not run in the sandbox: {exc!r}",
                  "duration_ms": None}
        await log_error("executor", exc)
    await log_sandbox_result(command=f"{RUN_COMMAND} (revision {revision})", exit_code=result["exit_code"],
                             stdout=result["stdout"], stderr=result["stderr"], duration_ms=result["duration_ms"])
    _running.pop(str(run_id), None)


def start_execution(run_id, code: str, revision: int) -> bool:
    """Start running the code. False if this run is already executing."""
    if str(run_id) in _running:
        return False
    _running[str(run_id)] = (datetime.datetime.now(datetime.timezone.utc), revision)
    task = asyncio.create_task(_execute(run_id, code, revision))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return True


async def execution_state(run_id) -> dict | None:
    """In progress, the latest finished run, or None if the code was never run."""
    if str(run_id) in _running:
        started_at, revision = _running[str(run_id)]
        return {"state": "running", "started_at": started_at, "revision": revision}
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT command, created_at, exit_code, stdout, stderr, duration_ms FROM logs.sandbox_results
               WHERE run_id = %s AND command LIKE %s ORDER BY id DESC LIMIT 1""", (run_id, f"{RUN_COMMAND}%"))
        row = await cursor.fetchone()
    if not row:
        return None
    match = re.search(r"revision (\d+)", row.pop("command"))
    return {"state": "done", "revision": int(match.group(1)) if match else None, **row}
