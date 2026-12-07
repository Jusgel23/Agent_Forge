"""Writes to the logs schema in Postgres.

The current run's ID lives in a context variable. Set it once at the start of a
build and every log call inside that build (model calls, tool calls, errors)
picks it up automatically, without passing run_id through every function.

Logging must never break a build, so write failures are printed and swallowed.
"""

import sys
import traceback
import uuid
from contextvars import *

from psycopg.rows import *
from psycopg.types.json import *

from app.db import *

__all__ = [
    "current_run_id",
    "start_run",
    "update_run",
    "start_step",
    "finish_step",
    "close_open_steps",
    "log_model_call",
    "log_tool_call",
    "log_sandbox_result",
    "log_feedback",
    "log_error",
    "get_run",
    "list_runs",
    "run_ids_with_status",
    "get_run_logs",
    "get_model_call",
]

current_run_id: ContextVar = ContextVar("current_run_id", default=None)


async def _write(sql: str, params: dict) -> None:
    try:
        async with pool.connection() as conn:
            await conn.execute(sql, params)
    except Exception as exc:  # never let logging take a build down
        print(f"[logs] write failed: {exc!r}", file=sys.stderr)


def _json(value):
    return None if value is None else Jsonb(value)


async def start_run(description: str) -> uuid.UUID:
    run_id = uuid.uuid4()
    current_run_id.set(run_id)
    await _write(
        "INSERT INTO logs.runs (run_id, description) VALUES (%(run_id)s, %(description)s)",
        {"run_id": run_id, "description": description},
    )
    return run_id


async def update_run(run_id, status: str, *, output: str | None = None, code: str | None = None,
                     finished: bool = False, reopened: bool = False) -> None:
    """Set the run's status. output/code are only overwritten when given.
    finished stamps finished_at; reopened clears it (an approved build got more feedback)."""
    await _write(
        """UPDATE logs.runs
           SET status = %(status)s,
               output = coalesce(%(output)s, output),
               code = coalesce(%(code)s, code),
               finished_at = CASE WHEN %(finished)s THEN now()
                                  WHEN %(reopened)s THEN NULL
                                  ELSE finished_at END
           WHERE run_id = %(run_id)s""",
        {"run_id": run_id, "status": status, "output": output, "code": code,
         "finished": finished, "reopened": reopened},
    )


async def start_step(node: str, input=None) -> int | None:
    """Record that a graph node started. Returns the row id for finish_step."""
    try:
        async with pool.connection() as conn:
            cursor = await conn.execute(
                """INSERT INTO logs.graph_steps (run_id, node, status, input)
                   VALUES (%s, %s, 'running', %s) RETURNING id""",
                (current_run_id.get(), node, _json(input)),
            )
            return (await cursor.fetchone())[0]
    except Exception as exc:
        print(f"[logs] write failed: {exc!r}", file=sys.stderr)
        return None


async def finish_step(step_id: int | None, status: str, output=None) -> None:
    if step_id is None:
        return
    await _write(
        """UPDATE logs.graph_steps SET status = %(status)s, output = %(output)s, finished_at = now()
           WHERE id = %(id)s""",
        {"id": step_id, "status": status, "output": _json(output)},
    )


async def close_open_steps(run_id) -> None:
    """Mark steps that never finished (the api restarted mid-step) as interrupted."""
    await _write(
        """UPDATE logs.graph_steps SET status = 'interrupted', finished_at = now()
           WHERE run_id = %(run_id)s AND status = 'running'""",
        {"run_id": run_id},
    )


async def log_model_call(*, agent: str, model: str, prompt=None, response=None, response_text=None,
                         thinking=None, cost_usd=None, latency_ms=None, input_tokens=None,
                         output_tokens=None, error=None) -> None:
    await _write(
        """INSERT INTO logs.model_calls
             (run_id, agent, model, prompt, response, response_text, thinking, cost_usd,
              latency_ms, input_tokens, output_tokens, error)
           VALUES (%(run_id)s, %(agent)s, %(model)s, %(prompt)s, %(response)s, %(response_text)s,
                   %(thinking)s, %(cost_usd)s, %(latency_ms)s, %(input_tokens)s, %(output_tokens)s, %(error)s)""",
        {
            "run_id": current_run_id.get(), "agent": agent, "model": model,
            "prompt": _json(prompt), "response": _json(response), "response_text": response_text,
            "thinking": thinking, "cost_usd": cost_usd,
            "latency_ms": latency_ms, "input_tokens": input_tokens, "output_tokens": output_tokens,
            "error": error,
        },
    )


async def log_tool_call(*, agent: str, tool: str, args=None, result=None, latency_ms=None, error=None) -> None:
    await _write(
        """INSERT INTO logs.tool_calls (run_id, agent, tool, args, result, latency_ms, error)
           VALUES (%(run_id)s, %(agent)s, %(tool)s, %(args)s, %(result)s, %(latency_ms)s, %(error)s)""",
        {
            "run_id": current_run_id.get(), "agent": agent, "tool": tool,
            "args": _json(args), "result": _json(result), "latency_ms": latency_ms, "error": error,
        },
    )


