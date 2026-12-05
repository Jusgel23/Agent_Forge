"""Retrieval: find the doc chunks closest in meaning to a query."""

from psycopg.rows import *

from app.config import *
from app.db import *
from app.embeddings import *

__all__ = ["find_chunks", "format_hits"]


async def find_chunks(query: str, k: int | None = None) -> list[dict]:
    vector = to_pgvector(await embed_query(query))
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)   # per cursor: pooled connections are shared
        await cursor.execute(
            """SELECT source, url, title, content,
                      (1 - (embedding <=> %(v)s::vector))::float8 AS score
               FROM docs.chunks
               WHERE embed_model = %(m)s     -- only compare vectors made by the same model
               ORDER BY embedding <=> %(v)s::vector
               LIMIT %(k)s""",
            {"v": vector, "k": k or settings.docs_top_k, "m": settings.embed_model_id},
        )
        return await cursor.fetchall()


def format_hits(hits: list[dict]) -> str:
    """Render hits as text for a model to read."""
    if not hits:
        return "No documentation found. The docs may not be ingested yet."
    return "\n\n---\n\n".join(f"[{h['title']}]({h['url']})\n\n{h['content']}" for h in hits)
