"""Numbers for the dashboard's Overview page, in one call.

Everything comes from what Agent Forge already logs: logs.runs (builds), logs.graph_steps,
logs.model_calls (tokens, cost), logs.sandbox_results (checks and Try it runs), the egress
registry, the knowledge graph and the docs index. Plus a quick reachability check of each
service.
"""

import asyncio
import datetime

import httpx
from psycopg.rows import *

from app.config import *
from app.db import *

__all__ = ["overview", "service_health"]

STEP_LABELS = {
    "lookup": "Checking what we know", "clarify": "Checking the request", "ask_user": "Your answers",
    "routine_prepare": "Routine: starting", "routine_step": "Routine: running a step", "routine_record": "Routine: saving",
    "chat_prepare": "Chat: starting", "chat_execute": "Chat: answering", "chat_record": "Chat: saving",
    "report_prepare": "Report: starting", "report_execute": "Report: updating", "report_record": "Report: saving",
    "eval_prepare": "Tests: starting", "eval_case": "Tests: running one", "eval_record": "Tests: saving",
    "reasoner": "Planning", "retrieve": "Reading the docs",
    "coder": "Writing code", "check": "Sandbox check", "human_review": "Your review",
    "route": "Routing feedback", "prompt_specialist": "Prompt specialist",
    "tools_specialist": "Tools specialist", "agent_specialist": "Agent specialist", "merge": "Merging changes",
    "register_sites": "Saving its sites", "learn": "Learning from it",
    "tryit_prepare": "Test run: preparing", "tryit_execute": "Test run: running", "tryit_record": "Test run: saving result",
}


async def _tcp_up(host: str, port: int) -> bool:
    try:
        _, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=2)
        writer.close()
        return True
    except Exception:
        return False


async def service_health() -> list[dict]:
    async def sandbox() -> bool:
        try:
            async with httpx.AsyncClient(timeout=3, proxy=settings.sandbox_proxy) as client:
                return (await client.get(f"{settings.sandbox_url}/health")).status_code == 200
        except Exception:
            return False

    checks = {
        "API": asyncio.sleep(0, result=True),
        "Database": _tcp_up("db", 5432),
        "Sandbox": sandbox(),
        "Egress proxy": _tcp_up("egress", 8888),
        "Sandbox gateway": _tcp_up("sandbox-gateway", 8888),
        "MCP server": _tcp_up("mcp", 8100),
    }
    results = await asyncio.gather(*checks.values())
    return [{"name": name, "up": bool(up)} for name, up in zip(checks, results)]


async def _rows(cursor, sql: str, params=None) -> list[dict]:
    await cursor.execute(sql, params or {})
    return await cursor.fetchall()


# Which sandbox results count as an agent run (not a build check): Try it, chat, report, routine.
RUNS = ("command LIKE 'run main()%%' OR command LIKE 'ask (%%' OR command LIKE 'chat (%%' "
        "OR command LIKE 'report (%%' OR command LIKE 'routine step %%' OR command LIKE 'api (%%' "
        "OR command LIKE 'share (%%' OR command LIKE 'webhook (%%'")


def _change(now, before):
    """Relative change for the "+3.7%" chips; None when there's nothing to compare with."""
    if now is None or not before:
        return None
    return round((now - before) / before, 3)


