"""The LangGraph build workflow (steps 3 and 4).

    START -> lookup -> clarify --+-- unclear --> ask_user (pauses for your answers) --> clarify
                                 +-- clear --> reasoner -> retrieve -> coder -> check --+-- check failed, retries left --> coder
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
import re
import time
import typing

from langgraph.checkpoint.postgres.aio import *
from langgraph.errors import *
from langgraph.graph import *
from langgraph.types import *
from psycopg.rows import *
from psycopg_pool import *

from app.allowlist import *
from app.clarifier import *
from app.coder import *
from app.files import *
from app.integrations import keys_note
from app.knowledge import *
from app.config import *
from app.logs import *
from app.reasoner import *
from app.registry import *
from app.merge import *
from app.sandbox_client import *
from app.specialists import *

__all__ = ["step", "get_checkpointer", "open_workflow", "close_workflow", "start_build", "resume_build",
           "answer_questions", "reopen_build", "retry_build", "build_state", "list_versions", "restore_build",
           "record_version", "add_review_hook"]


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
    files: list               # uploaded documents this build works with (names, kinds, profiles)
    questions: list           # the clarifier's pending questions (empty when the request is clear)
    clarifications: list      # your answers so far: [{question, answer}]
    clarify_rounds: int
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


async def _files(state) -> list:
    """The build's documents. Read from the database, so a newly uploaded version of a file is
    what the agents see; falls back to the copy saved in state."""
    run_id = current_run_id.get()
    return (await run_files(run_id) if run_id else None) or state.get("files") or []


async def clarify(state: BuildState):
    """Is the request clear enough to build? If not, prepare questions for ask_user.
    (Kept separate from ask_user: a node re-runs from the top when resumed, and this
    model call shouldn't run twice.)"""
    rounds = state.get("clarify_rounds", 0)
    if rounds >= MAX_ROUNDS:
        return {"questions": []}
    try:
        questions = await clarify_request(state["description"], files_text(await _files(state)),
                                          state.get("known") or "", state.get("clarifications"))
    except Exception as exc:   # questions are a help, never a blocker
        await log_error("workflow.clarify", exc)
        questions = []
    return {"questions": questions, "clarify_rounds": rounds + (1 if questions else 0)}


async def ask_user(state: BuildState):
    """Pauses for your answers to the clarifier's questions."""
    reply = interrupt({"kind": "questions", "questions": state.get("questions") or []})
    questions = state.get("questions") or []
    if reply.get("skip"):
        answered = [{"question": q["question"], "answer": "(skipped: use your best judgement)"} for q in questions]
        await log_feedback("Skipped the questions", False)
        return {"clarifications": (state.get("clarifications") or []) + answered, "questions": [],
                "clarify_rounds": MAX_ROUNDS}
    answers = list(reply.get("answers") or [])
    answered = [{"question": q["question"], "answer": (answers[i] if i < len(answers) else "").strip() or "(no answer)"}
                for i, q in enumerate(questions)]
    await log_feedback("Answers:\n" + "\n".join(f"{qa['question']} -> {qa['answer']}" for qa in answered), False)
    return {"clarifications": (state.get("clarifications") or []) + answered, "questions": []}


async def reasoner(state: BuildState):
    parts = [state["description"], clarifications_text(state.get("clarifications")),
             files_text(await _files(state)), allowed_sites_note(), keys_note(), state.get("known") or ""]
    result = await reasoner_agent.run("\n\n".join(p for p in parts if p))
    name = plan_name(result.output)
    if name:   # the agent's display name, unless you've already renamed it
        from app.db import pool
        async with pool.connection() as conn:
            await conn.execute("UPDATE logs.runs SET name = coalesce(name, %s) WHERE run_id = %s",
                               (name, current_run_id.get()))
    return {"scope": result.output}


async def retrieve(state: BuildState):
    return {"docs": await retrieve_for(state["description"])}


async def record_version(run_id, revision: int, code: str, source: str, note: str | None = None) -> None:
    """Keep every version of the code (files.versions), so it can be compared and restored."""
    from app.db import pool
    async with pool.connection() as conn:
        await conn.execute(
            """INSERT INTO files.versions (run_id, revision, code, source, note) VALUES (%s, %s, %s, %s, %s)
               ON CONFLICT (run_id, revision) DO UPDATE SET code = EXCLUDED.code, source = EXCLUDED.source,
                                                            note = EXCLUDED.note, created_at = now()""",
            (run_id, revision, code, source, note))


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
        files="\n\n".join(p for p in (files_text(await _files(state)),
                                        clarifications_text(state.get("clarifications")), keys_note()) if p),
    )
    result = await coder_agent.run(prompt)
    code = extract_code(result.output)
    await update_run(current_run_id.get(), "running", output=result.output, code=code)
    revision = state.get("revision", 0) + 1
    await record_version(current_run_id.get(), revision, code, "coder",
                         state.get("feedback") or ("fixing the safety check" if sandbox and not sandbox.get("ok") else None))
    return {"output": result.output, "code": code, "revision": revision, "feedback": None}


