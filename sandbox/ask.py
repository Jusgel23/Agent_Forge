"""Ask a generated agent one question, instead of running its main().

Usage: python ask.py <agent.py> <question>
Imports the file (its main() does not run), finds the pydantic_ai Agent it defines,
runs it on the question, and prints the answer. Structured answers print as JSON.
"""

import asyncio
import importlib.util
import json
import sys

from pydantic import *
from pydantic_ai import *

code_path, question = sys.argv[1], sys.argv[2]

spec = importlib.util.spec_from_file_location("generated_agent", code_path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

agents = [value for value in vars(module).values() if isinstance(value, Agent)]
if not agents:
    sys.exit("No pydantic_ai Agent is defined at module level, so there is nothing to ask.")
if len(agents) > 1:
    print(f"(The file defines {len(agents)} agents; asking the first one.)", file=sys.stderr)

result = asyncio.run(agents[0].run(question))
output = result.output
if isinstance(output, BaseModel):
    print(json.dumps(output.model_dump(mode="json"), indent=2, ensure_ascii=False))
else:
    print(output)
