"""Egress registry: sites validated by approved agents.

A site is added when you approve a build whose current code ran successfully (Run or Ask,
exit 0) and uses the site (it's written as a URL in that code). After that, every running
agent may reach it, and the planner and coder are told about it.

The list is cached in memory (refreshed at startup and whenever it changes), so prompt
building and the egress lookup don't hit the database each time.
"""

from psycopg.rows import *

from app.allowlist import *
from app.db import *
from app.logs import *

__all__ = ["refresh_registry", "registered_sites", "registered_hosts", "promote_sites",
           "remove_site", "list_sites", "sites_from_run", "revision_ran_ok"]

_cache: list[dict] = []   # active registry rows: host, description, source_run_id, added_at


async def refresh_registry() -> None:
    global _cache
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("""SELECT host, description, source_run_id, added_at FROM egress.sites
                                WHERE NOT removed ORDER BY added_at""")
        _cache = await cursor.fetchall()
    set_registered_sites([(r["host"], r["description"]) for r in _cache])   # for prompt notes


def registered_sites() -> list[dict]:
    return list(_cache)


def registered_hosts() -> list[str]:
    return [r["host"] for r in _cache]


async def revision_ran_ok(run_id, revision: int) -> bool:
    """Did this revision of the build run successfully at least once (Run or Ask, exit 0)?"""
    async with pool.connection() as conn:
        cursor = await conn.execute(
            """SELECT 1 FROM logs.sandbox_results
               WHERE run_id = %s AND exit_code = 0 AND command LIKE %s LIMIT 1""",
            (run_id, f"%(revision {revision})%"))
        return await cursor.fetchone() is not None


async def promote_sites(run_id, code: str, revision: int, description: str) -> dict:
    """Called when a build is approved. Registers the hosts in its code if this revision ran
    successfully. Returns what happened, for the logs and the UI."""
    hosts = [h for h in hosts_in_code(code) if not is_default_site(h)]   # defaults need no registering
    if not hosts:
        return {"added": [], "reason": "the code uses no sites beyond the defaults"}
    if not await revision_ran_ok(run_id, revision):
        return {"added": [], "reason": f"revision {revision} was never run successfully, so its sites "
                                       "weren't validated. Run it, then approve again."}
    added = []
    async with pool.connection() as conn:
        for host in hosts:
            cursor = await conn.execute(
                """INSERT INTO egress.sites (host, source_run_id, description) VALUES (%s, %s, %s)
                   ON CONFLICT (host) DO NOTHING RETURNING host""",
                (host, run_id, description[:200]))
            if await cursor.fetchone():
                added.append(host)
    await refresh_registry()
    return {"added": added, "reason": None if added else "its sites were already in the registry (or removed by you)"}


async def remove_site(host: str) -> bool:
    async with pool.connection() as conn:
        cursor = await conn.execute(
            "UPDATE egress.sites SET removed = true, removed_at = now() WHERE host = %s AND NOT removed", (host,))
        changed = cursor.rowcount > 0
    await refresh_registry()
    return changed


async def list_sites() -> list[dict]:
    """Everything in the registry, including removed sites, for the Sites page."""
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("""SELECT host, added_at, source_run_id, description, removed, removed_at
                                FROM egress.sites ORDER BY removed, added_at DESC""")
        return await cursor.fetchall()


async def sites_from_run(run_id) -> list[str]:
    """Sites this build added to the registry (still active)."""
    return [r["host"] for r in _cache if str(r["source_run_id"]) == str(run_id)]
