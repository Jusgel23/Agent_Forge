"""Export a build as a zip you can use outside Agent Forge: agent.py, requirements.txt,
and a README with how to run it."""

import io
import os
import re
import zipfile

__all__ = ["export_zip", "export_filename"]


def uses_forge_docs(code: str) -> bool:
    return bool(re.search(r"^\s*(from|import) forge_docs\b", code, re.M))


def _requirements(code: str, model_output: str | None) -> str:
    """The coder's ```requirements block if it wrote one, plus anything the code clearly
    imports that's missing from it."""
    packages: list[str] = []
    if model_output:
        block = re.findall(r"```requirements\s*\n(.*?)```", model_output, re.DOTALL)
        if block:
            packages = [line.strip() for line in block[-1].splitlines() if line.strip() and not line.startswith("#")]
    names = {re.split(r"[\[<>=!~ ]", p)[0].lower().replace("_", "-") for p in packages}
    if re.search(r"^\s*(from|import) pydantic_ai\b", code, re.M) and not names & {"pydantic-ai", "pydantic-ai-slim"}:
        packages.append("pydantic-ai-slim[anthropic]")
    if re.search(r"^\s*(from|import) httpx\b", code, re.M) and "httpx" not in names:
        packages.append("httpx")
    if re.search(r"^\s*(from|import) langgraph\b", code, re.M) and "langgraph" not in names:
        packages.append("langgraph")
    if uses_forge_docs(code):   # big-document search helper (shipped in the zip)
        packages += [p for p in ("fastembed", "pypdf") if p not in names]
    # pydantic-ai-slim alone has no Claude client; make sure the anthropic extra is there
    packages = [("pydantic-ai-slim[anthropic]" if p.lower().replace("_", "-") in ("pydantic-ai-slim", "pydantic-ai")
                 else p) for p in packages]
    return "\n".join(dict.fromkeys(packages)) + "\n"


def export_filename(description: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", description.lower()).strip("-")[:40].strip("-") or "agent"
    return f"{slug}.zip"


def export_zip(*, description: str, code: str, model_output: str | None, revision: int,
               files: list[tuple[str, bytes]] | None = None) -> bytes:
    readme = f"""# {description}

Built with Agent Forge (revision {revision}).

## Run it

```
pip install -r requirements.txt
set ANTHROPIC_API_KEY=your-key        (PowerShell: $env:ANTHROPIC_API_KEY="your-key")
python agent.py
```

Optional: set `AGENT_MODEL` to use a different Claude model (default `claude-opus-5-5`).

## Use it from your own code

```python
from agent import ask

answer = await ask("your question")
print(answer)
```
"""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("agent.py", code.rstrip() + "\n")
        zf.writestr("requirements.txt", _requirements(code, model_output))
        if uses_forge_docs(code):
            with open(os.path.join(os.path.dirname(__file__), "assets", "forge_docs.py"), encoding="utf-8") as fh:
                zf.writestr("forge_docs.py", fh.read())
        if files:   # the documents the agent works with, where AGENT_FILES_DIR defaults to
            for name, data in files:
                zf.writestr(f"data/{name}", data)
            readme += ("\nThe documents it works with are in `data/` "
                       "(set `AGENT_FILES_DIR` to use another folder).\n")
        zf.writestr("README.md", readme)
    return buffer.getvalue()
