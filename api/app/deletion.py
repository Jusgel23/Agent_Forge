"""Deleting agents safely.

Delete = hide at once (soft delete): the agent disappears from every list, its schedules stop,
its share link / API key / webhook stop working, and it can be restored for 30 days.
Purge = remove its content for good (chats, reports, routines, tests, versions, files, saved
workflow state, its knowledge-graph entry). Purging happens 30 days after deleting, or at once
with "Delete forever". Cost records (logs.model_calls, logs.sandbox_results) are always kept,
so the month's spend never goes down when something is deleted.
"""

import datetime

from psycopg.rows import *

from app.db import *
from app.files import purge_unused_files, run_files

__all__ = ["KEEP_DAYS", "soft_delete", "undelete", "purge", "purge_expired", "deleted_runs"]

KEEP_DAYS = 30


async def soft_delete(run_id) -> dict:
    async with pool.connection() as conn:
        await conn.execute("UPDATE logs.runs SET deleted_at = now() WHERE run_id = %s AND deleted_at IS NULL", (run_id,))
        await conn.execute("UPDATE files.publish SET share_enabled = false, webhook_enabled = false, "
                           "api_key_hash = NULL, api_key_last4 = NULL WHERE run_id = %s", (run_id,))
    until = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=KEEP_DAYS)
    return {"deleted": str(run_id), "restore_until": until}


async def undelete(run_id) -> bool:
    async with pool.connection() as conn:
        cursor = await conn.execute(
            "UPDATE logs.runs SET deleted_at = NULL WHERE run_id = %s AND deleted_at IS NOT NULL AND NOT purged", (run_id,))
        return cursor.rowcount > 0


async def purge(run_id) -> dict:
    """Remove the agent's content for good. Its cost records stay (so spend totals stay true)."""
    rid = str(run_id)
    file_ids = [f["file_id"] for f in await run_files(run_id)]
    async with pool.connection() as conn:
        for table in ("checkpoint_writes", "checkpoint_blobs", "checkpoints"):
            await conn.execute(f"DELETE FROM langgraph.{table} WHERE thread_id = %s OR thread_id LIKE %s",
                               (rid, f"%:{rid}:%"))
        await conn.execute("DELETE FROM kg.nodes WHERE kind = 'agent' AND key = %s", (rid,))
        await conn.execute("""DELETE FROM kg.nodes n WHERE n.kind IN ('endpoint', 'capability')
                              AND NOT EXISTS (SELECT 1 FROM kg.edges e WHERE e.src = n.id OR e.dst = n.id)""")
        for table in ("chat_messages", "report_runs", "routine_runs", "routines", "agent_settings", "versions",
                      "eval_runs", "evals", "ratings", "outputs", "publish", "alerts", "deliveries", "run_files"):
            await conn.execute(f"DELETE FROM files.{table} WHERE run_id = %s", (run_id,))
        for table in ("graph_steps", "tool_calls", "feedback", "errors"):
            await conn.execute(f"DELETE FROM logs.{table} WHERE run_id = %s", (run_id,))
        # keep the cost rows, drop their content
        await conn.execute("UPDATE logs.sandbox_results SET stdout = '', stderr = '', trace = NULL, inputs = NULL, "
                           "outputs = NULL WHERE run_id = %s", (run_id,))
        await conn.execute("UPDATE logs.model_calls SET prompt = NULL, response = NULL, response_text = NULL, "
                           "thinking = NULL WHERE run_id = %s", (run_id,))
        await conn.execute("UPDATE logs.runs SET purged = true, deleted_at = coalesce(deleted_at, now()), code = NULL, "
                           "output = NULL WHERE run_id = %s", (run_id,))
    files_deleted = await purge_unused_files(file_ids)
    return {"purged": rid, "files_deleted": files_deleted}


async def purge_expired() -> int:
    """Purge agents deleted more than KEEP_DAYS ago (called by the scheduler)."""
    async with pool.connection() as conn:
        cursor = await conn.execute(
            "SELECT run_id FROM logs.runs WHERE deleted_at < now() - %s * interval '1 day' AND NOT purged", (KEEP_DAYS,))
        ids = [r[0] for r in await cursor.fetchall()]
    for run_id in ids:
        await purge(run_id)
    return len(ids)


async def deleted_runs() -> list[dict]:
    """Recently deleted agents that can still be restored."""
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT run_id, name, description, status, deleted_at,
                      deleted_at + %s * interval '1 day' AS purge_at
               FROM logs.runs WHERE deleted_at IS NOT NULL AND NOT purged ORDER BY deleted_at DESC""", (KEEP_DAYS,))
        return await cursor.fetchall()