async def check(state: BuildState):
    """Send the code to the sandbox container for checking."""
    files = await _files(state)
    await ensure_indexes(files)
    report = await check_code(state["code"], files_payload(files))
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
                                    feedback=state["feedback"], files=files_text(await _files(state)))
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
    revision = state.get("revision", 0) + 1
    await record_version(current_run_id.get(), revision, code, "merge", state.get("feedback"))
    return {"code": code, "revision": revision, "feedback": None, "merge_error": None}


# ---------- routing ----------

def after_clarify(state: BuildState) -> str:
    return "ask_user" if state.get("questions") else "reasoner"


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
    nodes = [("lookup", lookup), ("clarify", clarify), ("ask_user", ask_user), ("reasoner", reasoner), ("retrieve", retrieve), ("coder", coder), ("check", check),
             ("human_review", human_review), ("route", route), ("merge", merge),
             ("register_sites", register_sites), ("learn", learn)]
    nodes += [(f"{name}_specialist", specialist(name)) for name in SPECIALISTS]
    for name, fn in nodes:
        graph.add_node(name, step(name, fn))
    graph.add_edge(START, "lookup")
    graph.add_edge("lookup", "clarify")
    graph.add_conditional_edges("clarify", after_clarify, ["ask_user", "reasoner"])
    graph.add_edge("ask_user", "clarify")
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
    _launch(_name_agents())


async def _name_agents() -> None:
    """Give agents without a name one (from their plan, or a short Haiku-written one)."""
    from app.naming import backfill_names

    async def scope_of(run_id):
        return ((await _app.aget_state(_config(run_id))).values or {}).get("scope")

    try:
        named = await backfill_names(plan_name, scope_of)
        if named:
            print(f"[workflow] named {named} agents", flush=True)
    except Exception as exc:
        await log_error("workflow.naming", exc)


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
            await update_run(run_id, _paused_status(snapshot))  # it had already paused for you
        elif snapshot.next:
            print(f"[workflow] resuming run {run_id} at {list(snapshot.next)}", flush=True)
            _launch(_drive(run_id, None))   # input None = continue from the last checkpoint
        else:
            await update_run(run_id, "approved", finished=True)


async def close_workflow() -> None:
    if _checkpoint_pool:
        await _checkpoint_pool.close()


def _paused(snapshot) -> bool:
    """True when the graph is stopped at interrupt() waiting for you (as opposed to
    merely having a next step, which is also the case mid-build)."""
    return any(task.interrupts for task in snapshot.tasks)


def _waiting_for(snapshot) -> str | None:
    """"answers" when paused at ask_user, "review" when paused at human_review."""
    for task in snapshot.tasks:
        if task.interrupts:
            return "answers" if task.name == "ask_user" else "review"
    return None


def _paused_status(snapshot) -> str:
    return "awaiting_answers" if _waiting_for(snapshot) == "answers" else "awaiting_feedback"


def _config(run_id) -> dict:
    return {"configurable": {"thread_id": str(run_id)}}


async def _drive(run_id, graph_input) -> None:
    """Run the graph until it pauses for feedback, finishes, or fails. Runs in the background."""
    current_run_id.set(run_id)
    try:
        await _app.ainvoke(graph_input, _config(run_id))
        snapshot = await _app.aget_state(_config(run_id))
        if _paused(snapshot):   # stopped at ask_user or human_review
            await update_run(run_id, _paused_status(snapshot))
            if _waiting_for(snapshot) == "review":
                for hook in _review_hooks:
                    _launch(_safe_hook(hook, run_id))
        else:
            await update_run(run_id, "approved", finished=True)
    except Exception as exc:
        await log_error("workflow", exc)
        await update_run(run_id, "failed", finished=True)


_review_hooks: list = []   # async callbacks(run_id) when a build pauses for review (tests use this)


def add_review_hook(fn) -> None:
    _review_hooks.append(fn)


def _launch(coro) -> None:
    task = asyncio.create_task(coro)
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def _safe_hook(hook, run_id) -> None:
    current_run_id.set(run_id)
    try:
        await hook(run_id)
    except Exception as exc:
        await log_error("workflow.review_hook", exc)


