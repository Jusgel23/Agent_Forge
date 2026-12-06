"""Checks one generated agent file, in stages, stopping at the first that fails:

  1. syntax     - does it parse?
  2. static     - pyflakes: undefined names are errors; unused imports etc. are warnings
  3. import     - run the module's top-level code (builds the Agent, registers tools).
                  main() is NOT called, so no model calls and no network access needed.
  4. structure  - is there a pydantic_ai Agent and an async main()?

Usage: python check.py <agent.py> <report.json>
Writes the report as JSON (stdout is left to whatever the generated code prints).
"""

import ast
import importlib.util
import inspect
import io
import json
import sys
import traceback

from pyflakes.api import *
from pyflakes.reporter import *

code_path, report_path = sys.argv[1], sys.argv[2]
report = {"ok": False, "stage": "syntax", "errors": [], "warnings": [], "agents": 0}


def finish():
    with open(report_path, "w", encoding="utf-8") as f:
        json.dump(report, f)
    sys.exit(0 if report["ok"] else 1)


with open(code_path, encoding="utf-8") as f:
    source = f.read()

# 1. syntax
try:
    compile(source, "agent.py", "exec")
except SyntaxError as exc:
    report["errors"].append(f"SyntaxError on line {exc.lineno}: {exc.msg}\n    {(exc.text or '').strip()}")
    finish()

# 2. static
report["stage"] = "static"
out, err = io.StringIO(), io.StringIO()
check(source, "agent.py", Reporter(out, err))
for line in out.getvalue().splitlines():
    (report["errors"] if "undefined name" in line else report["warnings"]).append(line)

# Common mistake that is valid Python but useless: output_type=BaseModel (the empty base
# class) instead of a model with fields.
for node in ast.walk(ast.parse(source)):
    if isinstance(node, ast.keyword) and node.arg == "output_type" and isinstance(node.value, ast.Name) \
            and node.value.id == "BaseModel":
        report["errors"].append(f"agent.py:{node.value.lineno}: output_type=BaseModel is the empty base class. "
                                "Define a Pydantic model with the output fields and use that.")
if report["errors"]:
    finish()

# 3. import
report["stage"] = "import"
try:
    spec = importlib.util.spec_from_file_location("generated_agent", code_path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
except BaseException:  # includes SystemExit from the module
    report["errors"].append(traceback.format_exc(limit=6).replace(code_path, "agent.py"))
    finish()

# 4. structure
report["stage"] = "structure"
from pydantic_ai import *  # imported late so a broken install fails in stage 3, not here

agents = [value for value in vars(module).values() if isinstance(value, Agent)]
# A LangGraph workflow: a compiled graph (anything with get_graph() and ainvoke()) at module level
graphs = [value for value in vars(module).values()
          if hasattr(value, "get_graph") and hasattr(value, "ainvoke") and not isinstance(value, type)]
report["agents"] = len(agents)
report["kind"] = "workflow" if graphs else "agent"
if graphs:
    try:
        shape = graphs[0].get_graph()
        report["graph"] = {"nodes": list(shape.nodes),
                           "edges": [[e.source, e.target, bool(e.conditional)] for e in shape.edges]}
    except Exception as exc:
        report["warnings"].append(f"Couldn't read the workflow's shape: {exc!r}")
if not agents and not graphs:
    report["errors"].append("No pydantic_ai Agent or compiled LangGraph graph is defined at module level.")
main = getattr(module, "main", None)
if main is None or not inspect.iscoroutinefunction(main):
    report["errors"].append("There is no `async def main()`.")
ask = getattr(module, "ask", None)
if ask is None or not inspect.iscoroutinefunction(ask):
    report["warnings"].append("There is no `async def ask(question)`; Ask in the UI will call the first agent directly.")

# Run inputs: an optional `class Inputs(BaseModel)` whose fields the UI shows as a form.
Inputs = getattr(module, "Inputs", None)
if isinstance(Inputs, type):
    from pydantic import BaseModel
    if issubclass(Inputs, BaseModel):
        try:
            Inputs()   # every field needs a default, so main() and empty forms work
            report["inputs"] = Inputs.model_json_schema()
        except Exception as exc:
            report["errors"].append(f"Every field of `Inputs` needs a default value: {exc}")
        for name, fn in (("ask", ask), ("main", main)):
            if fn is not None and "inputs" not in inspect.signature(fn).parameters:
                report["errors"].append(f"`{name}` must accept `inputs: Inputs | None = None` because the file defines Inputs.")

if not report["errors"]:
    report["ok"], report["stage"] = True, "passed"
finish()
