"""Tests for agents ("evals"): a question, and in plain English what a good answer must do.

Every time a build gets a new version that passes the sandbox check, its tests run against it
automatically (and you can run them any time). Each answer is judged by Claude against the
expectation: pass or fail, with a one-line reason. The review screen can then say
"8/8 passing" or "2 got worse since version 3".

"Suggest tests" drafts a few tests from the plan; "Compare versions" asks two versions the
same question side by side.

The runner is a LangGraph graph, checkpointed and logged like the others:

    START -> eval_prepare -> eval_case --+-- more tests --> eval_case
                                         +-- done --> eval_record -> END
"""

import asyncio
import typing

from langgraph.graph import *
from psycopg.rows import *
from psycopg.types.json import *
from pydantic import *
from pydantic_ai import *

from app.db import *
from app.executor import *
from app.logs import *
from app.models import *
from app.workflow import *

__all__ = ["MAX_EVALS", "list_evals", "add_eval", "delete_eval", "suggest_evals", "start_eval_run", "eval_runs",
           "eval_running", "compare_versions"]

MAX_EVALS = 25
_active: set = set()
_tasks: set = set()


# ---------- storage ----------

async def list_evals(run_id) -> list[dict]:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT id, question, expect, inputs, created_at FROM files.evals WHERE run_id = %s ORDER BY id",
                             (run_id,))
        return await cursor.fetchall()


async def add_eval(run_id, question: str, expect: str, inputs: dict | None = None) -> dict:
    if len(await list_evals(run_id)) >= MAX_EVALS:
        raise ValueError(f"an agent can have up to {MAX_EVALS} tests")
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """INSERT INTO files.evals (run_id, question, expect, inputs) VALUES (%s, %s, %s, %s)
               RETURNING id, question, expect, inputs, created_at""",
            (run_id, question.strip(), expect.strip(), Jsonb(inputs) if inputs else None))
        return await cursor.fetchone()


async def delete_eval(run_id, eval_id: int) -> bool:
    async with pool.connection() as conn:
        cursor = await conn.execute("DELETE FROM files.evals WHERE id = %s AND run_id = %s", (eval_id, run_id))
        return cursor.rowcount > 0


