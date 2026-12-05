"""The coder agent. Takes a description, writes a complete Pydantic AI agent.

It has one tool, search_docs, which searches the ingested Pydantic AI and LangGraph
docs (step 2). Local models were trained on older library versions, so the prompt
also carries a short outline of the current API as a baseline.
"""

import re
import time

from pydantic_ai import *

from app.docs_search import *
from app.logs import *
from app.models import *

__all__ = ["coder_agent", "write_agent", "extract_code"]

CODER_PROMPT = """\
You are an expert Python developer who builds AI agents with the Pydantic AI library.
The user describes an agent. You write the complete code for it.

Before writing code, work out from the user's request:
- What the agent is for, and what a user would ask it.
- What real data or actions it needs. Each of those becomes a tool.
- What it should return.

The user's message starts with relevant sections of the current Pydantic AI documentation.
Use them. When the docs and your memory disagree, follow the docs. If you need something
the provided sections don't cover, call the search_docs tool.

Only use fields an external API actually returns. If you are not sure a field exists,
leave it out rather than guess.

Rules for the code you write:
- One self-contained Python file. Python 3.12.
- Built for exactly what the user asked. The instructions, tools, output and main()
  must all be about the user's request, nothing else.
- Tools must do real work. If the agent needs live data (weather, prices, search,
  web pages), call a real free HTTP API with httpx. Never return made-up or hardcoded data.
  Free APIs that need no key: Open-Meteo for weather and geocoding
  (https://api.open-meteo.com/v1/forecast, https://geocoding-api.open-meteo.com/v1/search),
  Wikipedia (https://en.wikipedia.org/api/rest_v1/page/summary/<title>).
- Only include tools the agent actually uses. No unused or placeholder tools.
- No paid APIs or API keys. Use a local Ollama model, set up exactly as in the API
  outline below, reading the model name and Ollama URL from environment variables.
- Use a Pydantic model as output_type when the answer has structure; otherwise plain text.
- main() runs the agent once on a realistic question taken from the user's request,
  and prints the result. The answer is always in result.output (for structured output:
  result.output.<field>). The result object itself has no output fields.
- Tool arguments must be used. If the agent is for one fixed place or thing, the tool
  takes no argument for it.
- No placeholders, TODOs or "...". Every function is fully implemented.

API outline. It shows HOW the library works, not WHAT to build. Do not copy its
names or comments; replace every <...> with something specific to the user's request.
```python
import asyncio
import os

import httpx
from pydantic import BaseModel
from pydantic_ai import Agent, RunContext
from pydantic_ai.models.ollama import OllamaModel
from pydantic_ai.providers.ollama import OllamaProvider

model = OllamaModel(
    os.getenv("CHAT_MODEL", "qwen2.5-coder:7b"),
    provider=OllamaProvider(base_url=os.getenv("OLLAMA_BASE_URL", "http://localhost:11434/v1")),
)

class <OutputName>(BaseModel):          # only if the answer has structure
    <field>: <type>

agent = Agent(
    model,
    output_type=<OutputName>,           # leave out for plain text
    instructions="<what this agent does and how it should use its tools>",
)

@agent.tool_plain                       # tool that needs no shared state
async def <tool_name>(<arg>: <type>) -> <type>:
    \"\"\"<What the tool does. The model reads this to decide when to call it.>\"\"\"
    async with httpx.AsyncClient(timeout=30) as client:
        response = await client.get("<real API url>", params={<query params>})
        response.raise_for_status()
        return <the useful part of response.json()>

# Use @agent.tool with a first argument `ctx: RunContext[<DepsType>]` only when a tool
# needs shared state passed in with agent.run(..., deps=...).

async def main():
    result = await agent.run("<a realistic question from the user's request>")
    print(result.output)

if __name__ == "__main__":
    asyncio.run(main())
```

Reply in exactly this format:
1. One or two sentences describing the agent.
2. The full code in a single ```python block.
3. The pip packages it needs in a single ```requirements block, one per line.
"""

coder_agent = Agent(
    chat_model("coder"),
    instructions=CODER_PROMPT,
    model_settings=model_settings,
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


def extract_code(text: str) -> str:
    """Pull the python block out of the model's reply. Falls back to the whole reply."""
    blocks = re.findall(r"```(?:python|py)\s*\n(.*?)```", text, re.DOTALL)
    if blocks:
        return max(blocks, key=len).strip()
    return text.strip()


# Searched before every build, along with the user's description itself. Small local
# models often skip tool calls, so we don't rely on the model to search on its own.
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


async def write_agent(description: str) -> tuple[str, str]:
    """Run the coder agent. Returns (full reply, extracted code)."""
    docs = await retrieve_for(description)
    prompt = (f"Relevant documentation:\n\n{docs}\n\n=====\n\nThe agent to build:\n{description}"
              if docs else description)
    result = await coder_agent.run(prompt)
    return result.output, extract_code(result.output)
