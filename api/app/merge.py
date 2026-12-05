"""Deterministic merge of specialist edits into an agent file. No model calls.

Each specialist owns one part of the generated file and returns only that part:

  prompt  -> the text of the agent's instructions (replaces instructions="..." in Agent(...))
  tools   -> the complete set of tool functions (@agent.tool / @agent.tool_plain), plus
             any helper functions and imports they need. Tools missing from it are removed.
  agent   -> only the definitions it changed among: output model classes, `model = ...`,
             `agent = Agent(...)`, `async def main()`, plus any imports they need.

Code snippets are merged by name: a top-level def/class/assignment in the snippet replaces
the one with the same name in the file, or is inserted if new. Imports are added if
missing. Anything that can't be merged cleanly raises MergeError, and the workflow falls
back to a full rewrite by the coder.
"""

import ast
import re

__all__ = ["MergeError", "merge_edits", "parse_snippet"]


class MergeError(Exception):
    pass


# ---------- helpers ----------

def parse_snippet(text: str) -> str:
    """Take the python block out of a specialist's reply (or the whole reply if there is none)."""
    blocks = re.findall(r"```(?:python|py)?\s*\n(.*?)```", text, re.DOTALL)
    return (max(blocks, key=len) if blocks else text).strip()


def _parse(code: str, what: str) -> ast.Module:
    try:
        return ast.parse(code)
    except SyntaxError as exc:
        raise MergeError(f"{what} is not valid Python (line {exc.lineno}: {exc.msg})") from exc


def _name(node) -> str | None:
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        return node.name
    if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
        return node.targets[0].id
    if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
        return node.target.id
    return None


def _is_tool(node) -> bool:
    if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        return False
    for dec in node.decorator_list:
        target = dec.func if isinstance(dec, ast.Call) else dec
        if isinstance(target, ast.Attribute) and target.attr in ("tool", "tool_plain"):
            return True
    return False


def _is_agent_assign(node) -> bool:
    if not isinstance(node, ast.Assign) or not isinstance(node.value, ast.Call):
        return False
    func = node.value.func
    return (isinstance(func, ast.Name) and func.id == "Agent") or \
           (isinstance(func, ast.Attribute) and func.attr == "Agent")


def _span(node) -> tuple[int, int]:
    """1-based inclusive line range of a top-level node, including its decorators."""
    start = min([node.lineno] + [d.lineno for d in getattr(node, "decorator_list", [])])
    return start, node.end_lineno


def _text(lines: list[str], node) -> str:
    start, end = _span(node)
    return "\n".join(lines[start - 1:end])


# ---------- merging code snippets ----------

def _is_main_guard(node) -> bool:
    """`if __name__ == "__main__": ...`"""
    return isinstance(node, ast.If) and "__name__" in ast.unparse(node.test)


def _fingerprints(code: str) -> dict:
    """name -> structural fingerprint of each top-level definition (ignores formatting)."""
    return {_name(n): ast.dump(n) for n in _parse(code, "current code").body if _name(n)}


