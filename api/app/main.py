"""FastAPI app.

  POST /runs                 start a build; returns at once with a run_id (runs in the background)
  GET  /runs                 recent runs (for the UI's sidebar)
  GET  /runs/{id}            status, plan, latest code, sandbox result, steps, timeline
  GET  /runs/{id}/events     live updates (Server-Sent Events): the same data as GET /runs/{id},
                             sent again whenever it changes
  GET  /runs/{id}/logs       everything logged for the run (for the log viewer)
  GET  /model_calls/{id}     one model call, including its full prompt
  POST /runs/{id}/answers    answer the questions a build asked before planning
  POST /runs/{id}/feedback   approve, or send feedback for another revision
  POST /runs/{id}/execute    run the latest code for real in the sandbox ({"question": "..."} to ask it something)
  GET  /runs/{id}/export     download the latest code as a zip (agent.py, requirements.txt, README.md)
  POST /runs/{id}/retry      re-run a failed build from the step that failed
  GET  /egress/sites         default sites + the egress registry (sites validated by approved agents)
  DELETE /egress/sites/{h}   remove a site from the registry
  GET  /knowledge            the knowledge graph; /knowledge/search?q=... runs the lookup a new build does
  POST /knowledge/rebuild    teach the graph from all approved, validated builds
  GET  /dashboard            everything the Overview page shows
  POST /assistant            Forge Assistant chat (POST /assistant/stream: the same, streamed)
  POST /runs/{id}/files/add  attach more files to a build (one or several), then run its routine
  POST /runs/{id}/files/{file_id}/replace   upload a new version of a build's file (then runs its routine)
  GET|PUT /runs/{id}/routine  the steps to run after each update; POST /runs/{id}/routine/run runs them now;
                             GET /runs/{id}/routine/runs  past results
  GET|POST /runs/{id}/chat    the conversation on an agent's app page / ask it something (follow-ups keep context);
                             POST /runs/{id}/chat/new starts a fresh one; POST /runs/{id}/chat/{msg}/pin
  GET|PUT /runs/{id}/agent_settings   report card or chat, schedule, show on Home
  POST /runs/{id}/report     refresh the report (runs main()); GET /runs/{id}/reports  history
  GET  /cards                report cards shown on Home
  GET  /runs/{id}/versions   version history; POST /runs/{id}/versions/{n}/restore; POST /runs/{id}/compare
  GET|POST /runs/{id}/evals  tests; POST /runs/{id}/evals/run, /evals/suggest; GET /runs/{id}/eval_runs
  POST /runs/{id}/ratings    👍/👎 an answer; POST /runs/{id}/improve sends the 👎 notes as feedback
  GET  /runs/{id}/live       live progress of runs in progress; POST /runs/{id}/stop stops them
  GET  /outputs/{id}         a chart or image an agent drew
  GET|PUT|DELETE /secrets    keys for agents (values never returned); /destinations: Slack, webhook, email
  GET|PUT /runs/{id}/publish share link, private API key, webhook trigger; GET|PUT /runs/{id}/deliver
  POST /v1/agents/{id}/ask   ask a published agent (Authorization: Bearer <its API key>)
  POST /hooks/{token}        run an agent from anywhere (webhook trigger); /public/share/{token} share page
  /auth/status, /auth/setup, /auth/login, /auth/logout, /auth/password; /users (admins)
  GET  /templates            starter templates for the build box
  GET  /alerts               failed schedules / routines and budgets reached; POST /alerts/read
  DELETE /runs/{id}          delete an agent (restorable for 30 days; ?forever=true now); POST /runs/{id}/restore_deleted;
                             GET /deleted; PUT /runs/{id}/name renames; DELETE /runs/{id}/files/{file_id} removes a file
  GET  /runs/{id}/structure  the agent's parts for the canvas (agents, tools, sites, files, steps)
  POST /files                upload PDF / CSV / XLSX documents to build around (ids go in POST /runs file_ids)
  GET  /health               liveness check

Run statuses: running -> [awaiting_answers -> running ->] awaiting_feedback -> running -> ... -> approved (or failed).
The UI (http://localhost:3000) uses these. Or try them at http://localhost:8000/docs.
"""

import asyncio
import json
import re
import os
import uuid
from contextlib import *

from fastapi import *
from fastapi.encoders import *
from fastapi.responses import *
from pydantic import *
from psycopg.types.json import *

from app.agentcfg import *
from app.allowlist import *
from app.config import *
from app.db import *
from app.executor import *
from app.export import *
from app.files import *
from app.logs import *
from app.registry import *
from app.routines import *
from app.evals import *
from app.ratings import *
from app.integrations import *
from app.templates import *
from app.auth import *
from app.deletion import *
from app.naming import *
from app.sandbox_client import *
from app.chats import *
from app.reports import *
from app.knowledge import *
from app.dashboard import *
from app.assistant import *
from app.workflow import *


@asynccontextmanager
async def lifespan(app):
    await open_db()
    await open_workflow()
    await list_secrets()   # caches the key names the planner and coder are told about
    start_scheduler()
    yield
    await stop_scheduler()
    await close_workflow()
    await close_db()


app = FastAPI(title="Agent Forge", lifespan=lifespan)


@app.middleware("http")
async def require_login(request: Request, call_next):
    """Once an account exists, requests from the web UI (nginx adds X-Forge-Via: ui) need a
    session, and the account's role must allow the action. Internal callers (MCP server,
    egress proxy) don't go through nginx and aren't affected."""
    request.state.user = None
    if request.headers.get("x-forge-via") == "ui" and await users_exist():
        user = await session_user(request.cookies.get(SESSION_COOKIE))
        request.state.user = user
        path = request.url.path
        if not path.startswith(PUBLIC_PREFIXES):
            if user is None:
                return JSONResponse({"detail": "Please sign in."}, status_code=401)
            if not allowed_for_role(user["role"], request.method, path):
                return JSONResponse({"detail": "Your role can't do that. Ask an admin."}, status_code=403)
    return await call_next(request)


