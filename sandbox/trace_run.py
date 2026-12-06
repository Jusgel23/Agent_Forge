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
import json
import sys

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


# Record every Agent.run: each run gets its own capture, and its messages are tagged.
_original_run = Agent.run


async def traced_run(self, *args, **kwargs):
    node = current_graph_node()
    with capture_run_messages() as messages:
        try:
            return await _original_run(self, *args, **kwargs)
        finally:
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

try:
    output = asyncio.run(work)
finally:
    write_trace()

if question:
    if isinstance(output, BaseModel):
        print(json.dumps(output.model_dump(mode="json"), indent=2, ensure_ascii=False))
    elif isinstance(output, (dict, list)):
        print(json.dumps(output, indent=2, ensure_ascii=False, default=str))
    else:
        print(output)