async def overview() -> dict:
    health = await service_health()
    now = datetime.datetime.now(datetime.timezone.utc)
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)

    async with pool.connection() as conn:
        cur = conn.cursor(row_factory=dict_row)

        status_counts = {r["status"]: r["n"] for r in await _rows(cur,
            "SELECT status, count(*)::int AS n FROM logs.runs WHERE deleted_at IS NULL GROUP BY status")}

        # every build with its latest step, newest first (the board and the queue)
        builds = await _rows(cur, """
            SELECT r.run_id, r.status, r.name, r.description, r.started_at, r.finished_at,
                   s.node AS step, s.started_at AS step_started_at,
                   coalesce(mc.cost, 0)::float8 + coalesce(sr.cost, 0)::float8 AS cost_usd,
                   coalesce(sr.runs, 0)::int AS runs, sr.last_exit
            FROM logs.runs r
            LEFT JOIN LATERAL (SELECT node, started_at FROM logs.graph_steps g
                               WHERE g.run_id = r.run_id ORDER BY id DESC LIMIT 1) s ON true
            LEFT JOIN LATERAL (SELECT sum(cost_usd) AS cost FROM logs.model_calls m WHERE m.run_id = r.run_id) mc ON true
            LEFT JOIN LATERAL (SELECT sum(cost_usd) AS cost,
                                      count(*) FILTER (WHERE (command LIKE 'run main()%%' OR command LIKE 'ask (%%' OR command LIKE 'chat (%%' OR command LIKE 'report (%%' OR command LIKE 'routine step %%')) AS runs,
                                      (array_agg(exit_code ORDER BY id DESC)
                                         FILTER (WHERE (command LIKE 'run main()%%' OR command LIKE 'ask (%%' OR command LIKE 'chat (%%' OR command LIKE 'report (%%' OR command LIKE 'routine step %%')))[1] AS last_exit
                               FROM logs.sandbox_results x WHERE x.run_id = r.run_id) sr ON true
            WHERE r.deleted_at IS NULL
            ORDER BY r.started_at DESC LIMIT 200""")
        for b in builds:
            b["step_label"] = STEP_LABELS.get(b["step"], b["step"])

        # spend and tokens per day, last 14 days
        daily = await _rows(cur, """
            WITH days AS (SELECT generate_series((now() - interval '13 days')::date, now()::date, '1 day')::date AS day),
                 m AS (SELECT created_at::date AS day, sum(cost_usd) AS cost,
                              sum(coalesce(input_tokens,0)) AS tin, sum(coalesce(output_tokens,0)) AS tout
                       FROM logs.model_calls WHERE created_at > now() - interval '14 days' GROUP BY 1),
                 x AS (SELECT created_at::date AS day, sum(cost_usd) AS cost
                       FROM logs.sandbox_results WHERE created_at > now() - interval '14 days' GROUP BY 1)
            SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
                   coalesce(m.cost, 0)::float8 AS build_cost, coalesce(x.cost, 0)::float8 AS run_cost,
                   coalesce(m.tin, 0)::bigint AS input_tokens, coalesce(m.tout, 0)::bigint AS output_tokens
            FROM days d LEFT JOIN m USING (day) LEFT JOIN x USING (day) ORDER BY d.day""")

        spend = (await _rows(cur, """
            SELECT (SELECT coalesce(sum(cost_usd),0) FROM logs.model_calls WHERE created_at >= %(m)s)::float8
                 + (SELECT coalesce(sum(cost_usd),0) FROM logs.sandbox_results WHERE created_at >= %(m)s)::float8 AS month,
                   (SELECT coalesce(sum(cost_usd),0) FROM logs.model_calls WHERE created_at >= now()::date)::float8
                 + (SELECT coalesce(sum(cost_usd),0) FROM logs.sandbox_results WHERE created_at >= now()::date)::float8 AS today,
                   (SELECT coalesce(sum(cost_usd),0) FROM logs.model_calls)::float8
                 + (SELECT coalesce(sum(cost_usd),0) FROM logs.sandbox_results)::float8 AS total,
                   (SELECT coalesce(sum(cost_usd),0) FROM logs.model_calls WHERE created_at >= %(m)s)::float8 AS month_build,
                   (SELECT coalesce(sum(cost_usd),0) FROM logs.sandbox_results WHERE created_at >= %(m)s)::float8 AS month_run""",
            {"m": month_start}))[0]

        run_stats = (await _rows(cur, f"""
            SELECT count(*)::int AS total, count(*) FILTER (WHERE exit_code = 0)::int AS ok,
                   count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS last_7d
            FROM logs.sandbox_results WHERE created_at >= current_date - 29 AND ({RUNS})"""))[0]

        # headline numbers: last 30 days vs the 30 before, for the "+3.7%" chips
        kpi = (await _rows(cur, f"""
            WITH r AS (SELECT created_at, exit_code FROM logs.sandbox_results WHERE {RUNS})
            SELECT (SELECT count(*) FROM logs.runs WHERE status = 'approved' AND deleted_at IS NULL)::int AS agents,
                   (SELECT count(*) FROM logs.runs WHERE status = 'approved' AND deleted_at IS NULL
                      AND finished_at < now() - interval '30 days')::int AS agents_prev,
                   (SELECT count(*) FROM r WHERE created_at >= current_date - 29)::int AS runs,
                   (SELECT count(*) FROM r WHERE created_at < current_date - 29
                      AND created_at >= current_date - 59)::int AS runs_prev,
                   (SELECT avg(coalesce(exit_code = 0, false)::int) FROM r WHERE created_at >= current_date - 29)::float8 AS ok,
                   (SELECT avg(coalesce(exit_code = 0, false)::int) FROM r WHERE created_at < current_date - 29
                      AND created_at >= current_date - 59)::float8 AS ok_prev,
                   (SELECT count(*) FROM logs.runs WHERE status = 'running' AND deleted_at IS NULL)::int
                 + (SELECT count(*) FROM files.chat_messages WHERE status = 'running')::int
                 + (SELECT count(*) FROM files.report_runs WHERE status = 'running')::int
                 + (SELECT count(*) FROM files.routine_runs WHERE status = 'running')::int AS active,
                   (SELECT count(*) FROM files.agent_settings WHERE schedule->>'kind' <> 'off')::int AS scheduled"""))[0]
        runs_daily = await _rows(cur, f"""
            WITH days AS (SELECT generate_series((now() - interval '29 days')::date, now()::date, '1 day')::date AS day)
            SELECT to_char(d.day, 'YYYY-MM-DD') AS day, count(x.*)::int AS runs,
                   count(x.*) FILTER (WHERE x.exit_code = 0)::int AS ok
            FROM days d LEFT JOIN logs.sandbox_results x ON x.created_at::date = d.day AND ({RUNS})
            GROUP BY d.day ORDER BY d.day""")
        # per agent, for the gallery cards
        agent_rows = await _rows(cur, f"""
            SELECT r.run_id, r.name, r.description, r.started_at AS created_at,
                   (SELECT count(*) FROM logs.sandbox_results x WHERE x.run_id = r.run_id AND ({RUNS}))::int AS total_runs,
                   (SELECT max(created_at) FROM logs.sandbox_results x WHERE x.run_id = r.run_id AND ({RUNS})) AS last_run_at,
                   s.mode, coalesce(s.schedule, '{{"kind": "off"}}'::jsonb) AS schedule, coalesce(s.on_home, false) AS on_home
            FROM logs.runs r LEFT JOIN files.agent_settings s USING (run_id)
            WHERE r.status = 'approved' AND r.deleted_at IS NULL ORDER BY r.started_at DESC""")

        # what building cost this month, by Agent Forge role (adds up to spend.month_build)
        by_role = await _rows(cur, """
            SELECT agent, count(*)::int AS calls, coalesce(sum(cost_usd),0)::float8 AS cost_usd,
                   coalesce(sum(output_tokens),0)::bigint AS output_tokens
            FROM logs.model_calls WHERE created_at >= %(m)s GROUP BY agent ORDER BY cost_usd DESC""", {"m": month_start})

        activity = await _rows(cur, """
            SELECT t.at, t.kind, t.summary, t.run_id, r.name, left(r.description, 90) AS description
            FROM logs.timeline t JOIN logs.runs r USING (run_id)
            WHERE t.kind <> 'model' AND r.deleted_at IS NULL ORDER BY t.at DESC LIMIT 40""")

        registry = await _rows(cur, "SELECT host, description FROM egress.sites WHERE NOT removed ORDER BY added_at DESC")
        kg = {r["kind"]: r["n"] for r in await _rows(cur, "SELECT kind, count(*)::int AS n FROM kg.nodes GROUP BY kind")}
        docs = {r["source"]: r["n"] for r in await _rows(cur,
            "SELECT source, count(*)::int AS n FROM docs.chunks WHERE embed_model = %(m)s GROUP BY source",
            {"m": settings.embed_model_id})}

    from app.naming import display_name
    for row in builds + agent_rows + activity:
        row["display_name"] = display_name(row.get("name"), row.get("description"))
    for row in activity:
        row["build"] = row["display_name"]
    approved = [b for b in builds if b["status"] == "approved"]
    top_agents = sorted(approved, key=lambda b: (b["runs"], b["cost_usd"]), reverse=True)[:6]
    return {
        "generated_at": now,
        "health": health,
        "health_ok": sum(1 for h in health if h["up"]),
        "counts": {
            "running": status_counts.get("running", 0),
            "awaiting_feedback": status_counts.get("awaiting_feedback", 0),
            "awaiting_answers": status_counts.get("awaiting_answers", 0),
            "approved": status_counts.get("approved", 0),
            "failed": status_counts.get("failed", 0) + status_counts.get("interrupted", 0),
            # everything in "Needs your attention" / Review: the badge and the list use this one number
            "needs_you": sum(status_counts.get(k, 0) for k in ("awaiting_feedback", "awaiting_answers", "failed", "interrupted")),
            "total": sum(status_counts.values()),
        },
        "builds": builds,
        "spend": {**spend, "budget_month": settings.monthly_budget_usd},
        "kpis": {
            "agents": {"value": kpi["agents"], "change": _change(kpi["agents"], kpi["agents_prev"])},
            "active": {"value": kpi["active"], "scheduled": kpi["scheduled"]},
            "runs_30d": {"value": kpi["runs"], "change": _change(kpi["runs"], kpi["runs_prev"])},
            "success_rate": {"value": round(kpi["ok"], 3) if kpi["ok"] is not None else None,
                             "change": round(kpi["ok"] - kpi["ok_prev"], 3) if kpi["ok"] is not None and kpi["ok_prev"] is not None else None},
        },
        "runs_daily": runs_daily,
        "agents": agent_rows,
        "window_days": 30,
        "runs": {**run_stats, "success_rate": round(run_stats["ok"] / run_stats["total"], 3) if run_stats["total"] else None},
        "daily": daily,
        "cost_by_role": by_role,
        "top_agents": top_agents,
        "activity": activity,
        "integrations": {
            "models": {"builder": settings.chat_model, "agents": "chosen per agent: Fast (Haiku), Balanced (Sonnet) or Best (Opus)"},
            "mcp_url": "http://localhost:8100/mcp",
            "registry_sites": registry,
            "knowledge": kg,
            "docs_chunks": docs,
            "embeddings": settings.embed_model_id,
        },
    }
