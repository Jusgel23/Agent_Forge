"""Ingest job: download the Pydantic AI and LangGraph docs, chunk them, embed them,
store them in docs.chunks. Run with:  docker compose run --rm ingest

Each source publishes an llms.txt: a markdown index linking to every doc page as
markdown. We read the index, keep the pages we want, and fetch each page.

Safe to re-run. Each chunk is identified by a hash of its text, so unchanged chunks
are skipped (no re-embedding), new ones are added, and ones that disappeared from a
page are deleted.
"""

import asyncio
import hashlib
import re
import sys
import time
import typing

import httpx
from langgraph.graph import *

from app.config import *
from app.db import *
from app.embeddings import *
from app.logs import *

__all__ = ["SOURCES", "chunk_markdown", "main"]

# name -> where its index is, and which page URLs from that index to keep
SOURCES = {
    "pydantic-ai": {
        "index": "https://pydantic.dev/docs/ai/llms.txt",
        # models/: only the overview and Anthropic (Claude) pages. We never use the other providers.
        "include": r"^https://pydantic\.dev/docs/ai/(overview|core-concepts|tools-toolsets|models/(overview|anthropic)"
                   r"|capabilities|examples|guides|graph|mcp|integrations|production)/.*\.md$",
    },
    "langgraph": {
        "index": "https://langchain-ai.github.io/langgraph/llms.txt",
        "include": r"^https://docs\.langchain\.com/oss/python/langgraph/(?!changelog).*\.md$",
    },
}

MAX_CHARS = 2000     # target chunk size (~500 tokens)
MIN_CHARS = 300      # smaller sections get merged with their neighbor
EMBED_BATCH = 16
FETCH_CONCURRENCY = 4
HEADERS = {"User-Agent": "agent-forge-ingest/0.1"}

# Boilerplate lines some doc pages start with
_NOISE = re.compile(r"^>\s*(## Documentation Index|Fetch the complete documentation index|Use this file to discover)")
_SKIP_SECTIONS = {"Querying This Documentation"}


# ---------- chunking ----------

def _split_sections(text: str) -> list[tuple[list[str], str]]:
    """Split markdown at headings (ignoring '#' inside code blocks).
    Returns (heading path, section text) pairs."""
    sections, path, buf, in_code = [], [], [], False

    def flush():
        body = "\n".join(buf).strip()
        titles = [title for _, title in path]
        # Skip heading-only sections and the "how to query these docs" note on pydantic.dev pages
        if "\n" in body and not (titles and titles[0] in _SKIP_SECTIONS):
            sections.append((titles, body))
        buf.clear()

    for line in text.splitlines():
        if _NOISE.match(line):
            continue
        if line.lstrip().startswith("```"):
            in_code = not in_code
        heading = None if in_code else re.match(r"^(#{1,4})\s+(.+)", line)
        if heading:
            flush()
            level = len(heading.group(1))
            path = [(lvl, t) for lvl, t in path if lvl < level] + [(level, heading.group(2).strip())]
        buf.append(line)
    flush()
    return sections


def _blocks(text: str) -> list[str]:
    """Paragraphs, with each code block kept whole."""
    blocks, buf, in_code = [], [], False
    for line in text.splitlines():
        if line.lstrip().startswith("```"):
            in_code = not in_code
        if not line.strip() and not in_code:
            if buf:
                blocks.append("\n".join(buf))
                buf = []
        else:
            buf.append(line)
    if buf:
        blocks.append("\n".join(buf))
    return blocks


