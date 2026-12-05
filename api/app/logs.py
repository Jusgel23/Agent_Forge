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
    "log_model_call",
    "log_tool_call",
    "log_sandbox_result",
    "log_feedback",
    "log_error",
    "get_run",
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
                     finished: bool = False) -> None:
    """Set the run's status. output/code are only overwritten when given."""
    await _write(
        """UPDATE logs.runs
           SET status = %(status)s,
               output = coalesce(%(output)s, output),
               code = coalesce(%(code)s, code),
               finished_at = CASE WHEN %(finished)s THEN now() ELSE finished_at END
           WHERE run_id = %(run_id)s""",
        {"run_id": run_id, "status": status, "output": output, "code": code, "finished": finished},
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


async def log_model_call(*, agent: str, model: str, prompt=None, response=None, response_text=None,
                         latency_ms=None, input_tokens=None, output_tokens=None, error=None) -> None:
    await _write(
        """INSERT INTO logs.model_calls
             (run_id, agent, model, prompt, response, response_text, latency_ms, input_tokens, output_tokens, error)
           VALUES (%(run_id)s, %(agent)s, %(model)s, %(prompt)s, %(response)s, %(response_text)s,
                   %(latency_ms)s, %(input_tokens)s, %(output_tokens)s, %(error)s)""",
        {
            "run_id": current_run_id.get(), "agent": agent, "model": model,
            "prompt": _json(prompt), "response": _json(response), "response_text": response_text,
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


async def log_sandbox_result(*, command: str, exit_code, stdout: str, stderr: str, duration_ms) -> None:
    await _write(
        """INSERT INTO logs.sandbox_results (run_id, command, exit_code, stdout, stderr, duration_ms)
           VALUES (%(run_id)s, %(command)s, %(exit_code)s, %(stdout)s, %(stderr)s, %(duration_ms)s)""",
        {"run_id": current_run_id.get(), "command": command, "exit_code": exit_code,
         "stdout": stdout, "stderr": stderr, "duration_ms": duration_ms},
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


async def get_run(run_id) -> dict | None:
    """The run row plus its full timeline, for the GET /runs/{id} endpoint."""
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        run = await (await cursor.execute("SELECT * FROM logs.runs WHERE run_id = %s", (run_id,))).fetchone()
        if run is None:
            return None
        timeline = await (await cursor.execute(
            "SELECT at, kind, summary FROM logs.timeline WHERE run_id = %s ORDER BY at", (run_id,)
        )).fetchall()
    return {**run, "timeline": timeline}