class BuildRequest(BaseModel):
    file_ids: list[str] = Field(default_factory=list, description="Uploaded documents (POST /files) to build around")
    description: str = Field(min_length=5, examples=[
        "An agent that takes a city name and tells me today's weather there."
    ])


class FeedbackRequest(BaseModel):
    approved: bool = Field(False, description="true to accept the code and finish the build")
    feedback: str = Field("", examples=["Also show the wind speed, and handle cities that aren't found."])


@app.get("/health")
async def health():
    return {"status": "ok", "chat_model": settings.chat_model}


@app.post("/runs")
async def create_run(req: BuildRequest, request: Request):
    run_id = await start_build(req.description, req.file_ids)
    if getattr(request.state, "user", None):
        async with pool.connection() as conn:
            await conn.execute("UPDATE logs.runs SET created_by = %s WHERE run_id = %s", (request.state.user["id"], run_id))
    return {"run_id": run_id, "status": "running",
            "next": f"GET /runs/{run_id} to watch progress"}


@app.get("/runs")
async def read_runs():
    return await list_runs()


async def run_payload(run_id) -> dict | None:
    run = await get_run(run_id)
    if run is None:
        return None
    return {
        "run_id": run_id,
        "status": run["status"],
        "description": run["description"],
        "started_at": run["started_at"],
        "finished_at": run["finished_at"],
        **(state := await build_state(run_id)),
        "name": run.get("name") or state.get("name"),
        "display_name": display_name(run.get("name") or state.get("name"), run["description"]),
        "reachable_sites": reachable_sites(state.get("code")),
        "registered_from_this_build": await sites_from_run(run_id),
        "registry_outcome": run["registry_outcome"],
        "execution": await execution_state(run_id),
        "routine_steps": await get_routine(run_id),
        "routine_running": routine_running(run_id),
        "agent": {**(await agent_settings(run_id, state)), "report_running": report_busy(run_id)},
        "cost_usd": run["cost_usd"],
        "build_cost_usd": run["build_cost_usd"],
        "run_cost_usd": run["run_cost_usd"],
        "thinking": run["thinking"],
        "steps": run["steps"],
        "timeline": run["timeline"],
    }


@app.get("/runs/{run_id}")
async def read_run(run_id: uuid.UUID):
    payload = await run_payload(run_id)
    if payload is None:
        raise HTTPException(status_code=404, detail="run not found")
    return payload


@app.get("/runs/{run_id}/events")
async def run_events(run_id: uuid.UUID, request: Request):
    """Server-Sent Events. Checks the run every 2 seconds and sends it whenever anything
    changed (a step started or finished, new code, a status change). The browser's
    EventSource reconnects by itself if the connection drops."""
    async def stream():
        last, idle = None, 0
        while not await request.is_disconnected():
            payload = await run_payload(run_id)
            if payload is None:
                yield 'event: error\ndata: "run not found"\n\n'
                return
            data = json.dumps(jsonable_encoder(payload))
            if data != last:
                yield f"event: update\ndata: {data}\n\n"
                last, idle = data, 0
            else:
                idle += 1
                if idle % 10 == 0:
                    yield ": keep-alive\n\n"   # comment line; stops proxies from closing the connection
            await asyncio.sleep(2)

    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/runs/{run_id}/logs")
async def read_run_logs(run_id: uuid.UUID):
    return await get_run_logs(run_id)


@app.get("/model_calls/{call_id}")
async def read_model_call(call_id: int):
    call = await get_model_call(call_id)
    if call is None:
        raise HTTPException(status_code=404, detail="model call not found")
    return call


@app.post("/runs/{run_id}/feedback")
async def send_feedback(run_id: uuid.UUID, req: FeedbackRequest):
    run = await get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="run not found")
    if not req.approved and not req.feedback.strip():
        raise HTTPException(status_code=422, detail="send feedback text, or approved: true")
    if run["status"] == "approved" and not req.approved:
        await reopen_build(run_id, req.feedback.strip())   # approved builds can still get more feedback
        return {"run_id": run_id, "status": "running", "reopened": True}
    if run["status"] != "awaiting_feedback":
        raise HTTPException(status_code=409, detail=f"run is '{run['status']}', not awaiting feedback")
    await resume_build(run_id, req.approved, req.feedback)
    return {"run_id": run_id, "status": "running" if not req.approved else "finishing"}


class AnswersRequest(BaseModel):
    answers: list[str] = Field(default_factory=list, description="One answer per question, in order")
    skip: bool = Field(False, description="true to skip the questions and let it use its best judgement")


@app.post("/runs/{run_id}/answers")
async def send_answers(run_id: uuid.UUID, req: AnswersRequest):
    """Answer the questions a build asked before planning (status awaiting_answers)."""
    run = await get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="run not found")
    if run["status"] != "awaiting_answers":
        raise HTTPException(status_code=409, detail=f"run is '{run['status']}', not waiting for answers")
    if not req.skip and not any(a.strip() for a in req.answers):
        raise HTTPException(status_code=422, detail="answer at least one question, or skip: true")
    await answer_questions(run_id, req.answers, req.skip)
    return {"run_id": run_id, "status": "running"}


class ExecuteRequest(BaseModel):
    question: str = Field("", description="Ask the agent this instead of running its main(). Empty = run main().",
                          examples=["What are good comedy shows to watch?"])
    inputs: dict = Field(default_factory=dict, description="Values for the agent's Inputs form (sandbox.inputs schema)")


@app.post("/runs/{run_id}/execute")
async def execute_run(run_id: uuid.UUID, req: ExecuteRequest | None = None):
    state = await build_state(run_id)
    if not state.get("code"):
        raise HTTPException(status_code=409, detail="this run has no code yet")
    question = (req.question.strip() if req else "") or None
    inputs = (req.inputs if req else None) or None
    if not start_execution(run_id, state["code"], state.get("revision", 0), question, inputs):
        raise HTTPException(status_code=409, detail="already running")
    return {"run_id": run_id, "execution": "running", "question": question}


