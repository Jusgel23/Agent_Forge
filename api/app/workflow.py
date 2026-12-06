"""The LangGraph build workflow (steps 3 and 4).

    START -> lookup -> reasoner -> retrieve -> coder -> check --+-- check failed, retries left --> coder
                                                       +-- otherwise --> human_review
    human_review (pauses for you) --+-- approved --> register_sites -> learn -> END
                                    +-- feedback --> route
    route --+-- "rewrite" --> coder
            +-- some of: prompt_specialist / tools_specialist / agent_specialist  (in parallel)
                  --> merge --+-- merged --> check
                              +-- couldn't merge --> coder (full rewrite with your feedback)

- State is a plain dict (BuildState). Each node returns only the keys it changes.
- The checkpointer saves state to Postgres (schema "langgraph") after every node,
  using the run_id as LangGraph's thread_id. That is what lets a build pause at
  human_review for as long as you like, even across api restarts.
- human_review calls interrupt(): the graph stops there. Sending feedback resumes it
  with Command(resume=...). On resume LangGraph re-runs human_review from the top,
  and this time interrupt() returns your feedback instead of pausing.
- Every node is wrapped by `step()`, which writes a logs.graph_steps row.
"""

import asyncio
import time
import typing

from langgraph.checkpoint.postgres.aio import *
from langgraph.errors import *
from langgraph.graph import *
from langgraph.types import *
from psycopg.rows import *
from psycopg_pool import *

from app.allowlist import *
from app.coder import *
from app.knowledge import *
from app.config import *
from app.logs import *
from app.reasoner import *
from app.registry import *
from app.merge import *
from app.sandbox_client import *
from app.specialists import *

__all__ = ["step", "get_checkpointer", "open_workflow", "close_workflow", "start_build", "resume_build", "reopen_build", "retry_build", "build_state"]


class BuildState(typing.TypedDict, total=False):
    description: str          # what you asked for
    scope: str                # the reasoner's plan
    docs: str                 # doc sections retrieved for this build
    output: str               # the coder's full latest reply
    code: str                 # the latest extracted code
    revision: int             # how many times the coder has written the code
    sandbox: dict             # latest sandbox report
    auto_fixes: int           # coder retries on sandbox failures since your last feedback
    feedback: str | None      # your latest feedback, consumed by the next coder pass or merge
    approved: bool
    route: list               # parts the router picked for the latest feedback
    prompt_edit: str | None   # specialist outputs for the current round (see app/merge.py)
    tools_edit: str | None
    agent_edit: str | None
    merge_error: str | None
    known: str                # validated resources the knowledge graph matched (text for the agents)
    known_matches: list       # the same, structured, for the UI
    registry_outcome: dict    # after approval: sites added to the egress registry (or why not)
    learned: dict             # after approval: what the knowledge graph learned


def _summary(data: dict) -> dict:
    """Short version of state for the logs (the full state is in the checkpoint)."""
    out = {}
    for key, value in (data or {}).items():
        if key == "docs":
            continue
        long_text = isinstance(value, str) and len(value) > 500 and key != "code"   # keep code whole: it's how you trace changes
        out[key] = value[:500] + "..." if long_text else value
    return out


def step(name: str, fn):
    """Wrap a node so every execution is recorded in logs.graph_steps."""
    async def wrapper(state):   # no type hint: LangGraph would use it to filter which state keys the node gets
        step_id = await start_step(name, _summary(state))
        try:
            update = await fn(state)
        except GraphInterrupt:
            await finish_step(step_id, "waiting_for_feedback")
            raise
        except Exception as exc:
            await finish_step(step_id, "failed", {"error": repr(exc)})
            raise
        await finish_step(step_id, "done", _summary(update))
        return update
    return wrapper


# ---------- nodes ----------

