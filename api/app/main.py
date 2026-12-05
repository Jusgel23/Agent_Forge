"""FastAPI app. Step 1 endpoints:

  POST /runs        describe an agent -> the coder writes it (waits until done)
  GET  /runs/{id}   the run and its full log timeline
  GET  /health      liveness check

Open http://localhost:8000/docs to try them in the browser.
"""

import uuid
from contextlib import *

from fastapi import *
from pydantic import *

from app.coder import *
from app.config import *
from app.db import *
from app.logs import *


@asynccontextmanager
async def lifespan(app):
    await open_db()
    yield
    await close_db()


app = FastAPI(title="Agent Forge", lifespan=lifespan)


class BuildRequest(BaseModel):
    description: str = Field(min_length=5, examples=[
        "An agent that takes a GitHub repo URL and summarizes what the project does."
    ])


class BuildResult(BaseModel):
    run_id: uuid.UUID
    code: str
    output: str


@app.get("/health")
async def health():
    return {"status": "ok", "chat_model": settings.chat_model}


@app.post("/runs", response_model=BuildResult)
async def create_run(req: BuildRequest):
    run_id = await start_run(req.description)
    try:
        output, code = await write_agent(req.description)
    except Exception as exc:
        await log_error("api.create_run", exc)
        await finish_run(run_id, "failed")
        raise HTTPException(status_code=500, detail={"run_id": str(run_id), "error": repr(exc)})
    await finish_run(run_id, "succeeded", output=output, code=code)
    return BuildResult(run_id=run_id, code=code, output=output)


@app.get("/runs/{run_id}")
async def read_run(run_id: uuid.UUID):
    run = await get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="run not found")
    return run
