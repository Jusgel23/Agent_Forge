"""Per-agent configuration that every run uses: which Claude model, a monthly budget, and alerts.

Model: you can pick Fast (Haiku), Balanced (Sonnet) or Best (Opus) for each agent, or leave it
on Automatic: report agents and simple single agents run on Fast, agents that work on your files
or are multi-step workflows run on Balanced. The choice applies to every run of the agent:
Try it, chat, report cards, schedules and routines.

Budget: an optional monthly limit per agent. Runs that would start after the agent has spent
its budget this month are refused (with a clear message) and an alert is raised once a month.

Alerts: a small in-app inbox (files.alerts) for things that went wrong while you weren't
looking: a scheduled report failed, a routine step failed, a budget was reached.
"""

import datetime
import re

from psycopg.rows import *

from app.config import *
from app.db import *

__all__ = ["MODELS", "MODEL_LABELS", "effective_mode", "resolve_model", "agent_budget", "agent_month_spend",
           "budget_block", "add_alert", "list_alerts", "mark_alerts_read"]

MODELS = {"fast": "claude-haiku-5-5", "balanced": "claude-sonnet-5-5", "best": "claude-opus-5-5"}
MODEL_LABELS = {"fast": "Fast (Haiku)", "balanced": "Balanced (Sonnet)", "best": "Best (Opus)"}


def _plan_use(scope: str | None) -> str | None:
    match = re.search(r"^\W*Use\W*:?\**\s*\W*(report|ask)\b", scope or "", re.M | re.I)
    return match.group(1).lower() if match else None


def effective_mode(state: dict, stored: str | None) -> tuple[str, str]:
    """("report"|"ask", where it came from: "you" | "plan" | "guess")."""
    if stored:
        return stored, "you"
    planned = _plan_use(state.get("scope"))
    if planned:
        return planned, "plan"
    has_inputs = bool((state.get("sandbox") or {}).get("inputs"))
    return ("ask" if state.get("files") or has_inputs else "report"), "guess"


async def _settings_row(run_id) -> dict:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT mode, model, budget_usd::float8 AS budget_usd FROM files.agent_settings WHERE run_id = %s",
                             (run_id,))
        return await cursor.fetchone() or {"mode": None, "model": None, "budget_usd": None}


def _auto_tier(state: dict, mode: str) -> str:
    workflow = (state.get("sandbox") or {}).get("kind") == "workflow"
    if state.get("files") or workflow:
        return "balanced"
    return "fast"


async def resolve_model(run_id, state: dict) -> dict:
    """{tier, model, label, source: "you"|"auto"} for this agent's runs."""
    row = await _settings_row(run_id)
    if row["model"] in MODELS:
        tier, source = row["model"], "you"
    else:
        mode, _ = effective_mode(state, row["mode"])
        tier, source = _auto_tier(state, mode), "auto"
    return {"tier": tier, "model": MODELS[tier], "label": MODEL_LABELS[tier], "source": source}


async def agent_month_spend(run_id) -> float:
    """What this agent's runs cost this month (building it isn't counted)."""
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT coalesce(sum(cost_usd), 0)::float8 AS s FROM logs.sandbox_results
               WHERE run_id = %s AND created_at >= date_trunc('month', now()) AND command NOT LIKE 'check%%'""",
            (run_id,))
        return (await cursor.fetchone())["s"]


async def agent_budget(run_id) -> dict:
    row = await _settings_row(run_id)
    spent = await agent_month_spend(run_id)
    return {"budget_usd": row["budget_usd"], "spent_usd": round(spent, 4),
            "reached": row["budget_usd"] is not None and spent >= row["budget_usd"]}


async def budget_block(run_id) -> str | None:
    """A message if this agent can't run because it reached its monthly budget, else None."""
    budget = await agent_budget(run_id)
    if not budget["reached"]:
        return None
    await add_alert(run_id, "budget_reached", "An agent reached its monthly budget",
                    f"It has spent ${budget['spent_usd']:.2f} of its ${budget['budget_usd']:.2f} budget this month. "
                    "Runs are paused until next month, or raise its budget.",
                    dedupe_key=f"budget:{run_id}:{datetime.date.today():%Y-%m}")
    return (f"This agent reached its monthly budget (${budget['spent_usd']:.2f} of ${budget['budget_usd']:.2f}). "
            "Raise its budget in its settings to keep using it this month.")


async def add_alert(run_id, kind: str, title: str, body: str | None = None, dedupe_key: str | None = None) -> None:
    async with pool.connection() as conn:
        await conn.execute(
            """INSERT INTO files.alerts (run_id, kind, title, body, dedupe_key) VALUES (%s, %s, %s, %s, %s)
               ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING""",
            (run_id, kind, title, body, dedupe_key))


async def list_alerts(limit: int = 30) -> dict:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT a.id, a.run_id, a.kind, a.title, a.body, a.read, a.created_at, left(r.description, 90) AS agent
               FROM files.alerts a LEFT JOIN logs.runs r USING (run_id) ORDER BY a.id DESC LIMIT %s""", (limit,))
        alerts = await cursor.fetchall()
        await cursor.execute("SELECT count(*)::int AS n FROM files.alerts WHERE NOT read")
        unread = (await cursor.fetchone())["n"]
    return {"unread": unread, "alerts": alerts}


async def mark_alerts_read(ids: list[int] | None = None) -> None:
    async with pool.connection() as conn:
        if ids:
            await conn.execute("UPDATE files.alerts SET read = true WHERE id = ANY(%s)", (ids,))
        else:
            await conn.execute("UPDATE files.alerts SET read = true WHERE NOT read")