def _apply_snippet(code: str, snippet: str, *, tools_mode: bool, original: dict) -> str:
    tree = _parse(code, "current code")
    new_tree = _parse(snippet, "specialist output")
    lines, new_lines = code.splitlines(), snippet.splitlines()

    existing = {}                       # name -> node, for top-level named nodes
    for node in tree.body:
        if _name(node):
            existing[_name(node)] = node
    imported_names = {(alias.asname or alias.name).split(".")[0]          # names already imported
                      for n in tree.body if isinstance(n, (ast.Import, ast.ImportFrom)) for alias in n.names}

    replacements = {}                   # start line -> (end line, new text)
    inserts = {}                        # insert-before line -> [texts]
    new_imports = []

    def insert_before(line_no: int, text: str):
        inserts.setdefault(line_no, []).append(text)

    # Where new things go
    import_nodes = [n for n in tree.body if isinstance(n, (ast.Import, ast.ImportFrom))]
    after_imports = (import_nodes[-1].end_lineno + 1) if import_nodes else 1
    main_node = existing.get("main")
    agent_node = next((n for n in tree.body if _is_agent_assign(n)), None)
    tool_nodes = [n for n in tree.body if _is_tool(n)]
    before_main = _span(main_node)[0] if main_node else len(lines) + 1
    before_agent = _span(agent_node)[0] if agent_node else before_main
    after_tools = (_span(tool_nodes[-1])[1] + 1) if tool_nodes else before_main

    snippet_names = set()
    for node in new_tree.body:
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            # keep only the names the file doesn't import yet
            node.names = [a for a in node.names if (a.asname or a.name).split(".")[0] not in imported_names]
            if node.names:
                new_imports.append(ast.unparse(node))
                imported_names.update((a.asname or a.name).split(".")[0] for a in node.names)
            continue
        name = _name(node)
        if name is None:
            if _is_main_guard(node) or (isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant)):
                continue        # the file keeps its own __main__ guard; stray strings are ignored
            raise MergeError(f"specialist output has a top-level statement that can't be merged: "
                             f"{ast.unparse(node)[:80]}")
        if tools_mode and (name in ("main", "agent", "model") or _is_agent_assign(node)):
            snippet_names.add(name)
            continue            # tools specialist doesn't own these
        snippet_names.add(name)
        if original.get(name) == ast.dump(node):
            continue            # unchanged copy of the original: never let it overwrite a real change
        text = _text(new_lines, node)
        if name in existing:
            start, end = _span(existing[name])
            replacements[start] = (end, text)
        elif isinstance(node, ast.ClassDef):
            insert_before(before_agent, text)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            insert_before(after_tools, text)
        else:
            insert_before(before_agent, text)

    if tools_mode:
        if not any(_is_tool(n) for n in new_tree.body):
            raise MergeError("tools specialist returned no tool functions")
        for node in tool_nodes:        # tools left out of the snippet are removed
            if node.name not in snippet_names:
                start, end = _span(node)
                replacements[start] = (end, None)

    if new_imports:
        insert_before(after_imports, "\n".join(new_imports))

    # Rebuild the file line by line
    out, line_no = [], 1
    while line_no <= len(lines) + 1:
        for text in inserts.get(line_no, []):
            out.extend(["", text, ""] if not text.startswith(("import ", "from ")) else [text])
        if line_no > len(lines):
            break
        if line_no in replacements:
            end, text = replacements[line_no]
            if text is not None:
                out.append(text)
            line_no = end + 1
        else:
            out.append(lines[line_no - 1])
            line_no += 1
    return re.sub(r"\n{4,}", "\n\n\n", "\n".join(out)).strip() + "\n"


# ---------- merging the instructions text ----------

def _set_instructions(code: str, instructions: str) -> str:
    tree = _parse(code, "current code")
    agent_node = next((n for n in tree.body if _is_agent_assign(n)), None)
    if agent_node is None:
        raise MergeError("no `agent = Agent(...)` found to put the instructions in")
    call = agent_node.value
    keyword = next((k for k in call.keywords if k.arg == "instructions"), None)
    literal = repr(instructions.strip().strip('"').strip("'").strip())
    data = code.encode()                # ast offsets are UTF-8 byte offsets
    line_starts = [0]
    for line in data.split(b"\n"):
        line_starts.append(line_starts[-1] + len(line) + 1)

    def offset(lineno, col):
        return line_starts[lineno - 1] + col

    if keyword is not None:
        start = offset(keyword.value.lineno, keyword.value.col_offset)
        end = offset(keyword.value.end_lineno, keyword.value.end_col_offset)
        data = data[:start] + literal.encode() + data[end:]
    else:                               # add it after the last argument
        last = (call.keywords or call.args)[-1] if (call.keywords or call.args) else None
        if last is None:
            raise MergeError("Agent(...) has no arguments to add instructions after")
        end = offset(last.end_lineno, last.end_col_offset)
        data = data[:end] + f", instructions={literal}".encode() + data[end:]
    return data.decode()


# ---------- entry point ----------

def merge_edits(code: str, *, prompt: str | None = None, tools: str | None = None,
                agent: str | None = None) -> str:
    """Apply whichever edits are given, agent first, then tools, then the instructions.

    Small models don't always stay in their lane (a specialist may return the whole file,
    or fix something in another specialist's part). So any specialist may change any
    definition, but only definitions that differ from the ORIGINAL code are applied.
    """
    original = _fingerprints(code)
    if agent:
        code = _apply_snippet(code, parse_snippet(agent), tools_mode=False, original=original)
    if tools:
        code = _apply_snippet(code, parse_snippet(tools), tools_mode=True, original=original)
    if prompt:
        code = _set_instructions(code, prompt)
    _parse(code, "merged code")
    return code
