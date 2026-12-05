"""FastAPI app.

  POST /runs                 start a build; returns at once with a run_id (runs in the background)
  GET  /runs/{id}            status, plan, latest code, sandbox result, and the log timeline
  POST /runs/{id}/feedback   approve, or send feedback for another revision
  GET  /health               liveness check

Run statuses: running -> awaiting_feedback -> running -> ... -> approved (or failed).
Open http://localhost:8000/docs to try them in the browser.
"""

import uuid
from contextlib import *

from fastapi import *
from pydantic import *

from app.config import *
from app.db import *
from app.logs import *
from app.workflow import *


@asynccontextmanager
async def lifespan(app):
    await open_db()
    await open_workflow()
    yield
    await close_workflow()
    await close_db()


app = FastAPI(title="Agent Forge", lifespan=lifespan)


class BuildRequest(BaseModel):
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
    run_id = await start_build(req.description)
    return {"run_id": run_id, "status": "running",
            "next": f"GET /runs/{run_id} to watch progress"}


@app.get("/runs/{run_id}")
async def read_run(run_id: uuid.UUID):
    run = await get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="run not found")
    return {
        "run_id": run_id,
        "status": run["status"],
        "description": run["description"],
        "started_at": run["started_at"],
        "finished_at": run["finished_at"],
        **await build_state(run_id),
        "timeline": run["timeline"],
    }


@app.post("/runs/{run_id}/feedback")
async def send_feedback(run_id: uuid.UUID, req: FeedbackRequest):
    run = await get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="run not found")
    if run["status"] != "awaiting_feedback":
        raise HTTPException(status_code=409, detail=f"run is '{run['status']}', not awaiting feedback")
    if not req.approved and not req.feedback.strip():
        raise HTTPException(status_code=422, detail="send feedback text, or approved: true")
    await resume_build(run_id, req.approved, req.feedback)
    return {"run_id": run_id, "status": "running" if not req.approved else "finishing"}
