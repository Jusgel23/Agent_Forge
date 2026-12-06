"""Report agents: agents that do one fixed job (next game, today's weather) get a live card
instead of a chat. Refresh runs the agent's main(); a schedule can run it automatically;
cards can be shown on Home; every result is kept as history (files.report_runs).

How an agent's page works ("report" card or "ask" chat) comes from, in order: your choice
(files.agent_settings.mode), the planner's "Use:" line, or a guess (no files and no run
settings = report).

A report run is a small LangGraph graph like the others:

    START -> report_prepare -> report_execute -> report_record -> END

The scheduler is a loop in the api that checks every minute which schedules are due. It
skips runs while the month's spend is at or over MONTHLY_BUDGET_USD.
"""

import asyncio
import datetime
import re
import typing
import zoneinfo

from langgraph.graph import *
from psycopg.rows import *
from psycopg.types.json import *

from app.config import *
from app.db import *
from app.executor import *
from app.logs import *
from app.workflow import *

__all__ = ["plan_use", "agent_settings", "save_agent_settings", "start_report", "report_runs", "report_busy",
           "home_cards", "start_scheduler", "stop_scheduler"]

TICK_S = 60
_busy: set = set()
_tasks: set = set()
_scheduler: asyncio.Task | None = None


def plan_use(scope: str | None) -> str | None:
    """The planner's "Use: report|ask" line, if any."""
    match = re.search(r"^\W*Use\W*:?\**\s*\W*(report|ask)\b", scope or "", re.M | re.I)
    return match.group(1).lower() if match else None


def report_busy(run_id) -> bool:
    return str(run_id) in _busy


# ---------- settings ----------

def _clean_schedule(schedule: dict | None) -> dict:
    schedule = schedule or {}
    kind = schedule.get("kind")
    if kind == "interval":
        hours = max(1, min(int(schedule.get("hours") or 24), 168))
        return {"kind": "interval", "hours": hours}
    if kind == "daily":
        time = str(schedule.get("time") or "08:00")
        if not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", time):
            raise ValueError("time must look like 08:00")
        tz = str(schedule.get("tz") or "UTC")
        try:
            zoneinfo.ZoneInfo(tz)
        except Exception:
            raise ValueError(f"unknown time zone: {tz}")
        return {"kind": "daily", "time": time, "tz": tz}
    return {"kind": "off"}


def _next_run(schedule: dict, last_scheduled: datetime.datetime | None, now: datetime.datetime) -> datetime.datetime | None:
    """When the schedule is next due (may be in the past = due now)."""
    if schedule.get("kind") == "interval":
        return (last_scheduled + datetime.timedelta(hours=schedule["hours"])) if last_scheduled else now
    if schedule.get("kind") == "daily":
        tz = zoneinfo.ZoneInfo(schedule["tz"])
        hour, minute = map(int, schedule["time"].split(":"))
        local_now = now.astimezone(tz)
        slot = local_now.replace(hour=hour, minute=minute, second=0, microsecond=0)   # today's time
        if last_scheduled is None:   # new schedule: start at the next time it comes round
            return slot if local_now < slot else slot + datetime.timedelta(days=1)
        if last_scheduled >= slot:   # already ran today
            return slot + datetime.timedelta(days=1)
        return slot                  # today's run is due (or will be, later today)
    return None


async def _last_scheduled(conn, run_id):
    cursor = conn.cursor(row_factory=dict_row)
    await cursor.execute("SELECT max(created_at) AS t FROM files.report_runs WHERE run_id = %s AND trigger = 'schedule'",
                         (run_id,))
    return (await cursor.fetchone())["t"]


