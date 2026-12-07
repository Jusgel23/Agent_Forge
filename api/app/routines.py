"""Routines: a saved series of steps that runs on a build's agent after each new version of
its files is uploaded (or whenever you click Run now).

Each step is a question for the agent's ask(). Steps run one after another in the sandbox,
and each step is told what the earlier steps answered, so "compare it to my average" can
build on "summarize my newest round". Every step's answer, trace and cost is saved to
files.routine_runs as soon as it finishes, so the UI can show progress.

The runner is a small LangGraph graph, checkpointed and logged like the others:

    START -> routine_prepare -> routine_step --+-- more steps --> routine_step
                                               +-- done --> routine_record -> END
"""

import asyncio
import typing

from langgraph.graph import *
from psycopg.rows import *
from psycopg.types.json import *

from app.agentcfg import *
from app.db import *
from app.executor import *
from app.integrations import deliver
from app.files import *
from app.logs import *
from app.workflow import *

__all__ = ["MAX_STEPS", "get_routine", "save_routine", "start_routine", "routine_runs", "routine_running"]

MAX_STEPS = 10
CONTEXT_CHARS = 1500     # how much of each earlier answer a step is shown
_active: set = set()     # run_ids with a routine in progress (one at a time per build)
_tasks: set = set()


# ---------- storage ----------

async def get_routine(run_id) -> list[str]:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT steps FROM files.routines WHERE run_id = %s", (run_id,))
        row = await cursor.fetchone()
    return row["steps"] if row else []


async def save_routine(run_id, steps: list[str]) -> list[str]:
    steps = [s.strip() for s in steps if s and s.strip()][:MAX_STEPS]
    async with pool.connection() as conn:
        await conn.execute(
            """INSERT INTO files.routines (run_id, steps) VALUES (%s, %s)
               ON CONFLICT (run_id) DO UPDATE SET steps = EXCLUDED.steps, updated_at = now()""",
            (run_id, Jsonb(steps)))
    return steps