@app.get("/runs/{run_id}/export")
async def export_run(run_id: uuid.UUID):
    """Download the build's latest code as a zip: agent.py, requirements.txt, README.md."""
    run = await get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="run not found")
    state = await build_state(run_id)
    if not state.get("code"):
        raise HTTPException(status_code=409, detail="this run has no code yet")
    docs = []
    for f in await run_files(run_id):
        path = file_path(f["file_id"], f["filename"])
        for p, name in ((path, f["filename"]), (path + ".forge-index.json", f["filename"] + ".forge-index.json")):
            if os.path.exists(p):
                with open(p, "rb") as fh:
                    docs.append((name, fh.read()))
    data = export_zip(description=run["description"], code=state["code"], model_output=run["output"],
                      revision=state.get("revision", 0), files=docs)
    return Response(data, media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{export_filename(run["description"])}"'})


@app.post("/runs/{run_id}/retry")
async def retry_run(run_id: uuid.UUID):
    """Re-run a failed (or interrupted) build from the step where it stopped."""
    run = await get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="run not found")
    if run["status"] not in ("failed", "interrupted"):
        raise HTTPException(status_code=409, detail=f"run is '{run['status']}', not failed or interrupted")
    if not await retry_build(run_id):
        raise HTTPException(status_code=409, detail="nothing to retry: the build has no unfinished step")
    return {"run_id": run_id, "status": "running"}


@app.get("/internal/egress/{token}")
async def egress_lookup(token: str):
    """For the egress proxy: which extra hosts the run holding this one-time token may reach.
    The sandbox can't reach the api, so it can't call this."""
    hosts = egress_hosts(token)
    if hosts is None:
        raise HTTPException(status_code=404, detail="unknown token")
    return {"hosts": hosts}


@app.get("/egress/sites")
async def egress_sites():
    """The default sites and the egress registry (including removed sites), with what the
    knowledge graph knows about each site."""
    known = {site["host"]: site["description"] for site in (await kg_overview())["sites"]}
    registry = [{**site, "about": known.get(site["host"])} for site in await list_sites()]
    return {"defaults": allowed_sites(), "registry": registry}


@app.get("/knowledge")
async def knowledge():
    """The knowledge graph: capabilities with their endpoints, sites and the agents that proved them."""
    return await kg_overview()


@app.get("/knowledge/search")
async def knowledge_search(q: str):
    """What a new build asking for `q` would be told (the same lookup the workflow does)."""
    matches = await kg_lookup(q)
    return {"matches": matches, "as_given_to_the_agents": known_resources_text(matches)}


@app.post("/knowledge/rebuild")
async def knowledge_rebuild():
    """Teach the graph from every approved build whose current revision ran successfully.
    Safe to repeat (nodes and edges are upserted). One short Claude call per build."""
    learned, skipped = [], []
    for run in await list_runs(limit=500):
        if run["status"] != "approved":
            continue
        state = await build_state(run["run_id"])
        if not state.get("code") or not await revision_ran_ok(run["run_id"], state.get("revision", 0)):
            skipped.append(run["description"][:60])
            continue
        result = await record_agent(run["run_id"], run["description"], state["code"])
        learned.append({"build": run["description"][:60], **result})
    return {"learned": learned, "skipped_not_validated": skipped}


@app.delete("/egress/sites/{host}")
async def egress_remove_site(host: str):
    """Remove a site from the registry. It stays listed as removed and isn't re-added automatically."""
    if not await remove_site(host):
        raise HTTPException(status_code=404, detail="no such active site in the registry")
    return {"removed": host}


@app.get("/dashboard")
async def dashboard():
    """Everything the Overview page shows, in one call."""
    return await overview()


class ChatRequest(BaseModel):
    messages: list[dict] = Field(description='[{"role": "user"|"assistant", "content": "..."}], last one from the user')


@app.post("/assistant")
async def assistant_chat(req: ChatRequest):
    """Forge Assistant: chat about builds, spend and knowledge; can start a build when asked."""
    if not req.messages or req.messages[-1].get("role") != "user":
        raise HTTPException(status_code=422, detail="the last message must be from the user")
    return await chat(req.messages)


@app.post("/assistant/stream")
async def assistant_chat_stream(req: ChatRequest):
    """Forge Assistant, streamed as Server-Sent Events: `status` while it looks things up,
    `delta` for each piece of the answer, then `done` (or `error`)."""
    if not req.messages or req.messages[-1].get("role") != "user":
        raise HTTPException(status_code=422, detail="the last message must be from the user")

    async def events():
        try:
            async for kind, text in chat_stream(req.messages):
                yield f"event: {kind}\ndata: {json.dumps({'text': text})}\n\n"
            yield "event: done\ndata: {}\n\n"
        except Exception as exc:
            await log_error("assistant.stream", exc)
            message = json.dumps({"message": "Sorry, something went wrong answering that."})
            yield f"event: error\ndata: {message}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.post("/files")
async def upload_files(files: list[UploadFile]):
    """Upload PDF, CSV or XLSX documents (up to 20 MB each). Returns each file's id and profile
    (columns and sample rows, or page count and opening text). Pass the ids to POST /runs."""
    saved, errors = [], []
    for upload in files:
        data = await upload.read(MAX_FILE_BYTES + 1)
        try:
            saved.append(await save_upload(upload.filename, data))
        except ValueError as exc:
            errors.append(str(exc))
    if errors and not saved:
        raise HTTPException(status_code=422, detail="; ".join(errors))
    return {"files": saved, "errors": errors}


@app.get("/runs/{run_id}/files")
async def read_run_files(run_id: uuid.UUID):
    """The documents a build works with."""
    return await run_files(run_id)