async def log_sandbox_result(*, command: str, exit_code, stdout: str, stderr: str, duration_ms,
                             trace=None, cost_usd=None, inputs=None, outputs=None) -> None:
    await _write(
        """INSERT INTO logs.sandbox_results (run_id, command, exit_code, stdout, stderr, duration_ms, trace, cost_usd,
                                             inputs, outputs)
           VALUES (%(run_id)s, %(command)s, %(exit_code)s, %(stdout)s, %(stderr)s, %(duration_ms)s,
                   %(trace)s, %(cost_usd)s, %(inputs)s, %(outputs)s)""",
        {"run_id": current_run_id.get(), "command": command, "exit_code": exit_code,
         "stdout": stdout, "stderr": stderr, "duration_ms": duration_ms,
         "trace": _json(trace), "cost_usd": cost_usd, "inputs": _json(inputs), "outputs": _json(outputs or None)},
    )


async def log_feedback(feedback: str | None, approved: bool) -> None:
    await _write(
        "INSERT INTO logs.feedback (run_id, feedback, approved) VALUES (%(run_id)s, %(feedback)s, %(approved)s)",
        {"run_id": current_run_id.get(), "feedback": feedback, "approved": approved},
    )


async def log_error(source: str, exc: BaseException) -> None:
    await _write(
        """INSERT INTO logs.errors (run_id, source, error_type, message, traceback)
           VALUES (%(run_id)s, %(source)s, %(error_type)s, %(message)s, %(traceback)s)""",
        {
            "run_id": current_run_id.get(), "source": source, "error_type": type(exc).__name__,
            "message": str(exc),
            "traceback": "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)),
        },
    )


async def get_run(run_id, include_deleted: bool = False) -> dict | None:
    """The run row plus its full timeline, for the GET /runs/{id} endpoint. Deleted agents count
    as not found unless include_deleted."""
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        run = await (await cursor.execute("SELECT * FROM logs.runs WHERE run_id = %s", (run_id,))).fetchone()
        if run is None or (run.get("deleted_at") and not include_deleted):
            return None
        timeline = await (await cursor.execute(
            "SELECT at, kind, summary FROM logs.timeline WHERE run_id = %s ORDER BY at", (run_id,)
        )).fetchall()
        steps = await (await cursor.execute(
            """SELECT id, node, status, started_at, finished_at FROM logs.graph_steps
               WHERE run_id = %s ORDER BY id""", (run_id,)
        )).fetchall()
        # What each model call thought and said (short), for the UI's Thinking panel
        thinking = await (await cursor.execute(
            """SELECT id, created_at, agent, latency_ms, input_tokens, output_tokens,
                      cost_usd::float8 AS cost_usd, thinking, left(response_text, 600) AS said, error
               FROM logs.model_calls WHERE run_id = %s ORDER BY id""", (run_id,)
        )).fetchall()
        run_cost = (await (await cursor.execute(
            "SELECT coalesce(sum(cost_usd), 0)::float8 AS c FROM logs.sandbox_results WHERE run_id = %s", (run_id,)
        )).fetchone())["c"]
        registry = await (await cursor.execute(
            """SELECT result FROM logs.tool_calls WHERE run_id = %s AND tool = 'egress_registry'
               ORDER BY id DESC LIMIT 1""", (run_id,)
        )).fetchone()
    build_cost = sum(t["cost_usd"] or 0 for t in thinking)
    return {**run, "timeline": timeline, "steps": steps, "thinking": thinking,
            "registry_outcome": registry["result"] if registry else None,
            "build_cost_usd": round(build_cost, 4), "run_cost_usd": round(run_cost, 4),
            "cost_usd": round(build_cost + run_cost, 4)}


async def run_ids_with_status(status: str) -> list:
    async with pool.connection() as conn:
        cursor = await conn.execute("SELECT run_id FROM logs.runs WHERE status = %s AND deleted_at IS NULL", (status,))
        return [row[0] for row in await cursor.fetchall()]


async def list_runs(limit: int = 50) -> list[dict]:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT run_id, status, name, description, started_at, finished_at FROM logs.runs
               WHERE deleted_at IS NULL ORDER BY started_at DESC LIMIT %s""", (limit,)
        )
        rows = await cursor.fetchall()
    from app.naming import display_name
    for r in rows:
        r["display_name"] = display_name(r["name"], r["description"])
    return rows


# What the log viewer shows for one run. Big columns (model prompts) are left out here
# and fetched one at a time with get_model_call.
_RUN_LOG_QUERIES = {
    "graph_steps": "SELECT id, node, status, started_at, finished_at, input, output FROM logs.graph_steps",
    "model_calls": """SELECT id, created_at, agent, model, latency_ms, input_tokens, output_tokens,
                             cost_usd::float8 AS cost_usd, thinking, response_text, error FROM logs.model_calls""",
    "tool_calls": "SELECT id, created_at, agent, tool, args, result, latency_ms, error FROM logs.tool_calls",
    "sandbox_results": "SELECT id, created_at, command, exit_code, stdout, stderr, duration_ms FROM logs.sandbox_results",
    "feedback": "SELECT id, created_at, feedback, approved FROM logs.feedback",
    "errors": "SELECT id, created_at, source, error_type, message, traceback FROM logs.errors",
}


async def get_run_logs(run_id) -> dict:
    out = {}
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        for name, sql in _RUN_LOG_QUERIES.items():
            await cursor.execute(f"{sql} WHERE run_id = %s ORDER BY id", (run_id,))
            out[name] = await cursor.fetchall()
    return out


async def get_model_call(call_id: int) -> dict | None:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT * FROM logs.model_calls WHERE id = %s", (call_id,))
        return await cursor.fetchone()