async def eval_runs(run_id, limit: int = 10) -> list[dict]:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT id, revision, trigger, status, results, passed, total, cost_usd::float8 AS cost_usd,
                      created_at, finished_at
               FROM files.eval_runs WHERE run_id = %s ORDER BY id DESC LIMIT %s""", (run_id, limit))
        return await cursor.fetchall()


def eval_running(run_id) -> bool:
    return str(run_id) in _active


# ---------- Claude: judge and suggest ----------

class Verdict(BaseModel):
    passed: bool = Field(description="True only if the answer does what the expectation asks")
    reason: str = Field(description="One short sentence: why it passed or what's missing or wrong")


judge = Agent(
    chat_model("eval_judge"),
    output_type=NativeOutput(Verdict),
    instructions=(
        "You check an AI agent's answer against a test. You get the question, what a good answer must do "
        "(the expectation, in plain English) and the agent's answer. Pass it only if the answer clearly meets "
        "the expectation. Judge substance, not wording or formatting. If the expectation names facts that can "
        "change over time (scores, dates), accept any answer that has the right kind of fact unless the "
        "expectation gives an exact value. A crash or an empty answer fails."
    ),
    model_settings=model_settings("low"),
)


class Suggestion(BaseModel):
    question: str = Field(description="A realistic question a user would ask this agent")
    expect: str = Field(description="What a good answer must do, checkable from the answer alone")


class Suggestions(BaseModel):
    tests: list[Suggestion] = Field(description="3 to 5 tests, including one edge case")


suggester = Agent(
    chat_model("eval_suggester"),
    output_type=NativeOutput(Suggestions),
    instructions=(
        "You write tests for an AI agent from its request and plan. Each test is a realistic question and, in "
        "plain English, what a good answer must contain or do. Make expectations checkable from the answer "
        "alone and robust to data that changes (say 'gives the date and opponent of the next game', not a "
        "specific date). Include one edge case (something not found, an unrelated request it should decline)."
    ),
    model_settings=model_settings("low"),
)


async def suggest_evals(run_id) -> list[dict]:
    run = await get_run(run_id)
    state = await build_state(run_id)
    existing = "\n".join(f"- {e['question']}" for e in await list_evals(run_id))
    prompt = (f"Request:\n{run['description'] if run else ''}\n\nPlan:\n{state.get('scope') or ''}"
              + (f"\n\nTests it already has (don't repeat):\n{existing}" if existing else ""))
    current_run_id.set(run_id)
    result = await suggester.run(prompt)
    return [t.model_dump() for t in result.output.tests[:5]]


# ---------- the runner graph ----------

class EvalState(typing.TypedDict, total=False):
    eval_run_id: int
    code: str
    revision: int
    cases: list
    index: int
    token: str
    passed: int
    cost_usd: float


async def eval_prepare(state: EvalState):
    token, _hosts = new_egress_token(state["code"])
    return {"token": token, "index": 0, "passed": 0, "cost_usd": 0.0}


async def eval_case(state: EvalState):
    run_id = current_run_id.get()
    case = state["cases"][state["index"]]
    result = await sandbox_run(run_id, state["code"], case["question"], case.get("inputs"), state["token"])
    cost = trace_cost(result.get("trace")) or 0.0
    answer = (result.get("stdout") or "").strip()
    ok_run = result.get("exit_code") == 0 and bool(answer)
    error = None if ok_run else ((result.get("stderr") or "").strip()[-1500:] or "No answer.")
    await log_sandbox_result(command=f"test (revision {state['revision']}): {case['question'][:300]}",
                             exit_code=result.get("exit_code"), stdout=result.get("stdout") or "",
                             stderr=result.get("stderr") or "", duration_ms=result.get("duration_ms"),
                             trace=result.get("trace"), cost_usd=cost or None, inputs=case.get("inputs"))
    if ok_run:
        verdict = (await judge.run(f"Question:\n{case['question']}\n\nExpectation:\n{case['expect']}\n\n"
                                   f"Agent's answer:\n{answer[:12000]}")).output
        passed, reason = verdict.passed, verdict.reason
    else:
        passed, reason = False, "It didn't answer (crashed or empty)."
    entry = {"eval_id": case["id"], "question": case["question"], "expect": case["expect"], "answer": answer,
             "passed": passed, "reason": reason, "error": error, "cost_usd": round(cost, 6)}
    async with pool.connection() as conn:
        await conn.execute(
            "UPDATE files.eval_runs SET results = results || %s::jsonb, passed = passed + %s WHERE id = %s",
            (Jsonb([entry]), 1 if passed else 0, state["eval_run_id"]))
    return {"index": state["index"] + 1, "passed": state["passed"] + (1 if passed else 0),
            "cost_usd": state["cost_usd"] + cost}


async def eval_record(state: EvalState):
    drop_egress_token(state.get("token", ""))
    async with pool.connection() as conn:
        await conn.execute("UPDATE files.eval_runs SET status = 'done', cost_usd = %s, finished_at = now() WHERE id = %s",
                           (round(state.get("cost_usd", 0.0), 6), state["eval_run_id"]))
    return {}


def after_case(state: EvalState) -> str:
    return "eval_case" if state["index"] < len(state["cases"]) else "eval_record"


def build_eval_graph():
    graph = StateGraph(EvalState)
    for name, fn in [("eval_prepare", eval_prepare), ("eval_case", eval_case), ("eval_record", eval_record)]:
        graph.add_node(name, step(name, fn))
    graph.add_edge(START, "eval_prepare")
    graph.add_edge("eval_prepare", "eval_case")
    graph.add_conditional_edges("eval_case", after_case, ["eval_case", "eval_record"])
    graph.add_edge("eval_record", END)
    return graph


_eval_app = None


async def _run(run_id, state: dict) -> None:
    global _eval_app
    current_run_id.set(run_id)
    if _eval_app is None:
        _eval_app = build_eval_graph().compile(checkpointer=get_checkpointer())
    config = {"configurable": {"thread_id": f"eval:{run_id}:{state['eval_run_id']}"},
              "recursion_limit": 2 * MAX_EVALS + 10}
    try:
        await _eval_app.ainvoke(state, config)
    except Exception as exc:
        await log_error("evals", exc)
        async with pool.connection() as conn:
            await conn.execute("UPDATE files.eval_runs SET status = 'failed', finished_at = now() WHERE id = %s",
                               (state["eval_run_id"],))
    finally:
        _active.discard(str(run_id))


async def start_eval_run(run_id, trigger: str = "manual", revision: int | None = None) -> int | None:
    """Run the agent's tests against its current version (or the given one, from version
    history). None if it has no tests, no code, or tests are already running."""
    cases = await list_evals(run_id)
    if not cases or str(run_id) in _active:
        return None
    state = await build_state(run_id)
    code, rev = state.get("code"), state.get("revision", 0)
    if revision is not None and revision != rev:
        old = next((v for v in await list_versions(run_id) if v["revision"] == revision), None)
        if old is None:
            return None
        code, rev = old["code"], revision
    if not code:
        return None
    _active.add(str(run_id))
    try:
        async with pool.connection() as conn:
            cursor = conn.cursor(row_factory=dict_row)
            await cursor.execute(
                "INSERT INTO files.eval_runs (run_id, revision, trigger, total) VALUES (%s, %s, %s, %s) RETURNING id",
                (run_id, rev, trigger, len(cases)))
            eval_run_id = (await cursor.fetchone())["id"]
    except Exception:
        _active.discard(str(run_id))
        raise
    cases = [{"id": c["id"], "question": c["question"], "expect": c["expect"], "inputs": c["inputs"]} for c in cases]
    task = asyncio.create_task(_run(run_id, {"eval_run_id": eval_run_id, "code": code, "revision": rev, "cases": cases}))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return eval_run_id


async def _on_review(run_id) -> None:
    """When a build pauses for review with a new version that passed the sandbox check, run its tests."""
    state = await build_state(run_id)
    if not (state.get("sandbox") or {}).get("ok"):
        return
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT 1 FROM files.eval_runs WHERE run_id = %s AND revision = %s LIMIT 1",
                             (run_id, state.get("revision", 0)))
        if await cursor.fetchone():
            return
    await start_eval_run(run_id, "new_version")


add_review_hook(_on_review)


# ---------- compare two versions ----------

async def compare_versions(run_id, question: str, revisions: list[int], inputs: dict | None = None) -> list[dict]:
    """Ask two (or more) versions the same question, side by side."""
    versions = {v["revision"]: v for v in await list_versions(run_id)}
    missing = [r for r in revisions if r not in versions]
    if missing:
        raise ValueError(f"no such version: {missing[0]}")
    current_run_id.set(run_id)

    async def one(revision: int) -> dict:
        code = versions[revision]["code"]
        token, _ = new_egress_token(code)
        try:
            result = await sandbox_run(run_id, code, question, inputs, token)
        finally:
            drop_egress_token(token)
        cost = trace_cost(result.get("trace"))
        await log_sandbox_result(command=f"compare (revision {revision}): {question[:300]}",
                                 exit_code=result.get("exit_code"), stdout=result.get("stdout") or "",
                                 stderr=result.get("stderr") or "", duration_ms=result.get("duration_ms"),
                                 trace=result.get("trace"), cost_usd=cost, inputs=inputs)
        ok = result.get("exit_code") == 0
        return {"revision": revision, "ok": ok, "answer": (result.get("stdout") or "").strip(),
                "error": None if ok else (result.get("stderr") or "").strip()[-2000:],
                "duration_ms": result.get("duration_ms"), "cost_usd": cost, "trace": result.get("trace")}

    return list(await asyncio.gather(*(one(r) for r in revisions[:3])))