@app.post("/runs/{run_id}/files/{file_id}/replace")
async def replace_run_file(run_id: uuid.UUID, file_id: uuid.UUID, file: UploadFile):
    """Upload a new version of one of the build's files. It's stored under the original file
    name (the one the agent opens). Returns what changed, and starts the routine if one is saved."""
    state = await build_state(run_id)
    data = await file.read(MAX_FILE_BYTES + 1)
    try:
        new = await replace_file(run_id, file_id, file.filename, data)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    routine_run_id = None
    if state.get("code"):
        version = {"file_id": new["file_id"], "filename": new["filename"], "uploaded_as": new["uploaded_as"],
                   "changes": new["changes"], "warnings": new["warnings"]}
        routine_run_id = await start_routine(run_id, state["code"], state.get("revision", 0), "upload", [version])
    return {"file": {k: new[k] for k in ("file_id", "filename", "kind", "size_bytes", "profile", "uploaded_as")},
            "changes": new["changes"], "warnings": new["warnings"], "routine_run_id": routine_run_id}


@app.post("/runs/{run_id}/files/add")
async def add_run_files(run_id: uuid.UUID, files: list[UploadFile]):
    """Attach more files to a build (one or several, e.g. another month's CSV). Reports whether
    each matches an existing file's layout, warns if the agent won't read them yet (with
    suggested feedback to fix that), and runs the routine once if one is saved."""
    if await get_run(run_id) is None:
        raise HTTPException(status_code=404, detail="run not found")
    state = await build_state(run_id)
    uploads = [(u.filename, await u.read(MAX_FILE_BYTES + 1)) for u in files]
    result = await add_files(run_id, uploads, state.get("code"))
    if not result["files"]:
        raise HTTPException(status_code=422, detail="; ".join(result["errors"]) or "no files")
    routine_run_id = None
    if state.get("code") and not result["suggested_feedback"]:
        versions = [{"file_id": f["file_id"], "filename": f["filename"], "uploaded_as": f["filename"],
                     "changes": ["added" + (f" (same layout as {f['same_layout_as']})" if f["same_layout_as"] else "")],
                     "warnings": []} for f in result["files"]]
        routine_run_id = await start_routine(run_id, state["code"], state.get("revision", 0), "upload", versions)
    return {**result, "routine_run_id": routine_run_id}


class RoutineRequest(BaseModel):
    steps: list[str] = Field(default_factory=list, max_length=MAX_STEPS, examples=[[
        "Summarize my newest round", "Compare it to my average, hole by hole", "What should I practice this week?"]])


@app.get("/runs/{run_id}/routine")
async def read_routine(run_id: uuid.UUID):
    return {"steps": await get_routine(run_id), "running": routine_running(run_id)}


@app.put("/runs/{run_id}/routine")
async def write_routine(run_id: uuid.UUID, req: RoutineRequest):
    if await get_run(run_id) is None:
        raise HTTPException(status_code=404, detail="run not found")
    return {"steps": await save_routine(run_id, req.steps)}


@app.post("/runs/{run_id}/routine/run")
async def run_routine(run_id: uuid.UUID):
    state = await build_state(run_id)
    if not state.get("code"):
        raise HTTPException(status_code=409, detail="this build has no code yet")
    if not await get_routine(run_id):
        raise HTTPException(status_code=409, detail="add some steps first")
    files = [{"file_id": f["file_id"], "filename": f["filename"]} for f in await run_files(run_id)]
    routine_run_id = await start_routine(run_id, state["code"], state.get("revision", 0), "manual", files)
    if routine_run_id is None:
        raise HTTPException(status_code=409, detail="the routine is already running")
    return {"routine_run_id": routine_run_id, "status": "running"}


@app.get("/runs/{run_id}/routine/runs")
async def read_routine_runs(run_id: uuid.UUID, limit: int = 10):
    return await routine_runs(run_id, min(limit, 50))


class ChatRequest(BaseModel):
    question: str = Field(min_length=1, examples=["How did my newest round go?"])
    inputs: dict = Field(default_factory=dict, description="Values for the agent's run settings")
    conversation: int | None = Field(None, description="Which conversation; default the current one")


@app.get("/runs/{run_id}/chat")
async def read_chat(run_id: uuid.UUID, conversation: int | None = None):
    return await chat_messages(run_id, conversation)


@app.post("/runs/{run_id}/chat")
async def post_chat(run_id: uuid.UUID, req: ChatRequest):
    """Ask the agent something. Returns at once; the reply fills in when the run finishes
    (GET /runs/{id}/chat shows it as status 'running' until then)."""
    state = await build_state(run_id)
    if not state.get("code"):
        raise HTTPException(status_code=409, detail="this agent has no code yet")
    started = await send_chat(run_id, state["code"], state.get("revision", 0), req.question.strip(),
                              req.inputs or None, req.conversation)
    if started is None:
        raise HTTPException(status_code=409, detail="it's still answering your last question")
    return started


@app.post("/runs/{run_id}/chat/new")
async def post_new_conversation(run_id: uuid.UUID):
    return {"conversation": await new_conversation(run_id)}


class PinRequest(BaseModel):
    pinned: bool = True


@app.post("/runs/{run_id}/chat/{message_id}/pin")
async def post_pin(run_id: uuid.UUID, message_id: int, req: PinRequest):
    if not await pin_message(run_id, message_id, req.pinned):
        raise HTTPException(status_code=404, detail="answer not found")
    return {"id": message_id, "pinned": req.pinned}


class AgentSettingsRequest(BaseModel):
    mode: str | None = Field(None, description="report | ask | auto (use the plan's choice)")
    model: str | None = Field(None, description="auto | fast (Haiku) | balanced (Sonnet) | best (Opus)")
    budget_usd: float | None = Field(None, description="monthly limit for this agent's runs, in USD")
    clear_budget: bool = Field(False, description="true to remove the monthly limit")
    schedule: dict | None = Field(None, examples=[{"kind": "daily", "time": "08:00", "tz": "America/Edmonton"},
                                                  {"kind": "interval", "hours": 3}, {"kind": "off"}])
    on_home: bool | None = None