async def agent_settings(run_id, state: dict) -> dict:
    """Mode (with where it came from), schedule, on_home and when it next runs."""
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT mode, schedule, on_home FROM files.agent_settings WHERE run_id = %s", (run_id,))
        row = await cursor.fetchone() or {"mode": None, "schedule": {"kind": "off"}, "on_home": False}
        last = await _last_scheduled(conn, run_id)
    planned = plan_use(state.get("scope"))
    guess = "ask" if (state.get("files") or (state.get("sandbox") or {}).get("inputs")) else "report"
    mode, source = ((row["mode"], "you") if row["mode"] else (planned, "plan") if planned else (guess, "guess"))
    now = datetime.datetime.now(datetime.timezone.utc)
    next_run = _next_run(row["schedule"], last, now)
    return {"mode": mode, "mode_source": source, "schedule": row["schedule"], "on_home": row["on_home"],
            "next_run_at": max(next_run, now) if next_run else None}


async def save_agent_settings(run_id, mode: str | None = None, schedule: dict | None = None,
                              on_home: bool | None = None) -> None:
    if mode not in (None, "report", "ask", "auto"):
        raise ValueError("mode must be report, ask or auto")
    clean = _clean_schedule(schedule) if schedule is not None else None
    async with pool.connection() as conn:
        await conn.execute("INSERT INTO files.agent_settings (run_id) VALUES (%s) ON CONFLICT DO NOTHING", (run_id,))
        if mode is not None:
            await conn.execute("UPDATE files.agent_settings SET mode = %s, updated_at = now() WHERE run_id = %s",
                               (None if mode == "auto" else mode, run_id))
        if clean is not None:
            await conn.execute("UPDATE files.agent_settings SET schedule = %s, updated_at = now() WHERE run_id = %s",
                               (Jsonb(clean), run_id))
        if on_home is not None:
            await conn.execute("UPDATE files.agent_settings SET on_home = %s, updated_at = now() WHERE run_id = %s",
                               (on_home, run_id))


async def report_runs(run_id, limit: int = 10) -> list[dict]:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT id, trigger, revision, status, content, error, trace, cost_usd::float8 AS cost_usd,
                      duration_ms, created_at, finished_at
               FROM files.report_runs WHERE run_id = %s ORDER BY id DESC LIMIT %s""", (run_id, limit))
        return await cursor.fetchall()


# ---------- the graph ----------

class ReportState(typing.TypedDict, total=False):
    report_id: int
    code: str
    revision: int
    token: str
    result: dict


async def report_prepare(state: ReportState):
    token, _hosts = new_egress_token(state["code"])
    return {"token": token}


async def report_execute(state: ReportState):
    try:
        result = await sandbox_run(current_run_id.get(), state["code"], None, None, state["token"])   # its main()
    finally:
        drop_egress_token(state["token"])
    return {"result": result}


async def report_record(state: ReportState):
    result = state["result"]
    trace = result.get("trace")
    cost = trace_cost(trace)
    ok = result.get("exit_code") == 0
    await log_sandbox_result(command=f"report (revision {state.get('revision', 0)})", exit_code=result.get("exit_code"),
                             stdout=result.get("stdout") or "", stderr=result.get("stderr") or "",
                             duration_ms=result.get("duration_ms"), trace=trace, cost_usd=cost)
    async with pool.connection() as conn:
        await conn.execute(
            """UPDATE files.report_runs SET status = %s, content = %s, error = %s, trace = %s, cost_usd = %s,
                      duration_ms = %s, finished_at = now() WHERE id = %s""",
            ("done" if ok else "failed", (result.get("stdout") or "").strip(),
             None if ok else ((result.get("stderr") or "").strip()[-3000:] or "The agent crashed."),
             Jsonb(trace) if trace is not None else None, cost, result.get("duration_ms"), state["report_id"]))
    return {}


def build_report_graph():
    graph = StateGraph(ReportState)
    for name, fn in [("report_prepare", report_prepare), ("report_execute", report_execute),
                     ("report_record", report_record)]:
        graph.add_node(name, step(name, fn))
    graph.add_edge(START, "report_prepare")
    graph.add_edge("report_prepare", "report_execute")
    graph.add_edge("report_execute", "report_record")
    graph.add_edge("report_record", END)
    return graph


_report_app = None


async def _run(run_id, state: dict) -> None:
    global _report_app
    current_run_id.set(run_id)
    if _report_app is None:
        _report_app = build_report_graph().compile(checkpointer=get_checkpointer())
    try:
        await _report_app.ainvoke(state, {"configurable": {"thread_id": f"report:{run_id}:{state['report_id']}"}})
    except Exception as exc:
        await log_error("report", exc)
        async with pool.connection() as conn:
            await conn.execute("UPDATE files.report_runs SET status = 'failed', error = %s, finished_at = now() WHERE id = %s",
                               (f"Couldn't run it: {exc!r}", state["report_id"]))
    finally:
        _busy.discard(str(run_id))


async def start_report(run_id, code: str, revision: int, trigger: str) -> int | None:
    """Run the agent's main() for a fresh report, in the background. None if one is running."""
    if str(run_id) in _busy:
        return None
    _busy.add(str(run_id))
    try:
        async with pool.connection() as conn:
            cursor = conn.cursor(row_factory=dict_row)
            await cursor.execute("INSERT INTO files.report_runs (run_id, trigger, revision) VALUES (%s, %s, %s) RETURNING id",
                                 (run_id, trigger, revision))
            report_id = (await cursor.fetchone())["id"]
    except Exception:
        _busy.discard(str(run_id))
        raise
    task = asyncio.create_task(_run(run_id, {"report_id": report_id, "code": code, "revision": revision}))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return report_id