def _pack(blocks: list[str]) -> list[str]:
    """Greedily join blocks into pieces of at most MAX_CHARS. A single block that is
    too long on its own is cut at line boundaries."""
    pieces, current = [], ""
    for block in blocks:
        if len(block) > MAX_CHARS:
            # Cut at line boundaries. If it's a code block, close the fence at each cut
            # and reopen it in the next piece, so every piece is valid markdown.
            lines = block.splitlines()
            fence = lines[0] if lines[0].lstrip().startswith("```") else None
            block = ""
            for line in lines:
                if block and len(block) + len(line) + 5 > MAX_CHARS:
                    pieces.append(block + ("\n```" if fence else ""))
                    block = fence or ""
                block = f"{block}\n{line}" if block else line
        if current and len(current) + len(block) + 2 > MAX_CHARS:
            pieces.append(current)
            current = ""
        current = f"{current}\n\n{block}" if current else block
    if current:
        pieces.append(current)
    return pieces


def chunk_markdown(text: str) -> list[tuple[str, str]]:
    """Markdown page -> list of (heading path, chunk text)."""
    merged: list[tuple[list[str], str]] = []
    for path, body in _split_sections(text):
        # Merge a short section into the previous one if the result still fits
        if merged and len(merged[-1][1]) < MIN_CHARS and len(merged[-1][1]) + len(body) <= MAX_CHARS:
            merged[-1] = (merged[-1][0], merged[-1][1] + "\n\n" + body)
        else:
            merged.append((path, body))

    chunks = []
    for path, body in merged:
        heading = " > ".join(path)
        for piece in (_pack(_blocks(body)) if len(body) > MAX_CHARS else [body]):
            chunks.append((heading, piece))
    return chunks


# ---------- fetching ----------

def page_urls(index_text: str, include: str) -> list[str]:
    urls = re.findall(r"\]\((https?://[^)\s]+)\)", index_text)
    pattern = re.compile(include)
    return list(dict.fromkeys(u for u in urls if pattern.match(u)))  # dedupe, keep order


async def fetch(client: httpx.AsyncClient, url: str) -> str:
    response = await client.get(url)
    response.raise_for_status()
    return response.text


# ---------- storing ----------

async def store_page(source: str, url: str, markdown: str) -> tuple[int, int, int]:
    """Chunk + embed + upsert one page. Returns (added, kept, removed)."""
    chunks = chunk_markdown(markdown)
    page_title = next((p.split(" > ")[0] for p, _ in chunks if p), url)
    rows = []
    for i, (path, text) in enumerate(chunks):
        title = path or page_title
        content = f"{title}\n\n{text}"   # heading path inside the text helps the embedding
        digest = hashlib.sha256(f"{source}|{url}|{content}".encode()).hexdigest()
        rows.append({"source": source, "url": url, "title": title, "chunk_index": i,
                     "content": content, "content_hash": digest})

    async with pool.connection() as conn:
        cursor = await conn.execute("SELECT content_hash FROM docs.chunks WHERE url = %s AND embed_model = %s",
                                    (url, settings.embed_model_id))
        existing = {r[0] for r in await cursor.fetchall()}

    new_rows = [r for r in rows if r["content_hash"] not in existing]
    for start in range(0, len(new_rows), EMBED_BATCH):
        batch = new_rows[start:start + EMBED_BATCH]
        vectors = await embed_documents([r["content"] for r in batch])
        for row, vector in zip(batch, vectors):
            row["embedding"] = to_pgvector(vector)

    wanted = [r["content_hash"] for r in rows]
    for row in new_rows:
        row["embed_model"] = settings.embed_model_id
    async with pool.connection() as conn:
        async with conn.transaction():
            if new_rows:
                await conn.cursor().executemany(
                    """INSERT INTO docs.chunks
                         (source, url, title, chunk_index, content, content_hash, embedding, embed_model)
                       VALUES (%(source)s, %(url)s, %(title)s, %(chunk_index)s, %(content)s,
                               %(content_hash)s, %(embedding)s::vector, %(embed_model)s)
                       ON CONFLICT (content_hash, embed_model) DO NOTHING""",
                    new_rows,
                )
            cursor = await conn.execute(
                """DELETE FROM docs.chunks
                   WHERE url = %s AND embed_model = %s AND NOT (content_hash = ANY(%s))""",
                (url, settings.embed_model_id, wanted)
            )
            removed = cursor.rowcount
    return len(new_rows), len(rows) - len(new_rows), removed