@app.get("/runs/{run_id}/agent_settings")
async def read_agent_settings(run_id: uuid.UUID):
    return await agent_settings(run_id, await build_state(run_id))


@app.put("/runs/{run_id}/agent_settings")
async def write_agent_settings(run_id: uuid.UUID, req: AgentSettingsRequest):
    if await get_run(run_id) is None:
        raise HTTPException(status_code=404, detail="run not found")
    try:
        await save_agent_settings(run_id, req.mode, req.schedule, req.on_home, req.model, req.budget_usd, req.clear_budget)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    return await agent_settings(run_id, await build_state(run_id))


@app.post("/runs/{run_id}/report")
async def refresh_report(run_id: uuid.UUID):
    """Run the agent's main() for a fresh report card. Returns at once; GET /runs/{id}/reports
    shows it as 'running' until it finishes."""
    state = await build_state(run_id)
    if not state.get("code"):
        raise HTTPException(status_code=409, detail="this agent has no code yet")
    report_id = await start_report(run_id, state["code"], state.get("revision", 0), "manual")
    if report_id is None:
        raise HTTPException(status_code=409, detail="it's already updating")
    return {"report_id": report_id, "status": "running"}


@app.get("/runs/{run_id}/reports")
async def read_reports(run_id: uuid.UUID, limit: int = 10):
    return await report_runs(run_id, min(limit, 50))


@app.get("/cards")
async def read_cards():
    return await home_cards()


_structures: dict = {}   # (run_id, revision) -> structure, for builds checked before the canvas existed


@app.get("/runs/{run_id}/structure")
async def read_structure(run_id: uuid.UUID):
    """The agent's parts for the canvas: agents (instructions, tools with the sites and files they
    use, output), workflow steps, plus its shape, files and how it's triggered. Builds checked
    before this existed are re-checked offline in the sandbox (no model calls) and cached."""
    state = await build_state(run_id)
    if not state.get("code"):
        raise HTTPException(status_code=409, detail="this agent has no code yet")
    sandbox = state.get("sandbox") or {}
    structure = sandbox.get("structure")
    if structure is None:
        key = (str(run_id), state.get("revision"))
        if key not in _structures:
            report = await check_code(state["code"], files_payload(await run_files(run_id)))
            _structures[key] = {"structure": report.get("structure"), "kind": report.get("kind"),
                                "graph": report.get("graph"), "inputs": report.get("inputs")}
        cached = _structures[key]
        structure, sandbox = cached["structure"], {**sandbox, **{k: v for k, v in cached.items() if k != "structure"}}
    return {"structure": structure or {"agents": [], "nodes": {}}, "kind": sandbox.get("kind"),
            "graph": sandbox.get("graph"), "inputs": sandbox.get("inputs"),
            "files": [{k: f[k] for k in ("file_id", "filename", "kind")} for f in state.get("files") or []],
            "agent": await agent_settings(run_id, state), "default_sites": allowed_sites()}


@app.delete("/runs/{run_id}/files/{file_id}")
async def delete_run_file(run_id: uuid.UUID, file_id: uuid.UUID):
    """Remove a file from an agent (deleted for good if no other agent uses it)."""
    state = await build_state(run_id)
    try:
        return await remove_file(run_id, file_id, state.get("code"))
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.delete("/runs/{run_id}")
async def delete_run(run_id: uuid.UUID, forever: bool = False):
    """Delete an agent. It disappears at once and can be restored for 30 days (POST /runs/{id}/restore_deleted);
    forever=true removes its content now. Its cost records are always kept, so spend totals stay true."""
    run = await get_run(run_id, include_deleted=True)
    if run is None or run.get("purged"):
        raise HTTPException(status_code=404, detail="run not found")
    if run["status"] == "running" or report_busy(run_id) or chat_busy(run_id) or routine_running(run_id):
        raise HTTPException(status_code=409, detail="it's busy right now; try again when it has finished")
    result = await soft_delete(run_id)
    if forever:
        return {**result, **(await purge(run_id))}
    return result


@app.post("/runs/{run_id}/restore_deleted")
async def restore_deleted_run(run_id: uuid.UUID):
    """Undo a delete (within 30 days)."""
    if not await undelete(run_id):
        raise HTTPException(status_code=404, detail="nothing to restore (it isn't deleted, or it was deleted for good)")
    return {"restored": str(run_id)}


@app.get("/deleted")
async def read_deleted():
    """Recently deleted agents, restorable until purge_at."""
    rows = await deleted_runs()
    for r in rows:
        r["display_name"] = display_name(r["name"], r["description"])
    return rows


class RenameRequest(BaseModel):
    name: str = Field(min_length=1, max_length=60)


@app.put("/runs/{run_id}/name")
async def rename_run(run_id: uuid.UUID, req: RenameRequest):
    if await get_run(run_id) is None:
        raise HTTPException(status_code=404, detail="run not found")
    try:
        return {"name": await set_name(run_id, req.name)}
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@app.get("/alerts")
async def read_alerts(limit: int = 30):
    """Things that went wrong while you weren't looking (failed schedules, routines, budgets)."""
    return await list_alerts(min(limit, 100))


class AlertsReadRequest(BaseModel):
    ids: list[int] = Field(default_factory=list, description="Empty = mark all as read")


@app.post("/alerts/read")
async def read_alerts_mark(req: AlertsReadRequest):
    await mark_alerts_read(req.ids or None)
    return await list_alerts()


# ---------- versions ----------

@app.get("/runs/{run_id}/versions")
async def read_versions(run_id: uuid.UUID):
    """Every version of the agent's code, newest first, with the latest test result for each."""
    versions = await list_versions(run_id)
    tests = {}
    for r in reversed(await eval_runs(run_id, 50)):
        if r["status"] == "done":
            tests[r["revision"]] = {"passed": r["passed"], "total": r["total"], "eval_run_id": r["id"]}
    return [{**v, "tests": tests.get(v["revision"])} for v in versions]


