"""One name per agent, used everywhere.

The name comes from (in order): what you renamed it to, or the planner's "Name:" line, both
stored in logs.runs.name. Older agents get one once at startup: from their plan if it has a
Name line, otherwise a short name written by Claude Haiku (a fraction of a cent each). Until
then, display_name() turns the request into a tidy title instead of a raw lowercase prompt.
"""

import re

from pydantic_ai import Agent
from pydantic_ai.models.anthropic import AnthropicModel
from pydantic_ai.providers.anthropic import AnthropicProvider
from psycopg.rows import *

from app.config import *
from app.db import *

__all__ = ["display_name", "set_name", "backfill_names"]

_LEAD = re.compile(r"^\s*(an?\s+)?(agent|workflow|bot|tool)\s+(that|which|to)\s+", re.I)


def display_name(name: str | None, description: str | None) -> str:
    """The agent's name, or a tidy title made from its request ("Tells me when the Oilers play next")."""
    if name and name.strip():
        return name.strip()[:60]
    text = _LEAD.sub("", (description or "").strip()).strip().rstrip(".")
    if not text:
        return "Untitled agent"
    text = text[0].upper() + text[1:]
    if len(text) <= 48:
        return text
    cut = text[:48].rsplit(" ", 1)[0].rstrip(",;:-")
    return cut + "…"


async def set_name(run_id, name: str) -> str:
    name = re.sub(r"\s+", " ", (name or "")).strip()[:60]
    if not name:
        raise ValueError("give it a name")
    async with pool.connection() as conn:
        await conn.execute("UPDATE logs.runs SET name = %s WHERE run_id = %s", (name, run_id))
    return name


_namer = None


def _namer_agent():
    global _namer
    if _namer is None:
        model = AnthropicModel("claude-haiku-5-5", provider=AnthropicProvider(api_key=settings.anthropic_api_key))
        _namer = Agent(model, instructions=(
            "Give the AI agent described a short name: 2 to 4 words, title case, no quotes, no trailing period, "
            "no words like 'Agent' or 'Bot' unless needed. Reply with the name only."))
    return _namer


async def backfill_names(plan_name, get_scope) -> int:
    """Name agents that don't have one yet. plan_name(scope) and get_scope(run_id) come from the workflow."""
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT run_id, description FROM logs.runs WHERE name IS NULL AND deleted_at IS NULL")
        rows = await cursor.fetchall()
    named = 0
    for row in rows:
        name = plan_name(await get_scope(row["run_id"]))
        if not name:
            try:
                name = (await _namer_agent().run(row["description"][:1500])).output.strip().strip('"').rstrip(".")[:60]
            except Exception as exc:
                print(f"[naming] couldn't name {row['run_id']}: {exc!r}", flush=True)
                continue
        if name:
            await set_name(row["run_id"], name)
            named += 1
    return named
