"""Step 4: feedback router and specialist agents.

When you send feedback, the router decides which parts of the code it touches. Only
those specialists run, and each returns just its part (see app/merge.py). On CPU that
means far fewer tokens to generate than a full rewrite; on a GPU they also run in parallel.
"""

import ast

from pydantic_ai import *

from app.allowlist import *
from app.models import *
from app.prompts import *

__all__ = ["SPECIALISTS", "route_feedback", "run_specialist"]

router_agent = Agent(chat_model("router"), instructions=ROUTER_PROMPT, model_settings=model_settings("low"))   # a quick classification

SPECIALISTS = {
    "prompt": Agent(chat_model("prompt_specialist"), instructions=PROMPT_SPECIALIST_PROMPT, model_settings=model_settings("medium")),
    "tools": Agent(chat_model("tools_specialist"), instructions=TOOLS_SPECIALIST_PROMPT, model_settings=model_settings("high")),
    "agent": Agent(chat_model("agent_specialist"), instructions=AGENT_SPECIALIST_PROMPT, model_settings=model_settings("medium")),
}


def outline(code: str) -> str:
    """A few lines describing the code (tools, output classes), so the router doesn't
    need to read the whole file. Falls back to the code itself if it doesn't parse."""
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return code
    tools, classes = [], []
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name != "main":
            tools.append(node.name)
        elif isinstance(node, ast.ClassDef):
            fields = [n.target.id for n in node.body if isinstance(n, ast.AnnAssign) and isinstance(n.target, ast.Name)]
            classes.append(f"{node.name}({', '.join(fields)})")
    return f"Tool functions: {', '.join(tools) or 'none'}\nOutput classes: {', '.join(classes) or 'none'}"


async def route_feedback(feedback: str, code: str) -> list[str]:
    """Which parts the feedback is about: some of prompt/tools/agent, or ["rewrite"]."""
    result = await router_agent.run(f"The agent's code contains:\n{outline(code)}\n\nUser feedback:\n{feedback}")
    words = result.output.lower().replace(",", " ").split()
    parts = [p for p in ("prompt", "tools", "agent") if p in words]
    if "rewrite" in words or not parts:
        return ["rewrite"]
    return parts


def _is_tool(node) -> bool:
    if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        return False
    for dec in node.decorator_list:
        target = dec.func if isinstance(dec, ast.Call) else dec
        if isinstance(target, ast.Attribute) and target.attr in ("tool", "tool_plain"):
            return True
    return False


def view_for(name: str, code: str) -> str:
    """The part of the file a specialist works on. Small models tend to echo back
    whatever they are shown, so each one sees only its own part (plus a short summary
    of the rest). Falls back to the whole file if it doesn't parse."""
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return f"Current code:\n```python\n{code}\n```"
    lines = code.splitlines()

    def src(node):
        start = min([node.lineno] + [d.lineno for d in getattr(node, "decorator_list", [])])
        return "\n".join(lines[start - 1:node.end_lineno])

    tools = [n for n in tree.body if _is_tool(n)]
    helpers = [n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
               and not _is_tool(n) and n.name != "main"]

    if name == "tools":
        body = "\n\n".join(src(n) for n in helpers + tools)
        return (f"The rest of the file (not your part):\n{outline(code)}\n\n"
                f"Your part, the current tool functions:\n```python\n{body}\n```")
    if name == "agent":
        rest = [n for n in tree.body if not _is_tool(n) and n not in helpers
                and not isinstance(n, (ast.Import, ast.ImportFrom, ast.If))]   # imports and __main__ guard stay as they are
        body = "\n\n".join(src(n) for n in rest)
        signatures = ", ".join(f"{n.name}({ast.unparse(n.args)})" for n in tools)
        return (f"Tool functions (not your part): {signatures or 'none'}\n\n"
                f"Your part, with the imports and setup around it:\n```python\n{body}\n```")
    # prompt specialist: the current instructions and what the agent can do
    instructions = "(none)"
    for node in tree.body:
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
            for kw in node.value.keywords:
                if kw.arg == "instructions" and isinstance(kw.value, ast.Constant):
                    instructions = kw.value.value
    return f"{outline(code)}\n\nYour part, the current instructions:\n{instructions}"


async def run_specialist(name: str, *, description: str, code: str, feedback: str, files: str = "") -> str:
    message = (f"What the agent is for:\n{description}\n\n"
               f"{view_for(name, code)}\n\n"
               f"User feedback:\n{feedback}")
    if files and name in ("tools", "agent"):
        message += "\n\n" + files
    if name == "tools" and allowed_sites_note():
        message += f"\n\n{allowed_sites_note()}"
    result = await SPECIALISTS[name].run(message)
    return result.output