async def lookup(state: BuildState):
    """First step: does the knowledge graph already know resources that fit this request?"""
    try:
        matches = await kg_lookup(state["description"])
    except Exception as exc:   # the graph is a bonus; never let it block a build
        await log_error("workflow.lookup", exc)
        matches = []
    return {"known": known_resources_text(matches), "known_matches": matches}


async def reasoner(state: BuildState):
    parts = [state["description"], allowed_sites_note(), state.get("known") or ""]
    result = await reasoner_agent.run("\n\n".join(p for p in parts if p))
    return {"scope": result.output}


async def retrieve(state: BuildState):
    return {"docs": await retrieve_for(state["description"])}


async def coder(state: BuildState):
    sandbox = state.get("sandbox") or {}
    prompt = coder_prompt(
        description=state["description"],
        scope=state.get("scope", ""),
        docs=state.get("docs", ""),
        code=state.get("code"),
        sandbox_errors=sandbox.get("errors") if sandbox and not sandbox.get("ok") else None,
        feedback=state.get("feedback"),
        known=state.get("known"),
    )
    result = await coder_agent.run(prompt)
    code = extract_code(result.output)
    await update_run(current_run_id.get(), "running", output=result.output, code=code)
    return {"output": result.output, "code": code, "revision": state.get("revision", 0) + 1, "feedback": None}


async def check(state: BuildState):
    """Send the code to the sandbox container for checking."""
    report = await check_code(state["code"])
    update = {"sandbox": report}
    if not report["ok"]:
        update["auto_fixes"] = state.get("auto_fixes", 0) + 1
    return update


async def human_review(state: BuildState):
    # Pauses the graph here. The dict is what GET /runs/{id} shows you while waiting.
    decision = interrupt({"revision": state.get("revision"), "sandbox_ok": state["sandbox"]["ok"]})
    approved = bool(decision.get("approved"))
    feedback = (decision.get("feedback") or "").strip() or None
    await log_feedback(feedback, approved)
    return {"approved": approved, "feedback": feedback, "auto_fixes": 0}


async def route(state: BuildState):
    parts = await route_feedback(state["feedback"], state["code"])
    return {"route": parts, "prompt_edit": None, "tools_edit": None, "agent_edit": None, "merge_error": None}


def specialist(name: str):
    async def node(state: BuildState):
        edit = await run_specialist(name, description=state["description"], code=state["code"],
                                    feedback=state["feedback"])
        return {f"{name}_edit": edit}
    return node


async def register_sites(state: BuildState):
    """After approval: add the sites this agent uses to the egress registry, if its current
    revision ran successfully. Also logged as a tool call (the UI reads the outcome from it)."""
    run_id = current_run_id.get()
    run = await get_run(run_id)
    try:
        outcome = await promote_sites(run_id, state.get("code") or "", state.get("revision", 0),
                                      run["description"] if run else "")
    except Exception as exc:   # never let bookkeeping undo an approval
        await log_error("workflow.register_sites", exc)
        outcome = {"added": [], "reason": f"couldn't update the registry: {exc}"}
    await log_tool_call(agent="workflow", tool="egress_registry",
                        args={"revision": state.get("revision")}, result=outcome)
    return {"registry_outcome": outcome}


async def learn(state: BuildState):
    """After approval: a validated agent teaches the knowledge graph what its sites,
    endpoints and capabilities can do."""
    run_id = current_run_id.get()
    if not state.get("code") or not await revision_ran_ok(run_id, state.get("revision", 0)):
        return {"learned": {"skipped": "this version never ran successfully"}}
    run = await get_run(run_id)
    started = time.perf_counter()
    try:
        learned = await record_agent(run_id, run["description"] if run else "", state["code"])
    except Exception as exc:
        await log_error("workflow.learn", exc)
        return {"learned": {"error": str(exc)}}
    await log_tool_call(agent="workflow", tool="knowledge_graph", args={"revision": state.get("revision")},
                        result=learned, latency_ms=int((time.perf_counter() - started) * 1000))
    return {"learned": learned}


