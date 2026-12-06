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


async def overview() -> dict:
    health = await service_health()
    now = datetime.datetime.now(datetime.timezone.utc)
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)

    async with pool.connection() as conn:
        cur = conn.cursor(row_factory=dict_row)

        status_counts = {r["status"]: r["n"] for r in await _rows(cur,
            "SELECT status, count(*)::int AS n FROM logs.runs GROUP BY status")}

        # every build with its latest step, newest first (the board and the queue)
        builds = await _rows(cur, """
            SELECT r.run_id, r.status, r.description, r.started_at, r.finished_at,
                   s.node AS step, s.started_at AS step_started_at,
                   coalesce(mc.cost, 0)::float8 + coalesce(sr.cost, 0)::float8 AS cost_usd,
                   coalesce(sr.runs, 0)::int AS runs, sr.last_exit
            FROM logs.runs r
            LEFT JOIN LATERAL (SELECT node, started_at FROM logs.graph_steps g
                               WHERE g.run_id = r.run_id ORDER BY id DESC LIMIT 1) s ON true
            LEFT JOIN LATERAL (SELECT sum(cost_usd) AS cost FROM logs.model_calls m WHERE m.run_id = r.run_id) mc ON true
            LEFT JOIN LATERAL (SELECT sum(cost_usd) AS cost,
                                      count(*) FILTER (WHERE command LIKE 'run main()%%' OR command LIKE 'ask (%%') AS runs,
                                      (array_agg(exit_code ORDER BY id DESC)
                                         FILTER (WHERE command LIKE 'run main()%%' OR command LIKE 'ask (%%'))[1] AS last_exit
                               FROM logs.sandbox_results x WHERE x.run_id = r.run_id) sr ON true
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
                 + (SELECT coalesce(sum(cost_usd),0) FROM logs.sandbox_results)::float8 AS total""",
            {"m": month_start}))[0]

        run_stats = (await _rows(cur, """
            SELECT count(*)::int AS total, count(*) FILTER (WHERE exit_code = 0)::int AS ok,
                   count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS last_7d
            FROM logs.sandbox_results WHERE command LIKE 'run main()%%' OR command LIKE 'ask (%%'"""))[0]

        # cost by agent role (where the build money goes)
        by_role = await _rows(cur, """
            SELECT agent, count(*)::int AS calls, coalesce(sum(cost_usd),0)::float8 AS cost_usd,
                   coalesce(sum(output_tokens),0)::bigint AS output_tokens
            FROM logs.model_calls WHERE run_id IS NOT NULL GROUP BY agent ORDER BY cost_usd DESC""")

        activity = await _rows(cur, """
            SELECT t.at, t.kind, t.summary, t.run_id, left(r.description, 90) AS build
            FROM logs.timeline t JOIN logs.runs r USING (run_id)
            WHERE t.kind <> 'model' ORDER BY t.at DESC LIMIT 40""")

        registry = await _rows(cur, "SELECT host, description FROM egress.sites WHERE NOT removed ORDER BY added_at DESC")
        kg = {r["kind"]: r["n"] for r in await _rows(cur, "SELECT kind, count(*)::int AS n FROM kg.nodes GROUP BY kind")}
        docs = {r["source"]: r["n"] for r in await _rows(cur,
            "SELECT source, count(*)::int AS n FROM docs.chunks WHERE embed_model = %(m)s GROUP BY source",
            {"m": settings.embed_model_id})}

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
            "total": sum(status_counts.values()),
        },
        "builds": builds,
        "spend": {**spend, "budget_month": settings.monthly_budget_usd},
        "runs": {**run_stats, "success_rate": round(run_stats["ok"] / run_stats["total"], 3) if run_stats["total"] else None},
        "daily": daily,
        "cost_by_role": by_role,
        "top_agents": top_agents,
        "activity": activity,
        "integrations": {
            "models": {"builder": settings.chat_model, "agents": settings.agent_model},
            "mcp_url": "http://localhost:8100/mcp",
            "registry_sites": registry,
            "knowledge": kg,
            "docs_chunks": docs,
            "embeddings": settings.embed_model_id,
        },
    }
