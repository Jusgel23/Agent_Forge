"""Run a generated agent (or LangGraph workflow) for real and record a trace of what it did.

Usage: python trace_run.py <agent.py> <trace.json> [question]

Without a question, runs the file's own async main(). With one, calls the file's
async ask(question) if it has one (workflows always do), else the first agent's run().

The trace is every message of every agent run, captured with Pydantic AI's
capture_run_messages: the prompt, Claude's thinking (summarized), each tool call with its
arguments, each tool result, retries and the answer, plus token usage per model response.
Each message is tagged with the agent that produced it and, inside a LangGraph workflow,
the graph node it ran in. Written even if the run crashes, so you can see where it went wrong.

The agent's code is not changed. At run time each agent is asked for summarized thinking
(otherwise the API returns empty thinking blocks); billing is the same.
"""

import asyncio
import importlib.util
import builtins
import json
import os
import sys
import time

from pydantic import *
from pydantic_ai import *
from pydantic_ai.messages import *

code_path, trace_path = sys.argv[1], sys.argv[2]
question = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else None
# Form values for agents that declare `class Inputs(BaseModel)`, as a JSON file written by server.py
inputs_path = sys.argv[4] if len(sys.argv) > 4 else None

THINKING = {"anthropic_thinking": {"type": "adaptive", "display": "summarized"}}
MAX_TRACE_BYTES = 300_000
trace: list[dict] = []   # every message of every agent run, in order


def want_thinking_summaries(agent) -> None:
    """Merge the summarized-thinking setting into the agent's own model settings."""
    current = agent.model_settings
    if callable(current):
        agent.model_settings = lambda ctx, _orig=current: {**(_orig(ctx) or {}), **THINKING}
    else:
        agent.model_settings = {**(current or {}), **THINKING}


def current_graph_node() -> str | None:
    """The LangGraph node we're running inside, if any."""
    try:
        from langgraph.config import get_config
        return (get_config().get("metadata") or {}).get("langgraph_node")
    except Exception:
        return None


# Live progress: one JSON line per event in AGENT_PROGRESS_FILE, which the sandbox serves while
# the run is still going (agent started, tool called, tool returned, thinking, agent finished).
PROGRESS_PATH = os.environ.get("AGENT_PROGRESS_FILE")
_started = time.monotonic()


def progress(kind: str, **data) -> None:
    if not PROGRESS_PATH:
        return
    event = {"type": kind, "t_ms": int((time.monotonic() - _started) * 1000), **data}
    try:
        with open(PROGRESS_PATH, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(event, ensure_ascii=False, default=str)[:4000] + "\n")
    except OSError:
        pass


def _snippet(value, limit=300) -> str:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    return text[:limit] + ("…" if len(text) > limit else "")


def make_event_handler(agent_name: str, node: str | None):
    async def handler(ctx, events):
        thinking_said = False
        async for event in events:
            if isinstance(event, FunctionToolCallEvent):
                progress("tool_start", agent=agent_name, node=node, tool=event.part.tool_name,
                         args=_snippet(event.part.args or {}))
            elif isinstance(event, FunctionToolResultEvent):
                part = getattr(event, "part", None) or getattr(event, "result", None)
                progress("tool_end", agent=agent_name, node=node, tool=getattr(part, "tool_name", None),
                         result=_snippet(getattr(part, "content", "")))
            elif isinstance(event, PartStartEvent) and isinstance(event.part, ThinkingPart) and not thinking_said:
                thinking_said = True
                progress("thinking", agent=agent_name, node=node)
            elif isinstance(event, PartStartEvent) and isinstance(event.part, TextPart):
                progress("writing", agent=agent_name, node=node)
    return handler


# Record every Agent.run: each run gets its own capture, and its messages are tagged.
_original_run = Agent.run


async def traced_run(self, *args, **kwargs):
    node = current_graph_node()
    name = self.name or "agent"
    progress("agent_start", agent=name, node=node)
    if kwargs.get("event_stream_handler") is None:
        kwargs["event_stream_handler"] = make_event_handler(name, node)
    with capture_run_messages() as messages:
        try:
            return await _original_run(self, *args, **kwargs)
        finally:
            progress("agent_end", agent=name, node=node)
            for message in ModelMessagesTypeAdapter.dump_python(messages, mode="json"):
                message["agent"] = self.name or "agent"
                if node:
                    message["node"] = node
                trace.append(message)


Agent.run = traced_run