@app.post("/runs/{run_id}/versions/{revision}/restore")
async def post_restore(run_id: uuid.UUID, revision: int):
    run = await get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="run not found")
    if run["status"] == "running":
        raise HTTPException(status_code=409, detail="it's building right now; try again when it has finished")
    try:
        new_revision = await restore_build(run_id, revision)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"restored": revision, "new_revision": new_revision, "status": "running"}


class CompareRequest(BaseModel):
    question: str = Field(min_length=1)
    revisions: list[int] = Field(min_length=2, max_length=3)
    inputs: dict = Field(default_factory=dict)


@app.post("/runs/{run_id}/compare")
async def post_compare(run_id: uuid.UUID, req: CompareRequest):
    """Ask two or three versions the same question, side by side (waits for the answers)."""
    try:
        return await compare_versions(run_id, req.question.strip(), req.revisions, req.inputs or None)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


# ---------- tests (evals) ----------

class EvalRequest(BaseModel):
    question: str = Field(min_length=1)
    expect: str = Field(min_length=3, examples=["Names the 3 holes with the highest average over par"])
    inputs: dict = Field(default_factory=dict)


@app.get("/runs/{run_id}/evals")
async def read_evals(run_id: uuid.UUID):
    return {"tests": await list_evals(run_id), "running": eval_running(run_id)}


@app.post("/runs/{run_id}/evals")
async def post_eval(run_id: uuid.UUID, req: EvalRequest):
    if await get_run(run_id) is None:
        raise HTTPException(status_code=404, detail="run not found")
    try:
        return await add_eval(run_id, req.question, req.expect, req.inputs or None)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@app.delete("/runs/{run_id}/evals/{eval_id}")
async def remove_eval(run_id: uuid.UUID, eval_id: int):
    if not await delete_eval(run_id, eval_id):
        raise HTTPException(status_code=404, detail="test not found")
    return {"deleted": eval_id}


@app.post("/runs/{run_id}/evals/suggest")
async def post_suggest_evals(run_id: uuid.UUID):
    """Draft 3-5 tests from the request and plan (not saved; add the ones you like)."""
    return {"suggestions": await suggest_evals(run_id)}


class EvalRunRequest(BaseModel):
    revision: int | None = Field(None, description="Test an earlier version from the history; default the current one")


@app.post("/runs/{run_id}/evals/run")
async def post_eval_run(run_id: uuid.UUID, req: EvalRunRequest | None = None):
    eval_run_id = await start_eval_run(run_id, "manual", req.revision if req else None)
    if eval_run_id is None:
        raise HTTPException(status_code=409, detail="nothing to run: add tests first, or they're already running")
    return {"eval_run_id": eval_run_id, "status": "running"}


@app.get("/runs/{run_id}/eval_runs")
async def read_eval_runs(run_id: uuid.UUID, limit: int = 10):
    return await eval_runs(run_id, min(limit, 50))


# ---------- ratings ----------

class RatingRequest(BaseModel):
    source: str = Field(description="chat | report | tryit | routine | test")
    source_id: str
    rating: int = Field(description="1 = 👍, -1 = 👎, 0 = clear")
    note: str | None = None
    question: str | None = None
    answer: str | None = None
    revision: int | None = None


@app.post("/runs/{run_id}/ratings")
async def post_rating(run_id: uuid.UUID, req: RatingRequest):
    try:
        return await rate_answer(run_id, req.source, req.source_id, req.rating, req.note, req.question,
                                 req.answer, req.revision)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@app.get("/runs/{run_id}/ratings")
async def read_ratings(run_id: uuid.UUID):
    return {"ratings": await list_ratings(run_id), "stats": await rating_stats(run_id)}


@app.post("/runs/{run_id}/improve")
async def post_improve(run_id: uuid.UUID):
    """Turn the 👎 answers (and their notes) into feedback: builds a new version."""
    try:
        return await improve_from_feedback(run_id)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


# ---------- live runs, stop, charts ----------

@app.get("/runs/{run_id}/live")
async def read_live(run_id: uuid.UUID, since: str = ""):
    """What the agent is doing right now (tools called, thinking, writing), for runs in progress.
    since = "<run_key>:<n>,..." returns only newer events per run."""
    offsets = {}
    for part in filter(None, since.split(",")):
        key, _, n = part.partition(":")
        if n.isdigit():
            offsets[key] = int(n)
    return await live_progress(run_id, offsets)


@app.post("/runs/{run_id}/stop")
async def post_stop(run_id: uuid.UUID):
    """Stop this agent's runs in progress (chat, report, Try it, routine, tests)."""
    return {"stopped": await stop_runs(run_id)}


@app.get("/outputs/{output_id}")
async def read_output(output_id: uuid.UUID):
    """A chart or file an agent made. Images display; other files download. Nothing can run scripts."""
    out = await get_output(output_id)
    if out is None:
        raise HTTPException(status_code=404, detail="not found")
    inline = out["mime"].startswith("image/")   # images show in the page; other files download
    safe_name = re.sub(r'[^A-Za-z0-9._ -]+', "_", out["name"])
    return Response(bytes(out["data"]), media_type=out["mime"], headers={
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=31536000, immutable",
        "Content-Disposition": f'{"inline" if inline else "attachment"}; filename="{safe_name}"'})


# ---------- keys (vault) ----------

class SecretRequest(BaseModel):
    name: str = Field(examples=["SPORTS_API_KEY"])
    value: str


@app.get("/secrets")
async def read_secrets():
    """Key names (never the values), the last 4 characters, and which agents use each."""
    return await list_secrets()


@app.put("/secrets")
async def write_secret(req: SecretRequest):
    try:
        return await set_secret(req.name, req.value)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@app.delete("/secrets/{name}")