# ---------- Home cards ----------

async def home_cards() -> list[dict]:
    """Agents shown on Home, each with its latest report."""
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT s.run_id, r.description, s.schedule,
                      (SELECT row_to_json(x) FROM (SELECT id, status, content, error, created_at, finished_at
                              FROM files.report_runs WHERE run_id = s.run_id ORDER BY id DESC LIMIT 1) x) AS latest
               FROM files.agent_settings s JOIN logs.runs r USING (run_id)
               WHERE s.on_home ORDER BY s.updated_at""")
        rows = await cursor.fetchall()
    cards = []
    for row in rows:
        state = await build_state(row["run_id"])
        cards.append({"run_id": row["run_id"], "name": state.get("name"), "description": row["description"],
                      "schedule": row["schedule"], "latest": row["latest"], "busy": report_busy(row["run_id"])})
    return cards


# ---------- scheduler ----------

async def _month_spend() -> float:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT (SELECT coalesce(sum(cost_usd), 0) FROM logs.model_calls WHERE created_at >= date_trunc('month', now()))
                    + (SELECT coalesce(sum(cost_usd), 0) FROM logs.sandbox_results WHERE created_at >= date_trunc('month', now()))
                      AS spend""")
        return float((await cursor.fetchone())["spend"] or 0)


async def _tick() -> None:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT run_id, schedule FROM files.agent_settings WHERE schedule->>'kind' <> 'off'")
        rows = await cursor.fetchall()
    if not rows:
        return
    if await _month_spend() >= settings.monthly_budget_usd:
        print("[scheduler] monthly budget reached; scheduled reports paused", flush=True)
        return
    now = datetime.datetime.now(datetime.timezone.utc)
    for row in rows:
        run_id = row["run_id"]
        if report_busy(run_id):
            continue
        async with pool.connection() as conn:
            last = await _last_scheduled(conn, run_id)
        due = _next_run(row["schedule"], last, now)
        if due is None or due > now:
            continue
        state = await build_state(run_id)
        if not state.get("code"):
            continue
        current_run_id.set(run_id)
        print(f"[scheduler] running report for {run_id}", flush=True)
        await start_report(run_id, state["code"], state.get("revision", 0), "schedule")


async def _loop() -> None:
    while True:
        try:
            await _tick()
        except Exception as exc:
            await log_error("scheduler", exc)
        await asyncio.sleep(TICK_S)


def start_scheduler() -> None:
    global _scheduler
    if _scheduler is None:
        _scheduler = asyncio.create_task(_loop())


async def stop_scheduler() -> None:
    if _scheduler:
        _scheduler.cancel()
