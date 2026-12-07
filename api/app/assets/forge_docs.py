# Copy of sandbox/forge_docs.py, included in exported agents that use it. Keep the two in sync.
"""forge_docs: semantic search over big documents, for agents built by Agent Forge.

    from forge_docs import search_documents, read_pages, list_documents

    search_documents("vacation policy for part-time staff", k=5)
        -> [{"file": "handbook.pdf", "page": 12, "text": "...", "score": 0.81}, ...]
    read_pages("handbook.pdf", 12, 13)   -> the text of pages 12-13
    list_documents()                     -> [{"file": "handbook.pdf", "pages": 140, "chunks": 512}]

Documents are the PDFs in AGENT_FILES_DIR (default ./data). Agent Forge ships a ready-made
index next to each PDF (<name>.forge-index.json: page-aware chunks and their embeddings), so
only the question is embedded at run time. Without an index (e.g. after exporting the agent),
the PDF is indexed on first use. Embeddings: nomic-embed-text v1.5 (quantized) via fastembed,
running locally; no API calls.
"""

import json
import math
import os
from functools import lru_cache
from pathlib import Path

__all__ = ["search_documents", "read_pages", "list_documents"]

MODEL = "nomic-ai/nomic-embed-text-v1.5-Q"
DOC_PREFIX, QUERY_PREFIX = "search_document: ", "search_query: "
CHUNK_CHARS, OVERLAP = 900, 150


def _folder() -> Path:
    return Path(os.getenv("AGENT_FILES_DIR", "data"))


@lru_cache(maxsize=1)
def _model():
    from fastembed import TextEmbedding
    return TextEmbedding(MODEL, cache_dir=os.getenv("FASTEMBED_CACHE", "/models"))


def _embed(texts: list[str]) -> list[list[float]]:
    return [list(map(float, v)) for v in _model().embed(texts, batch_size=8)]


def chunk_pages(pages: list[str]) -> list[dict]:
    """Split page texts into overlapping chunks that remember their page number."""
    chunks = []
    for number, text in enumerate(pages, start=1):
        text = " ".join((text or "").split())
        start = 0
        while start < len(text):
            piece = text[start:start + CHUNK_CHARS]
            if piece.strip():
                chunks.append({"page": number, "text": piece})
            start += CHUNK_CHARS - OVERLAP
    return chunks


def _pdf_pages(path: Path) -> list[str]:
    from pypdf import PdfReader
    return [(page.extract_text() or "") for page in PdfReader(str(path)).pages]


@lru_cache(maxsize=32)
def _index(name: str) -> dict:
    """{"pages": [...texts], "chunks": [{page, text, vector}]} for one PDF."""
    path = _folder() / name
    ready = path.with_name(path.name + ".forge-index.json")
    if ready.exists():
        with open(ready, encoding="utf-8") as fh:
            return json.load(fh)
    pages = _pdf_pages(path)
    chunks = chunk_pages(pages)
    for chunk, vector in zip(chunks, _embed([DOC_PREFIX + c["text"] for c in chunks])):
        chunk["vector"] = vector
    return {"pages": pages, "chunks": chunks}


def _pdfs() -> list[str]:
    return sorted(p.name for p in _folder().glob("*.pdf"))


def list_documents() -> list[dict]:
    return [{"file": n, "pages": len(_index(n)["pages"]), "chunks": len(_index(n)["chunks"])} for n in _pdfs()]


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def search_documents(query: str, k: int = 5, file: str | None = None) -> list[dict]:
    """The k passages most relevant to the query, across all PDFs (or one), best first."""
    names = [file] if file else _pdfs()
    if not names:
        return []
    q = _embed([QUERY_PREFIX + query])[0]
    hits = []
    for name in names:
        for chunk in _index(name)["chunks"]:
            hits.append({"file": name, "page": chunk["page"], "text": chunk["text"], "score": round(_cosine(q, chunk["vector"]), 4)})
    hits.sort(key=lambda h: h["score"], reverse=True)
    return hits[:max(1, min(k, 20))]


def read_pages(file: str, start: int, end: int | None = None) -> str:
    """The text of pages start..end (1-based, inclusive; at most 10 pages)."""
    pages = _index(file)["pages"]
    end = min(end or start, start + 9, len(pages))
    return "\n\n".join(f"[page {n}]\n{pages[n - 1]}" for n in range(max(1, start), end + 1))