async def routine_runs(run_id, limit: int = 10) -> list[dict]:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT id, trigger, revision, file_versions, steps, status, results,
                      cost_usd::float8 AS cost_usd, created_at, finished_at
               FROM files.routine_runs WHERE run_id = %s ORDER BY id DESC LIMIT %s""", (run_id, limit))
        return await cursor.fetchall()


def routine_running(run_id) -> bool:
    return str(run_id) in _active


# ---------- the graph ----------

class RoutineState(typing.TypedDict, total=False):
    routine_run_id: int
    code: str
    revision: int
    steps: list
    index: int            # the next step to run
    answers: list         # short answers so far, given to later steps as context
    token: str            # one-time egress token for the whole routine
    cost_usd: float
    failed: int


def _question(steps: list, index: int, answers: list) -> str:
    """The step, plus what the earlier steps answered."""
    step_text = steps[index]
    if not answers:
        return step_text
    earlier = "\n\n".join(f"Step {i + 1}: {steps[i]}\nAnswer: {a[:CONTEXT_CHARS]}" for i, a in enumerate(answers))
    return (f"{step_text}\n\n(This is step {index + 1} of a routine. Earlier in this routine:\n\n{earlier})")


async def routine_prepare(state: RoutineState):
    token, _hosts = new_egress_token(state["code"])
    return {"token": token, "index": 0, "answers": [], "cost_usd": 0.0, "failed": 0}


async def routine_step(state: RoutineState):
    run_id = current_run_id.get()
    index = state["index"]
    result = await sandbox_run(run_id, state["code"], _question(state["steps"], index, state["answers"]),
                               None, state["token"])
    trace = result.get("trace")
    cost = trace_cost(trace) or 0.0
    ok = result.get("exit_code") == 0
    answer = (result.get("stdout") or "").strip()
    error = None if ok else ((result.get("stderr") or "").strip()[-3000:] or "The step failed.")
    await log_sandbox_result(command=f"routine step {index + 1} (revision {state.get('revision', 0)}): {state['steps'][index]}",
                             exit_code=result.get("exit_code"), stdout=result.get("stdout") or "",
                             stderr=result.get("stderr") or "", duration_ms=result.get("duration_ms"),
                             trace=trace, cost_usd=cost or None)
    entry = {"step": state["steps"][index], "ok": ok, "answer": answer, "error": error,
             "duration_ms": result.get("duration_ms"), "cost_usd": round(cost, 6), "trace": trace,
             "outputs": result.get("outputs") or []}
    async with pool.connection() as conn:   # saved right away, so the UI shows each step as it lands
        await conn.execute("UPDATE files.routine_runs SET results = results || %s::jsonb WHERE id = %s",
                           (Jsonb([entry]), state["routine_run_id"]))
    return {"index": index + 1, "answers": state["answers"] + [answer if ok else f"(failed: {error[:300]})"],
            "cost_usd": state.get("cost_usd", 0.0) + cost, "failed": state.get("failed", 0) + (0 if ok else 1)}


async def routine_record(state: RoutineState):
    drop_egress_token(state.get("token", ""))
    status = "failed" if state.get("failed") == len(state["steps"]) else "done"
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT results FROM files.routine_runs WHERE id = %s", (state["routine_run_id"],))
        results = (await cursor.fetchone())["results"]
    report = "\n\n".join(f"## {r['step']}\n\n{r['answer'] if r['ok'] else '(failed)'}" for r in results)
    await deliver(current_run_id.get(), "routine", "Routine report", report,
                  outputs=[o for r in results for o in r.get("outputs") or []])
    if state.get("failed"):
        await add_alert(current_run_id.get(), "routine_failed",
                        f"{state['failed']} of {len(state['steps'])} routine questions failed",
                        "Open the agent's Data & routine tab to see the report.")
    async with pool.connection() as conn:
        await conn.execute(
            "UPDATE files.routine_runs SET status = %s, cost_usd = %s, finished_at = now() WHERE id = %s",
            (status, round(state.get("cost_usd", 0.0), 6), state["routine_run_id"]))
    return {}


def after_step(state: RoutineState) -> str:
    return "routine_step" if state["index"] < len(state["steps"]) else "routine_record"


def build_routine_graph():
    graph = StateGraph(RoutineState)
    for name, fn in [("routine_prepare", routine_prepare), ("routine_step", routine_step),
                     ("routine_record", routine_record)]:
        graph.add_node(name, step(name, fn))
    graph.add_edge(START, "routine_prepare")
    graph.add_edge("routine_prepare", "routine_step")
    graph.add_conditional_edges("routine_step", after_step, ["routine_step", "routine_record"])
    graph.add_edge("routine_record", END)
    return graph


_routine_app = None


async def _run(run_id, routine_run_id: int, code: str, revision: int, steps: list) -> None:
    global _routine_app
    current_run_id.set(run_id)
    if _routine_app is None:   # compiled on first use, sharing the build workflow's checkpointer
        _routine_app = build_routine_graph().compile(checkpointer=get_checkpointer())
    thread = {"configurable": {"thread_id": f"routine:{run_id}:{routine_run_id}"},
              "recursion_limit": 2 * MAX_STEPS + 10}
    try:
        await _routine_app.ainvoke({"routine_run_id": routine_run_id, "code": code, "revision": revision,
                                    "steps": steps}, thread)
    except Exception as exc:
        await log_error("routine", exc)
        async with pool.connection() as conn:
            await conn.execute("UPDATE files.routine_runs SET status = 'failed', finished_at = now() WHERE id = %s",
                               (routine_run_id,))
    finally:
        _active.discard(str(run_id))


async def start_routine(run_id, code: str, revision: int, trigger: str, file_versions: list | None = None) -> int | None:
    """Start the build's saved routine in the background. Returns the routine run's id, or
    None if there are no steps or one is already running."""
    steps = await get_routine(run_id)
    if not steps or str(run_id) in _active:
        return None
    _active.add(str(run_id))
    try:
        async with pool.connection() as conn:
            cursor = conn.cursor(row_factory=dict_row)
            await cursor.execute(
                """INSERT INTO files.routine_runs (run_id, trigger, revision, file_versions, steps)
                   VALUES (%s, %s, %s, %s, %s) RETURNING id""",
                (run_id, trigger, revision, Jsonb(file_versions or []), Jsonb(steps)))
            routine_run_id = (await cursor.fetchone())["id"]
    except Exception:
        _active.discard(str(run_id))
        raise
    task = asyncio.create_task(_run(run_id, routine_run_id, code, revision, steps))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return routine_run_id
