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
  POST /files                upload PDF / CSV / XLSX documents to build around (ids go in POST /runs file_ids)
  GET  /health               liveness check

Run statuses: running -> [awaiting_answers -> running ->] awaiting_feedback -> running -> ... -> approved (or failed).
The UI (http://localhost:3000) uses these. Or try them at http://localhost:8000/docs.
"""

import asyncio
import json
import uuid
from contextlib import *

from fastapi import *
from fastapi.encoders import *
from fastapi.responses import *
from pydantic import *

from app.allowlist import *
from app.config import *
from app.db import *
from app.executor import *
from app.export import *
from app.files import *
from app.logs import *
from app.registry import *
from app.routines import *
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
    start_scheduler()
    yield
    await stop_scheduler()
    await close_workflow()
    await close_db()


app = FastAPI(title="Agent Forge", lifespan=lifespan)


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
async def create_run(req: BuildRequest):
    run_id = await start_build(req.description, req.file_ids)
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
        with open(file_path(f["file_id"], f["filename"]), "rb") as fh:
            docs.append((f["filename"], fh.read()))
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
        await save_agent_settings(run_id, req.mode, req.schedule, req.on_home)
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