async def start_build(description: str, file_ids: list | None = None):
    run_id = await start_run(description)
    files = await get_files(file_ids or [])
    if files:
        await attach_files(run_id, [f["file_id"] for f in files])
    _launch(_drive(run_id, {"description": description, "files": files}))
    return run_id


async def resume_build(run_id, approved: bool, feedback: str | None) -> None:
    current_run_id.set(run_id)
    # Approving shows "approved" at once; saving its sites and learning from it finish quietly after.
    await update_run(run_id, "approved" if approved else "running")
    _launch(_drive(run_id, Command(resume={"approved": approved, "feedback": feedback})))


async def answer_questions(run_id, answers: list | None, skip: bool = False) -> None:
    current_run_id.set(run_id)
    await update_run(run_id, "running")
    _launch(_drive(run_id, Command(resume={"answers": answers or [], "skip": skip})))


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


def plan_name(scope: str | None) -> str | None:
    """The short name the planner gave the agent ("Name: Golf Round Insights"), if any."""
    # Only the planner's own section line ("Name: X" or "**Name:** X"), not a "- name: str" field in a tool list
    match = re.search(r"^[ \t]*\**Name\**[ \t]*:[ \t]*\**[ \t]*(.+)$", scope or "", re.M)
    name = match.group(1).strip(" *\"'`") if match else ""
    return name[:60] if len(name) >= 3 and not re.fullmatch(r"(str|int|float|bool|list|dict|none)", name, re.I) else None


async def list_versions(run_id) -> list[dict]:
    """Every version of the agent's code, newest first. Builds from before version history
    existed get theirs recovered once from LangGraph's saved checkpoints."""
    from app.db import pool
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT count(*)::int AS n FROM files.versions WHERE run_id = %s", (run_id,))
        if not (await cursor.fetchone())["n"]:
            seen = {}
            async for snapshot in _app.aget_state_history(_config(run_id)):
                values = snapshot.values or {}
                if values.get("code") and values.get("revision") and values["revision"] not in seen:
                    seen[values["revision"]] = values["code"]
            for revision, code in seen.items():
                await record_version(run_id, revision, code, "history")
        await cursor.execute(
            """SELECT revision, source, note, created_at, length(code) AS size, code FROM files.versions
               WHERE run_id = %s ORDER BY revision DESC""", (run_id,))
        return await cursor.fetchall()


async def restore_build(run_id, revision: int) -> int:
    """Bring back an earlier version as a new version (it is re-checked in the sandbox, then waits
    for your review). Returns the new version number. Raises ValueError if there's no such version."""
    versions = {v["revision"]: v for v in await list_versions(run_id)}
    old = versions.get(revision)
    if old is None:
        raise ValueError(f"there is no version {revision}")
    current_run_id.set(run_id)
    snapshot = await _app.aget_state(_config(run_id))
    new_revision = (snapshot.values or {}).get("revision", 0) + 1
    note = f"restored from version {revision}"
    await record_version(run_id, new_revision, old["code"], "restore", note)
    await log_feedback(note, False)
    # Write it as if merge had just produced it; merge's next step is the sandbox check.
    await _app.aupdate_state(_config(run_id), {"code": old["code"], "revision": new_revision, "feedback": None,
                                               "merge_error": None, "auto_fixes": 0, "approved": False},
                             as_node="merge")
    await update_run(run_id, "running", code=old["code"], reopened=True)
    _launch(_drive(run_id, None))
    return new_revision


async def build_state(run_id) -> dict:
    """Current workflow state for a run: where it is and what it has produced."""
    snapshot = await _app.aget_state(_config(run_id))
    values = snapshot.values or {}
    waiting = _waiting_for(snapshot)
    current_run_id.set(run_id)
    return {
        "waiting_for_feedback": waiting == "review",
        "waiting_for": waiting,
        "questions": values.get("questions") if waiting == "answers" else [],
        "clarifications": values.get("clarifications") or [],
        "next_step": list(snapshot.next),
        "revision": values.get("revision", 0),
        "scope": values.get("scope"),
        "name": plan_name(values.get("scope")),
        "code": values.get("code"),
        "sandbox": {k: values["sandbox"].get(k) for k in ("ok", "stage", "errors", "warnings", "kind", "graph", "inputs", "structure")}
                   if values.get("sandbox") else None,
        "approved": values.get("approved", False),
        "known_matches": values.get("known_matches"),
        "files": [{k: f.get(k) for k in ("file_id", "filename", "kind", "size_bytes", "profile")}
                  for f in await _files(values)],
    }
