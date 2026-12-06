"""The coder agent, plus the doc retrieval that feeds it.

It has one tool, search_docs. Small local models often skip tool calls, so the
workflow also retrieves docs up front (retrieve_for) and puts them in the prompt.
"""

import re
import time

from pydantic_ai import *

from app.allowlist import *
from app.docs_search import *
from app.logs import *
from app.models import *
from app.prompts import *

__all__ = ["coder_agent", "retrieve_for", "coder_prompt", "extract_code"]

coder_agent = Agent(
    chat_model("coder"),
    instructions=CODER_PROMPT,
    model_settings=model_settings("high"),   # writing code: think hard
    retries=2,
)


@coder_agent.tool_plain
async def search_docs(query: str) -> str:
    """Search the Pydantic AI and LangGraph documentation. Returns the most relevant
    sections with their source links. Use short, specific queries such as
    "function tools" or "structured output with a Pydantic model"."""
    started = time.perf_counter()
    try:
        hits = await find_chunks(query)
    except Exception as exc:
        await log_tool_call(agent="coder", tool="search_docs", args={"query": query},
                            latency_ms=int((time.perf_counter() - started) * 1000), error=repr(exc))
        return f"Documentation search failed: {exc}"
    await log_tool_call(
        agent="coder", tool="search_docs", args={"query": query},
        result=[{"title": h["title"], "url": h["url"], "score": round(h["score"], 3)} for h in hits],
        latency_ms=int((time.perf_counter() - started) * 1000),
    )
    return format_hits(hits)


# Searched before every build, along with the user's description itself.
BASE_QUERIES = ["function tools with agent.tool_plain", "structured output with output_type"]
AUTO_DOCS_LIMIT = 5


async def retrieve_for(description: str) -> str:
    """Search the docs for the request plus the basics every agent needs. Logged as a
    tool call named auto_retrieval, so it shows up in the run's timeline."""
    started = time.perf_counter()
    queries = [description] + BASE_QUERIES
    try:
        hits, seen = [], set()
        for query in queries:
            for hit in await find_chunks(query, k=2):
                if hit["content"] not in seen:
                    seen.add(hit["content"])
                    hits.append(hit)
        hits = hits[:AUTO_DOCS_LIMIT]
    except Exception as exc:
        await log_tool_call(agent="coder", tool="auto_retrieval", args={"queries": queries},
                            latency_ms=int((time.perf_counter() - started) * 1000), error=repr(exc))
        return ""
    await log_tool_call(
        agent="coder", tool="auto_retrieval", args={"queries": queries},
        result=[{"title": h["title"], "url": h["url"], "score": round(h["score"], 3)} for h in hits],
        latency_ms=int((time.perf_counter() - started) * 1000),
    )
    return format_hits(hits)


def coder_prompt(*, description: str, scope: str, docs: str, code: str | None = None,
                 sandbox_errors: list[str] | None = None, feedback: str | None = None,
                 known: str | None = None, files: str | None = None) -> str:
    """The user message for one coder pass: first build, auto-fix, or revision."""
    parts = []
    if docs:
        parts.append(f"Relevant documentation:\n\n{docs}")
    parts.append(f"The agent to build:\n{description}")
    if scope:
        parts.append(f"Plan:\n{scope}")
    if allowed_sites_note():
        parts.append(allowed_sites_note())
    if files:
        parts.append(files)
    if known:
        parts.append(known)
    if code:
        parts.append(f"Your previous version:\n```python\n{code}\n```")
    if sandbox_errors:
        parts.append("It failed the automatic check with these errors. Fix them:\n" + "\n".join(sandbox_errors))
    if feedback:
        parts.append(f"The user reviewed it and wants these changes:\n{feedback}")
    if code:
        parts.append("Write the complete corrected file.")
    return "\n\n=====\n\n".join(parts)


def extract_code(text: str) -> str:
    """Pull the python block out of the model's reply. Falls back to the whole reply."""
    blocks = re.findall(r"```(?:python|py)\s*\n(.*?)```", text, re.DOTALL)
    if blocks:
        return max(blocks, key=len).strip()
    return text.strip()
