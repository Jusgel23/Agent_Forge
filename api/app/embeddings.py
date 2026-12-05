"""Turns text into vectors with the local embedding model (Ollama /api/embed)."""

import httpx

from app.config import *

__all__ = ["embed_documents", "embed_query", "to_pgvector"]


async def _embed(texts: list[str]) -> list[list[float]]:
    async with httpx.AsyncClient(timeout=600) as client:
        response = await client.post(
            f"{settings.ollama_url}/api/embed",
            json={"model": settings.embed_model, "input": texts},
        )
        response.raise_for_status()
        return response.json()["embeddings"]


async def embed_documents(texts: list[str]) -> list[list[float]]:
    return await _embed([settings.embed_doc_prefix + t for t in texts])


async def embed_query(text: str) -> list[float]:
    return (await _embed([settings.embed_query_prefix + text]))[0]


def to_pgvector(vector: list[float]) -> str:
    """pgvector accepts a vector as the text '[1.0,2.0,...]'; cast it with ::vector in SQL."""
    return "[" + ",".join(f"{x:.7g}" for x in vector) + "]"
