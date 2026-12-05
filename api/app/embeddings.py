"""Turns text into vectors for docs search.

Two backends (settings.embed_backend):
  fastembed: the model runs in this process (ONNX on CPU). Its files are baked into the
             image at build time, so nothing is downloaded at runtime.
  ollama:    calls the ollama container's /api/embed (the older setup).
"""

import asyncio

import httpx

from app.config import *

__all__ = ["embed_documents", "embed_query", "to_pgvector"]

_fastembed_model = None
_fastembed_lock = asyncio.Lock()   # one embedding call at a time: parallel calls multiply memory
FASTEMBED_BATCH = 4                # small batches: each batch is padded to its longest chunk


def _fastembed():
    global _fastembed_model
    if _fastembed_model is None:   # loading takes a few seconds; do it once per process
        from fastembed import TextEmbedding
        _fastembed_model = TextEmbedding(settings.embed_model, cache_dir=settings.fastembed_cache)
    return _fastembed_model


async def _embed(texts: list[str]) -> list[list[float]]:
    if settings.embed_backend == "fastembed":
        # CPU-bound: run it in a thread so the api keeps serving other requests meanwhile
        async with _fastembed_lock:
            return await asyncio.to_thread(
                lambda: [v.tolist() for v in _fastembed().embed(texts, batch_size=FASTEMBED_BATCH)])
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