def write_trace() -> None:
    data = json.dumps(trace, ensure_ascii=False)
    if len(data) > MAX_TRACE_BYTES:   # huge tool results (whole web pages): keep the shape, trim the text
        for message in trace:
            for part in message.get("parts", []):
                if isinstance(part.get("content"), str) and len(part["content"]) > 4000:
                    part["content"] = part["content"][:4000] + f"... [trimmed, {len(part['content'])} chars]"
        data = json.dumps(trace, ensure_ascii=False)
    with open(trace_path, "w", encoding="utf-8") as f:
        f.write(data)


spec = importlib.util.spec_from_file_location("generated_agent", code_path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)   # top-level code only; main() does not run here

agents = [value for value in vars(module).values() if isinstance(value, Agent)]
for var, value in list(vars(module).items()):
    if isinstance(value, Agent) and not value.name:
        try:
            value.name = var   # live progress and traces say "storyline_agent", not "agent"
        except Exception:
            pass
for agent in agents:
    want_thinking_summaries(agent)


async def ask_first_agent(q: str):
    return (await agents[0].run(q)).output


Inputs = getattr(module, "Inputs", None)
inputs = None
if isinstance(Inputs, type) and issubclass(Inputs, BaseModel):
    values = json.load(open(inputs_path, encoding="utf-8")) if inputs_path else {}
    inputs = Inputs(**{k: v for k, v in values.items() if v not in (None, "")})
extra = {"inputs": inputs} if inputs is not None else {}

if question:
    ask = getattr(module, "ask", None)
    if ask is not None:
        work = ask(question, **extra)
    elif agents:
        work = ask_first_agent(question)
    else:
        sys.exit("There is no async ask(question) or pydantic_ai Agent to ask.")
else:
    main = getattr(module, "main", None)
    if main is None:
        sys.exit("There is no async main() to run.")
    work = main(**extra)

# Structured answers (a Pydantic model, a dict or a list) are shown to people as readable
# Markdown, not JSON: the main text field first, then the other fields as lists and tables.
PRIMARY_KEYS = ("markdown", "report", "answer", "summary", "text", "message", "response", "recap", "content")


def _label(key) -> str:
    return str(key).replace("_", " ").strip().capitalize()


def _cell(value) -> str:
    if isinstance(value, (dict, list)):
        value = json.dumps(value, ensure_ascii=False, default=str)
    return str(value).replace("|", "\\|").replace("\n", " ")


def to_markdown(value) -> str:
    if isinstance(value, BaseModel):
        value = value.model_dump(mode="json")
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        if value and all(isinstance(v, dict) for v in value):
            cols = list(dict.fromkeys(k for v in value for k in v))
            rows = ["| " + " | ".join(_label(c) for c in cols) + " |", "|" + "---|" * len(cols)]
            rows += ["| " + " | ".join(_cell(v.get(c, "")) for c in cols) + " |" for v in value]
            return "\n".join(rows)
        return "\n".join(f"- {_cell(v)}" for v in value)
    if not isinstance(value, dict):
        return str(value)
    texts = {k: v for k, v in value.items() if isinstance(v, str)}
    primary = next((k for k in value if isinstance(value[k], str)
                    and any(p in str(k).lower() for p in PRIMARY_KEYS)), None)
    if primary is None and texts:
        longest = max(texts, key=lambda k: len(texts[k]))
        primary = longest if len(texts[longest]) > 200 else None
    parts = [value[primary].strip()] if primary else []
    facts = []
    for key, item in value.items():
        if key == primary or item in (None, "", [], {}):
            continue
        if isinstance(item, dict) and all(not isinstance(v, (dict, list)) for v in item.values()):
            parts.append(f"**{_label(key)}**\n\n| | |\n|---|---|\n"
                         + "\n".join(f"| {_cell(k)} | {_cell(v)} |" for k, v in item.items()))
        elif isinstance(item, (dict, list)):
            parts.append(f"**{_label(key)}**\n\n{to_markdown(item)}")
        elif isinstance(item, str) and len(item) > 120:
            parts.append(f"**{_label(key)}**\n\n{item.strip()}")
        else:
            facts.append(f"- **{_label(key)}:** {item}")
    if facts:
        parts.insert(1 if primary else 0, "\n".join(facts))
    return "\n\n".join(parts)


# An agent's own main() often prints its result object; show those readably too.
_print = builtins.print


def readable_print(*args, **kwargs):
    if len(args) == 1 and isinstance(args[0], (BaseModel, dict, list)) and kwargs.get("file") is None:
        return _print(to_markdown(args[0]), **kwargs)
    return _print(*args, **kwargs)


builtins.print = readable_print

try:
    output = asyncio.run(work)
finally:
    write_trace()
    builtins.print = _print

if question:
    print(to_markdown(output) if isinstance(output, (BaseModel, dict, list)) else output)