async def remove_secret(name: str):
    if not await delete_secret(name):
        raise HTTPException(status_code=404, detail="key not found")
    return {"deleted": name}


# ---------- destinations and delivery ----------

class DestinationRequest(BaseModel):
    kind: str = Field(description="slack | webhook | email")
    name: str = ""
    config: dict = Field(description='slack/webhook: {"url"}; email: {"host", "port", "username", "password", "from", "to"}')


@app.get("/destinations")
async def read_destinations():
    return await list_destinations()


@app.post("/destinations")
async def post_destination(req: DestinationRequest):
    try:
        return await add_destination(req.kind, req.name, req.config)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@app.delete("/destinations/{dest_id}")
async def remove_destination(dest_id: int):
    if not await delete_destination(dest_id):
        raise HTTPException(status_code=404, detail="destination not found")
    return {"deleted": dest_id}


@app.post("/destinations/{dest_id}/test")
async def post_test_destination(dest_id: int):
    try:
        return await test_destination(dest_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


class DeliverRequest(BaseModel):
    destinations: list[int] = Field(default_factory=list)
    on: list[str] = Field(default_factory=list, description="any of: report, routine, webhook")


@app.get("/runs/{run_id}/deliver")
async def read_deliver(run_id: uuid.UUID):
    async with pool.connection() as conn:
        cursor = await conn.execute("SELECT deliver FROM files.agent_settings WHERE run_id = %s", (run_id,))
        row = await cursor.fetchone()
    return {"deliver": (row[0] if row else None) or {}, "recent": await recent_deliveries(run_id)}


@app.put("/runs/{run_id}/deliver")
async def write_deliver(run_id: uuid.UUID, req: DeliverRequest):
    bad = [e for e in req.on if e not in ("report", "routine", "webhook")]
    if bad:
        raise HTTPException(status_code=422, detail=f"unknown event: {bad[0]}")
    known = {d["id"] for d in await list_destinations()}
    if any(d not in known for d in req.destinations):
        raise HTTPException(status_code=422, detail="unknown destination")
    async with pool.connection() as conn:
        await conn.execute("INSERT INTO files.agent_settings (run_id) VALUES (%s) ON CONFLICT DO NOTHING", (run_id,))
        await conn.execute("UPDATE files.agent_settings SET deliver = %s, updated_at = now() WHERE run_id = %s",
                           (Jsonb({"destinations": req.destinations, "on": req.on}), run_id))
    return await read_deliver(run_id)


# ---------- publishing ----------

async def ask_once(run_id, question: str | None, inputs: dict | None, label: str) -> dict:
    """Run the agent once and wait for the answer (share page, API, webhook trigger, MCP)."""
    state = await build_state(run_id)
    if not state.get("code"):
        raise HTTPException(status_code=409, detail="this agent has no code yet")
    current_run_id.set(run_id)
    token, _ = new_egress_token(state["code"])
    try:
        result = await sandbox_run(run_id, state["code"], question, inputs, token)
    finally:
        drop_egress_token(token)
    cost = trace_cost(result.get("trace"))
    await log_sandbox_result(command=f"{label} (revision {state.get('revision', 0)})" + (f": {question[:300]}" if question else ""),
                             exit_code=result.get("exit_code"), stdout=result.get("stdout") or "",
                             stderr=result.get("stderr") or "", duration_ms=result.get("duration_ms"),
                             trace=result.get("trace"), cost_usd=cost, inputs=inputs, outputs=result.get("outputs"))
    ok = result.get("exit_code") == 0
    return {"ok": ok, "answer": (result.get("stdout") or "").strip() if ok else None,
            "error": None if ok else ((result.get("stderr") or "").strip()[-1500:] or "The agent crashed."),
            "outputs": [{**o, "url": f"/api/outputs/{o['id']}"} for o in result.get("outputs") or []],
            "duration_ms": result.get("duration_ms"), "cost_usd": cost, "name": state.get("name")}


@app.get("/runs/{run_id}/publish")
async def read_publish(run_id: uuid.UUID):
    return await publish_state(run_id)


class PublishRequest(BaseModel):
    share: bool | None = None
    webhook: bool | None = None
    rotate_webhook: bool = False


async def _require_approved(run_id) -> None:
    run = await get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="run not found")
    if run["status"] != "approved":
        raise HTTPException(status_code=409, detail="Approve this agent before publishing it.")


@app.put("/runs/{run_id}/publish")
async def write_publish(run_id: uuid.UUID, req: PublishRequest):
    if req.share or req.webhook or req.rotate_webhook:   # turning things off is always allowed
        await _require_approved(run_id)
    elif await get_run(run_id) is None:
        raise HTTPException(status_code=404, detail="run not found")
    if req.share is not None:
        await set_share(run_id, req.share)
    if req.webhook is not None or req.rotate_webhook:
        current = await publish_state(run_id)
        await set_webhook(run_id, current["webhook_enabled"] if req.webhook is None else req.webhook, req.rotate_webhook)
    return await publish_state(run_id)


@app.post("/runs/{run_id}/api_key")
async def post_api_key(run_id: uuid.UUID):
    """A new private API key for this agent (replaces the old one). Shown only this once."""
    await _require_approved(run_id)
    return {"api_key": await new_api_key(run_id), "endpoint": f"/v1/agents/{run_id}/ask"}


@app.delete("/runs/{run_id}/api_key")
async def remove_api_key(run_id: uuid.UUID):
    await revoke_api_key(run_id)
    return await publish_state(run_id)


class AskRequest(BaseModel):
    question: str | None = Field(None, description="Empty runs the agent's regular update (its main())")
    inputs: dict = Field(default_factory=dict)


@app.post("/runs/{run_id}/ask")
async def post_ask(run_id: uuid.UUID, req: AskRequest):
    """Ask the agent and wait for the answer (used by the MCP server; the api isn't public)."""
    return await ask_once(run_id, (req.question or "").strip() or None, req.inputs or None, "api")


