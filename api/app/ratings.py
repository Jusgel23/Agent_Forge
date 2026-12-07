"""👍 / 👎 on answers, and turning them into improvements.

Any answer (chat, report card, Try it, routine step) can be rated, with an optional note
("it gave Central time, not Mountain time"). "Improve from feedback" sends the 👎 notes that
haven't been used yet to the build as one piece of feedback, which builds a new version
(and runs its tests). A rated answer can also become a test in one click.
"""

from psycopg.rows import *

from app.db import *
from app.logs import *
from app.workflow import *

__all__ = ["rate_answer", "list_ratings", "rating_stats", "improve_from_feedback"]


async def rate_answer(run_id, source: str, source_id: str, rating: int, note: str | None = None,
                      question: str | None = None, answer: str | None = None, revision: int | None = None) -> dict:
    if source not in ("chat", "report", "tryit", "routine", "test"):
        raise ValueError("unknown answer type")
    if rating not in (1, -1, 0):
        raise ValueError("rating must be 1 (👍), -1 (👎) or 0 (clear)")
    async with pool.connection() as conn:
        if rating == 0:
            await conn.execute("DELETE FROM files.ratings WHERE source = %s AND source_id = %s AND run_id = %s",
                               (source, str(source_id), run_id))
            return {"source": source, "source_id": str(source_id), "rating": 0}
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """INSERT INTO files.ratings (run_id, source, source_id, rating, note, question, answer, revision)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (source, source_id) DO UPDATE SET rating = EXCLUDED.rating,
                   note = coalesce(EXCLUDED.note, files.ratings.note), used = false, created_at = now()
               RETURNING id, source, source_id, rating, note""",
            (run_id, source, str(source_id), rating, (note or "").strip() or None, question,
             (answer or "")[:8000] or None, revision))
        return await cursor.fetchone()


async def list_ratings(run_id, limit: int = 50) -> list[dict]:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT id, source, source_id, rating, note, question, left(answer, 600) AS answer, revision, used, created_at
               FROM files.ratings WHERE run_id = %s ORDER BY id DESC LIMIT %s""", (run_id, limit))
        return await cursor.fetchall()


async def rating_stats(run_id=None) -> dict:
    """👍/👎 counts (for one agent, or all), and how many 👎 haven't been acted on yet."""
    where, params = ("WHERE run_id = %s", (run_id,)) if run_id else ("", ())
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            f"""SELECT count(*) FILTER (WHERE rating = 1)::int AS up, count(*) FILTER (WHERE rating = -1)::int AS down,
                       count(*) FILTER (WHERE rating = -1 AND NOT used)::int AS down_unused
                FROM files.ratings {where}""", params)
        row = await cursor.fetchone()
    total = row["up"] + row["down"]
    return {**row, "satisfaction": round(row["up"] / total, 3) if total else None}


async def improve_from_feedback(run_id) -> dict:
    """Send the unused 👎 (with their notes) as one piece of feedback, starting a new version."""
    run = await get_run(run_id)
    if run is None:
        raise ValueError("agent not found")
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT id, question, note, left(answer, 700) AS answer FROM files.ratings
               WHERE run_id = %s AND rating = -1 AND NOT used ORDER BY id""", (run_id,))
        downs = await cursor.fetchall()
    if not downs:
        raise ValueError("there are no 👎 answers to learn from")
    lines = ["Users marked these answers as not good. Fix what they point out, keep everything else working:"]
    for d in downs[:10]:
        lines.append(f"- Question: {d['question'] or '(its regular update)'}\n"
                     f"  What was wrong: {d['note'] or '(no note; judge from the answer)'}\n"
                     f"  Its answer began: {(d['answer'] or '').strip()[:400]}")
    feedback = "\n".join(lines)
    if run["status"] == "approved":
        await reopen_build(run_id, feedback)
    elif run["status"] == "awaiting_feedback":
        await resume_build(run_id, False, feedback)
    else:
        raise ValueError(f"it can't take feedback right now (it's {run['status'].replace('_', ' ')})")
    async with pool.connection() as conn:
        await conn.execute("UPDATE files.ratings SET used = true WHERE id = ANY(%s)", ([d["id"] for d in downs],))
    return {"sent": len(downs), "feedback": feedback}