async def merge(state: BuildState):
    try:
        code = merge_edits(state["code"], prompt=state.get("prompt_edit"),
                           tools=state.get("tools_edit"), agent=state.get("agent_edit"))
    except MergeError as exc:
        return {"merge_error": str(exc)}   # keep feedback: the coder will do a full rewrite with it
    await update_run(current_run_id.get(), "running", code=code)
    return {"code": code, "revision": state.get("revision", 0) + 1, "feedback": None, "merge_error": None}


# ---------- routing ----------

def after_check(state: BuildState) -> str:
    if not state["sandbox"]["ok"] and state.get("auto_fixes", 0) <= settings.max_auto_fixes:
        return "coder"
    return "human_review"


def after_review(state: BuildState) -> str:
    return "register_sites" if state.get("approved") else "route"


def after_route(state: BuildState) -> list[str]:
    if state["route"] == ["rewrite"]:
        return ["coder"]
    return [f"{part}_specialist" for part in state["route"]]   # several = run in parallel


def after_merge(state: BuildState) -> str:
    return "coder" if state.get("merge_error") else "check"


SPECIALIST_NODES = ["prompt_specialist", "tools_specialist", "agent_specialist"]


def build_graph() -> StateGraph:
    graph = StateGraph(BuildState)
    nodes = [("lookup", lookup), ("reasoner", reasoner), ("retrieve", retrieve), ("coder", coder), ("check", check),
             ("human_review", human_review), ("route", route), ("merge", merge),
             ("register_sites", register_sites), ("learn", learn)]
    nodes += [(f"{name}_specialist", specialist(name)) for name in SPECIALISTS]
    for name, fn in nodes:
        graph.add_node(name, step(name, fn))
    graph.add_edge(START, "lookup")
    graph.add_edge("lookup", "reasoner")
    graph.add_edge("reasoner", "retrieve")
    graph.add_edge("retrieve", "coder")
    graph.add_edge("coder", "check")
    graph.add_conditional_edges("check", after_check, ["coder", "human_review"])
    graph.add_conditional_edges("human_review", after_review, ["route", "register_sites"])
    graph.add_edge("register_sites", "learn")
    graph.add_edge("learn", END)
    graph.add_conditional_edges("route", after_route, ["coder"] + SPECIALIST_NODES)
    for node in SPECIALIST_NODES:
        graph.add_edge(node, "merge")   # merge runs once, after all specialists picked this round finish
    graph.add_conditional_edges("merge", after_merge, ["coder", "check"])
    return graph


# ---------- lifecycle + running ----------

_checkpoint_pool: AsyncConnectionPool | None = None
_app = None                 # the compiled graph
_tasks: set = set()         # keeps background build tasks alive until they finish
_checkpointer = None        # shared with the other graphs (Try it runs)


def get_checkpointer():
    return _checkpointer


async def open_workflow() -> None:
    global _checkpoint_pool, _app
    # The checkpointer wants its own connections: autocommit, dict rows, no prepared
    # statements. search_path puts its tables in the "langgraph" schema.
    _checkpoint_pool = AsyncConnectionPool(
        settings.database_url, open=False,
        kwargs={"autocommit": True, "prepare_threshold": 0, "row_factory": dict_row,
                "options": "-c search_path=langgraph"},
    )
    await _checkpoint_pool.open(wait=True)
    global _checkpointer
    checkpointer = _checkpointer = AsyncPostgresSaver(_checkpoint_pool)
    await checkpointer.setup()   # creates/migrates its tables; safe to run every startup
    _app = build_graph().compile(checkpointer=checkpointer)
    await refresh_registry()
    await recover_runs()