@app.post("/v1/agents/{run_id}/ask")
async def public_api_ask(run_id: uuid.UUID, req: AskRequest, authorization: str = Header("")):
    """A published agent's API: send Authorization: Bearer <its API key>."""
    key = authorization.removeprefix("Bearer ").strip()
    if not key or str(await agent_for_api_key(key)) != str(run_id):
        raise HTTPException(status_code=401, detail="missing or wrong API key")
    return await ask_once(run_id, (req.question or "").strip() or None, req.inputs or None, "api")


@app.get("/public/share/{token}")
async def public_share_info(token: str):
    run_id = await agent_for_share(token)
    if run_id is None:
        raise HTTPException(status_code=404, detail="this link isn't shared (any more)")
    run = await get_run(run_id)
    state = await build_state(run_id)
    settings_ = await agent_settings(run_id, state)
    return {"name": state.get("name"), "description": run["description"] if run else "",
            "scope": state.get("scope"), "mode": settings_["mode"], "inputs": (state.get("sandbox") or {}).get("inputs")}


@app.post("/public/share/{token}/ask")
async def public_share_ask(token: str, req: AskRequest):
    run_id = await agent_for_share(token)
    if run_id is None:
        raise HTTPException(status_code=404, detail="this link isn't shared (any more)")
    return await ask_once(run_id, (req.question or "").strip() or None, req.inputs or None, "share")


@app.post("/hooks/{token}")
async def webhook_trigger(token: str, req: AskRequest | None = None):
    """Run an agent from anywhere (Zapier, a script, a phone shortcut). Returns at once; the result
    is delivered to the agent's destinations (if "webhook" is ticked)."""
    run_id = await agent_for_webhook(token)
    if run_id is None:
        raise HTTPException(status_code=404, detail="unknown or disabled webhook")
    question = ((req.question if req else None) or "").strip() or None

    async def run_and_deliver():
        current_run_id.set(run_id)
        try:
            result = await ask_once(run_id, question, (req.inputs if req else None) or None, "webhook")
            text = result["answer"] if result["ok"] else f"It failed: {result['error']}"
            await deliver(run_id, "webhook", result.get("name") or "Agent result", text, outputs=result.get("outputs"))
        except Exception as exc:
            await log_error("webhook", exc)

    task = asyncio.create_task(run_and_deliver())
    _webhook_tasks.add(task)
    task.add_done_callback(_webhook_tasks.discard)
    return {"accepted": True, "agent_id": str(run_id)}


_webhook_tasks: set = set()


@app.get("/templates")
async def read_templates():
    """Starter templates for the build box."""
    return TEMPLATES


# ---------- accounts ----------

def _set_cookie(response: Response, request: Request, token: str) -> None:
    response.set_cookie(SESSION_COOKIE, token, max_age=SESSION_DAYS * 86400, httponly=True, samesite="lax",
                        secure=request.headers.get("x-forwarded-proto") == "https", path="/")


class SetupRequest(BaseModel):
    email: str
    name: str = ""
    password: str


class LoginRequest(BaseModel):
    email: str
    password: str


@app.get("/auth/status")
async def auth_status(request: Request):
    """setup_needed: no accounts yet (the app is open). user: who's signed in."""
    exists = await users_exist()
    user = await session_user(request.cookies.get(SESSION_COOKIE)) if exists else None
    return {"setup_needed": not exists, "login_required": exists, "user": user}


@app.post("/auth/setup")
async def auth_setup(req: SetupRequest, request: Request, response: Response):
    """Create the first account (an admin). Only works while there are no accounts."""
    if await users_exist():
        raise HTTPException(status_code=409, detail="an account already exists; sign in instead")
    try:
        user = await create_user(req.email, req.name, req.password, "admin")
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    _set_cookie(response, request, await new_session(user["id"]))
    return {"user": user}


@app.post("/auth/login")
async def auth_login(req: LoginRequest, request: Request, response: Response):
    user = await check_login(req.email, req.password)
    if user is None:
        raise HTTPException(status_code=401, detail="That email and password don't match.")
    _set_cookie(response, request, await new_session(user["id"]))
    return {"user": user}


@app.post("/auth/logout")
async def auth_logout(request: Request, response: Response):
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        await end_session(token)
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"signed_out": True}


class PasswordRequest(BaseModel):
    current: str = ""
    new: str


@app.post("/auth/password")
async def auth_password(req: PasswordRequest, request: Request):
    user = getattr(request.state, "user", None)
    if user is None:
        raise HTTPException(status_code=401, detail="Please sign in.")
    try:
        await set_password(user["id"], req.current, req.new)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    return {"changed": True, "next": "sign in again with the new password"}


class NewUserRequest(BaseModel):
    email: str
    name: str = ""
    role: str = "member"
    password: str = Field(description="A first password; they can change it after signing in")


class UpdateUserRequest(BaseModel):
    name: str | None = None
    role: str | None = None
    password: str | None = Field(None, description="Set a new password for them")


@app.get("/users")
async def read_users():
    return await list_users()


@app.post("/users")
async def post_user(req: NewUserRequest):
    try:
        return await create_user(req.email, req.name, req.password, req.role)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@app.patch("/users/{user_id}")
async def patch_user(user_id: uuid.UUID, req: UpdateUserRequest):
    try:
        if req.password:
            await set_password(user_id, None, req.password, by_admin=True)
        return await update_user(user_id, req.name, req.role)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@app.delete("/users/{user_id}")
async def remove_user(user_id: uuid.UUID, request: Request):
    me = getattr(request.state, "user", None)
    if me and me["id"] == str(user_id):
        raise HTTPException(status_code=409, detail="you can't delete your own account")
    try:
        if not await delete_user(user_id):
            raise HTTPException(status_code=404, detail="account not found")
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    return {"deleted": str(user_id)}