# ---------- main ----------

# The ingest is a LangGraph graph, run once per source:
#     START -> load_index --+-- pages found --> process_pages -> prune -> END
#                           +-- none (site down / index changed) --> END   (change nothing)
# It's idempotent, so it needs no checkpointer: a re-run skips what's already stored.

class IngestState(typing.TypedDict, total=False):
    source: str
    urls: list           # pages to ingest, from the source's llms.txt index
    totals: dict         # added / unchanged / removed chunks
    dropped: int         # chunks from pages no longer in the index


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=60, headers=HEADERS, follow_redirects=True)


async def load_index(state: IngestState):
    config = SOURCES[state["source"]]
    async with _client() as client:
        urls = page_urls(await fetch(client, config["index"]), config["include"])
    print(f"[{state['source']}] {len(urls)} pages (embedding with {settings.embed_model_id})", flush=True)
    if not urls:
        print(f"[{state['source']}] FAILED: no pages found in {config['index']}; skipping", file=sys.stderr, flush=True)
    return {"urls": urls}


async def process_pages(state: IngestState):
    """Download, chunk, embed and store every page (unchanged chunks are skipped)."""
    name, urls = state["source"], state["urls"]
    semaphore = asyncio.Semaphore(FETCH_CONCURRENCY)
    totals = {"added": 0, "unchanged": 0, "removed": 0}

    async def one(client, n: int, url: str):
        try:
            async with semaphore:   # limits both downloads and embedding requests in flight
                markdown = await fetch(client, url)
                added, kept, removed = await store_page(name, url, markdown)
            totals["added"] += added
            totals["unchanged"] += kept
            totals["removed"] += removed
            print(f"[{name}] {n}/{len(urls)} +{added} ={kept} -{removed}  {url}", flush=True)
        except Exception as exc:
            print(f"[{name}] FAILED {url}: {exc!r}", file=sys.stderr, flush=True)
            await log_error(f"ingest.{name}", exc)

    async with _client() as client:
        await asyncio.gather(*(one(client, n, u) for n, u in enumerate(urls, 1)))
    return {"totals": totals}


async def prune(state: IngestState):
    """Drop chunks from pages that are no longer in the index (or no longer match the filter)."""
    async with pool.connection() as conn:
        cursor = await conn.execute(
            "DELETE FROM docs.chunks WHERE source = %s AND embed_model = %s AND NOT (url = ANY(%s))",
            (state["source"], settings.embed_model_id, state["urls"]))
        dropped = cursor.rowcount
    t = state["totals"]
    print(f"[{state['source']}] done: {t['added']} added, {t['unchanged']} unchanged, {t['removed']} removed, "
          f"{dropped} from dropped pages", flush=True)
    return {"dropped": dropped}


def build_ingest_graph():
    graph = StateGraph(IngestState)
    graph.add_node("load_index", load_index)
    graph.add_node("process_pages", process_pages)
    graph.add_node("prune", prune)
    graph.add_edge(START, "load_index")
    # no pages: the site is down or its index changed shape; change nothing rather than delete everything
    graph.add_conditional_edges("load_index", lambda s: "process_pages" if s["urls"] else END, ["process_pages", END])
    graph.add_edge("process_pages", "prune")
    graph.add_edge("prune", END)
    return graph.compile()


async def main() -> None:
    started = time.perf_counter()
    await open_db()
    try:
        ingest = build_ingest_graph()
        for name in SOURCES:
            await ingest.ainvoke({"source": name})
        async with pool.connection() as conn:
            cursor = await conn.execute(
                "SELECT embed_model, source, count(*) FROM docs.chunks GROUP BY 1, 2 ORDER BY 1, 2")
            for model, source, count in await cursor.fetchall():
                print(f"docs.chunks: [{model}] {source} = {count}", flush=True)
    finally:
        await close_db()
    print(f"ingest finished in {time.perf_counter() - started:.0f}s", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