async def recover_runs() -> None:
    """Builds run as background tasks inside the api process, so restarting the api
    stops them mid-step. Their state was checkpointed after every completed step, so on
    startup we pick each one up where it stopped. Runs from before the workflow existed
    (no checkpoint) are marked 'interrupted'."""
    for run_id in await run_ids_with_status("running"):
        current_run_id.set(run_id)
        await close_open_steps(run_id)     # steps cut off by the restart
        snapshot = await _app.aget_state(_config(run_id))
        if not snapshot.values:
            await update_run(run_id, "interrupted", finished=True)
        elif _paused(snapshot):
            await update_run(run_id, "awaiting_feedback")      # it had already paused for review
        elif snapshot.next:
            print(f"[workflow] resuming run {run_id} at {list(snapshot.next)}", flush=True)
            _launch(_drive(run_id, None))   # input None = continue from the last checkpoint
        else:
            await update_run(run_id, "approved", finished=True)


async def close_workflow() -> None:
    if _checkpoint_pool:
        await _checkpoint_pool.close()


def _paused(snapshot) -> bool:
    """True when the graph is stopped at interrupt() waiting for feedback (as opposed to
    merely having a next step, which is also the case mid-build)."""
    return any(task.interrupts for task in snapshot.tasks)


def _config(run_id) -> dict:
    return {"configurable": {"thread_id": str(run_id)}}


async def _drive(run_id, graph_input) -> None:
    """Run the graph until it pauses for feedback, finishes, or fails. Runs in the background."""
    current_run_id.set(run_id)
    try:
        await _app.ainvoke(graph_input, _config(run_id))
        snapshot = await _app.aget_state(_config(run_id))
        if _paused(snapshot):   # stopped at human_review
            await update_run(run_id, "awaiting_feedback")
        else:
            await update_run(run_id, "approved", finished=True)
    except Exception as exc:
        await log_error("workflow", exc)
        await update_run(run_id, "failed", finished=True)


def _launch(coro) -> None:
    task = asyncio.create_task(coro)
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def start_build(description: str):
    run_id = await start_run(description)
    _launch(_drive(run_id, {"description": description}))
    return run_id


async def resume_build(run_id, approved: bool, feedback: str | None) -> None:
    current_run_id.set(run_id)
    await update_run(run_id, "running")
    _launch(_drive(run_id, Command(resume={"approved": approved, "feedback": feedback})))


async def reopen_build(run_id, feedback: str) -> None:
    """Send feedback to a build that was already approved (finished). We write the
    feedback into the saved state as if human_review had just produced it; LangGraph
    then follows human_review's outgoing edge (not approved -> route) and carries on."""
    current_run_id.set(run_id)
    await log_feedback(feedback, False)
    await _app.aupdate_state(_config(run_id), {"approved": False, "feedback": feedback, "auto_fixes": 0},
                             as_node="human_review")
    await update_run(run_id, "running", reopened=True)
    _launch(_drive(run_id, None))


async def retry_build(run_id) -> bool:
    """Re-run a failed build from the step that failed. Every completed step is
    checkpointed, so invoking with no input continues from just before the failure."""
    snapshot = await _app.aget_state(_config(run_id))
    if not snapshot.next:
        return False
    current_run_id.set(run_id)
    await close_open_steps(run_id)
    await update_run(run_id, "running", reopened=True)
    _launch(_drive(run_id, None))
    return True


async def build_state(run_id) -> dict:
    """Current workflow state for a run: where it is and what it has produced."""
    snapshot = await _app.aget_state(_config(run_id))
    values = snapshot.values or {}
    return {
        "waiting_for_feedback": _paused(snapshot),
        "next_step": list(snapshot.next),
        "revision": values.get("revision", 0),
        "scope": values.get("scope"),
        "code": values.get("code"),
        "sandbox": {k: values["sandbox"].get(k) for k in ("ok", "stage", "errors", "warnings", "kind", "graph")}
                   if values.get("sandbox") else None,
        "approved": values.get("approved", False),
        "known_matches": values.get("known_matches"),
    }
