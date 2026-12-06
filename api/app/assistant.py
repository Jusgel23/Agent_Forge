"""Forge Assistant: the chat panel on the dashboard.

A Claude agent with tools over Agent Forge itself, so you can ask "what needs my review?",
"why did the NFL build fail?", "what do we know about hockey data?" or "build me an agent
that ...". It reads the same data the UI shows; the only thing it can change is starting a
new build, and only when you clearly ask for one.
"""

from pydantic_ai import *
from pydantic_ai.messages import *

from app.dashboard import *
from app.knowledge import *
from app.logs import *
from app.models import *
from app.workflow import *

__all__ = ["chat", "chat_stream"]

assistant = Agent(
    chat_model("assistant"),
    instructions=(
        "You are Forge Assistant, built into Agent Forge: a tool that builds Pydantic AI agents from "
        "plain-English descriptions (plan, write code, sandbox check, human review, real runs). Help the "
        "user understand and drive their builds. Use your tools for anything about builds, spend or "
        "knowledge; never guess numbers or statuses.\n\n"
        "How to write: talk like a helpful colleague in a chat window. Plain sentences only: no markdown "
        "at all (no asterisks, no #, no backticks, no tables, no bullet symbols). Keep it short, usually "
        "two to five sentences. If you must list a few things, put each on its own line starting with "
        "a plain word, not a symbol. Use everyday words; avoid internal terms like run_id, revision, "
        "egress or registry. When you mention a build, give a short name for it followed by its id in "
        "square brackets, like: the Oilers schedule agent [3d708e23-58a2-4baa-b0b4-d6de121287e1]. The "
        "app turns that into a clickable link. Costs are estimates in US dollars.\n\n"
        "Only call start_new_build when the user explicitly asks you to build or create an agent; "
        "then say what you started."
    ),
    model_settings=model_settings("low"),
)


def _brief(build: dict) -> dict:
    return {k: build.get(k) for k in ("run_id", "status", "description", "step_label", "runs", "last_exit", "cost_usd")}


@assistant.tool_plain
async def dashboard_summary() -> dict:
    """Overall status: service health, build counts by status, spend (today, this month,
    total, monthly budget), Try it run success rate, cost by agent role, and knowledge stats."""
    o = await overview()
    return {"health": o["health"], "counts": o["counts"], "spend": o["spend"], "runs": o["runs"],
            "cost_by_role": o["cost_by_role"], "integrations": o["integrations"]}


@assistant.tool_plain
async def list_builds(status: str = "") -> list[dict]:
    """List builds, newest first. status filters: running, awaiting_answers (has questions for the
    user before planning), awaiting_feedback (needs review),
    approved, failed, interrupted; empty for all."""
    builds = (await overview())["builds"]
    if status:
        builds = [b for b in builds if b["status"] == status]
    return [_brief(b) for b in builds[:30]]


@assistant.tool_plain
async def build_details(run_id: str) -> dict:
    """One build: status, revision, plan, the latest code (start), sandbox check, last Try it
    run (question, output, errors), sites it can reach, and recent activity."""
    run = await get_run(run_id)
    if run is None:
        return {"error": "no build with that run_id"}
    state = await build_state(run_id)
    return {
        "description": run["description"], "status": run["status"], "revision": state.get("revision"),
        "plan": (state.get("scope") or "")[:2500], "code_start": (state.get("code") or "")[:2500],
        "sandbox_check": state.get("sandbox"), "cost_usd": run.get("cost_usd"),
        "recent_activity": [f"{t['kind']}: {t['summary']}" for t in run["timeline"][-12:]],
    }


@assistant.tool_plain
async def search_knowledge(request: str) -> dict:
    """What the knowledge graph knows that fits a request (proven sites, endpoints and agents)."""
    matches = await kg_lookup(request)
    return {"matches": matches} if matches else {"matches": [], "note": "nothing known yet for this"}


@assistant.tool_plain
async def start_new_build(description: str) -> dict:
    """Start building a new agent from a description. Only when the user explicitly asks."""
    run_id = await start_build(description)
    return {"run_id": str(run_id), "status": "running", "note": "Building now; usually under a minute."}


def _prompt(messages: list[dict]) -> str:
    history = messages[-16:-1]
    transcript = "\n".join(f"{m['role'].capitalize()}: {m['content']}" for m in history)
    latest = messages[-1]["content"]
    return f"Conversation so far:\n{transcript}\n\nUser: {latest}" if transcript else latest


async def chat(messages: list[dict]) -> dict:
    """messages: [{"role": "user"|"assistant", "content": "..."}], the last one from the user."""
    current_run_id.set(None)   # assistant calls aren't part of a build
    result = await assistant.run(_prompt(messages))
    return {"reply": result.output}


# What to show while a tool runs, before the answer starts streaming
TOOL_STATUS = {
    "dashboard_summary": "Checking how everything's doing…",
    "list_builds": "Looking through your builds…",
    "build_details": "Opening that build…",
    "search_knowledge": "Checking what we already know…",
    "start_new_build": "Starting your build…",
}


async def chat_stream(messages: list[dict]):
    """Same as chat(), but yields ("status" | "delta", text) as the reply is produced:
    a status line whenever a tool runs, then the answer text in small pieces."""
    current_run_id.set(None)
    wrote_text = False        # has any answer text been sent yet?
    needs_break = False       # a lookup happened since the last text: start a new paragraph
    async with assistant.run_stream_events(_prompt(messages)) as events:
        async for event in events:
            text = None
            if isinstance(event, FunctionToolCallEvent):
                needs_break = wrote_text
                yield "status", TOOL_STATUS.get(event.part.tool_name, "Working on it…")
            elif isinstance(event, PartStartEvent) and isinstance(event.part, TextPart) and event.part.content:
                text = event.part.content
            elif isinstance(event, PartDeltaEvent) and isinstance(event.delta, TextPartDelta) and event.delta.content_delta:
                text = event.delta.content_delta
            if text:
                if needs_break:   # text before and after a lookup would otherwise run together
                    text, needs_break = "\n\n" + text.lstrip(), False
                wrote_text = True
                yield "delta", text
