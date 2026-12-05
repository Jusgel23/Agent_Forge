"""Run a generated agent for real and record a trace of what it did.

Usage: python trace_run.py <agent.py> <trace.json> [question]

Without a question, runs the file's own async main(). With one, asks the agent that
question instead and prints the answer (structured answers as JSON).

The trace is every message of the agent's run, captured with Pydantic AI's
capture_run_messages: the prompt, Claude's thinking (summarized), each tool call with
its arguments, each tool result, retries, and the final answer, plus token usage per
model response. It's written even if the run crashes, so you can see where it went wrong.

The agent's code is not changed. At run time the agent is asked for summarized
thinking (otherwise the API returns empty thinking blocks); billing is the same.
"""

import asyncio
import importlib.util
import json
import sys

from pydantic import *
from pydantic_ai import *
from pydantic_ai.messages import *

code_path, trace_path = sys.argv[1], sys.argv[2]
question = sys.argv[3] if len(sys.argv) > 3 else None

THINKING = {"anthropic_thinking": {"type": "adaptive", "display": "summarized"}}
MAX_TRACE_BYTES = 300_000


def want_thinking_summaries(agent) -> None:
    """Merge the summarized-thinking setting into the agent's own model settings."""
    current = agent.model_settings
    if callable(current):
        agent.model_settings = lambda ctx, _orig=current: {**(_orig(ctx) or {}), **THINKING}
    else:
        agent.model_settings = {**(current or {}), **THINKING}


def write_trace(messages) -> None:
    trace = ModelMessagesTypeAdapter.dump_python(messages, mode="json")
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

if question:
    if not agents:
        sys.exit("No pydantic_ai Agent is defined at module level, so there is nothing to ask.")
    if len(agents) > 1:
        print(f"(The file defines {len(agents)} agents; asking the first one.)", file=sys.stderr)
    work = agents[0].run(question)
else:
    main = getattr(module, "main", None)
    if main is None:
        sys.exit("There is no async main() to run.")
    work = main()

# asyncio.run copies the current context, so the run inside sees this capture
with capture_run_messages() as messages:
    try:
        result = asyncio.run(work)
    finally:
        write_trace(messages)

if question:
    output = result.output
    if isinstance(output, BaseModel):
        print(json.dumps(output.model_dump(mode="json"), indent=2, ensure_ascii=False))
    else:
        print(output)
