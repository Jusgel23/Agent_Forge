"""Sandbox server. The only way code gets into this container.

  POST /check  {"code": "..."}                     -> check report (JSON). Offline.
  POST /run    {"code", "agent_model", "api_key", "question"?, "run_key"?}  -> runs main(), or asks the agent
  GET  /progress/<run_key>?since=N                 -> live events of a run in progress (tools called, ...)
  POST /stop/<run_key>                             -> stop a run in progress
  GET  /health                                     -> {"status": "ok"}

Each request writes the code to a fresh temp folder and runs it in a separate process
with a time limit. The container itself is the security boundary (see
docker-compose.yml): internal network only, read-only filesystem, no Linux
capabilities, runs as nobody, memory/CPU/process limits.

/check gives the child process no way out at all. /run points the child's HTTP(S)
proxy settings at the egress container, which forwards only to allowlisted hosts
(egress/allowlist), which includes the Claude API. Nothing else is reachable either way: the sandbox's
network has no route to the internet, the db or the api.

Standard library only, so there is as little as possible in here.
"""

import base64
import json
import os
import subprocess
import sys
import tempfile
import time
from http.server import *

TIMEOUT_S = int(os.getenv("CHECK_TIMEOUT_S", "60"))
RUN_TIMEOUT_S = int(os.getenv("RUN_TIMEOUT_S", "900"))
EGRESS_PROXY = os.getenv("EGRESS_PROXY", "http://egress:8888")
MAX_REQUEST_BYTES = 80_000_000   # code plus uploaded documents (base64)
# Files an agent can hand back (charts, spreadsheets, reports, documents) from AGENT_OUTPUT_DIR.
OUTPUT_TYPES = {
    "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "svg": "image/svg+xml",
    "csv": "text/csv", "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pdf": "application/pdf", "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "md": "text/markdown", "txt": "text/plain", "json": "application/json",
}
MAX_OUTPUT_BYTES = 10_000_000
MAX_OUTPUTS = 12
_active: dict = {}   # run_key -> {"proc", "progress", "stopped"}: runs in progress, for /progress and /stop
CHILD_ENV = {
    "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
    "HOME": "/tmp",
    "PYDANTIC_AI_NO_BANNER": "1",
    "HF_HUB_OFFLINE": "1",              # forge_docs: the embedding model is baked into the image
    "FASTEMBED_CACHE": "/models",
    # Checks build the Agent without calling the model. The client wants a key to
    # exist, so checks get a placeholder; with no network, it couldn't be used anyway.
    "ANTHROPIC_API_KEY": "placeholder-for-checks",
}


def write_files(folder: str, files: list | None) -> str:
    """Write the build's uploaded documents into <folder>/data; returns that path. Names are
    reduced to their base name so nothing can be written outside the folder."""
    data_dir = os.path.join(folder, "data")
    os.makedirs(data_dir, exist_ok=True)
    for f in files or []:
        name = os.path.basename(str(f.get("name") or "")).strip()
        if not name or name.startswith("."):
            continue
        with open(os.path.join(data_dir, name), "wb") as fh:
            fh.write(base64.b64decode(f.get("data_b64") or ""))
    return data_dir


def run_check(code: str, files: list | None = None) -> dict:
    with tempfile.TemporaryDirectory(dir="/tmp") as folder:
        code_path = os.path.join(folder, "agent.py")
        report_path = os.path.join(folder, "report.json")
        data_dir = write_files(folder, files)   # top-level code may load the documents
        with open(code_path, "w", encoding="utf-8") as f:
            f.write(code)

        started = time.perf_counter()
        try:
            proc = subprocess.run(
                [sys.executable, "-I", "/app/check.py", code_path, report_path],
                capture_output=True, text=True, timeout=TIMEOUT_S, cwd=folder,
                env={**CHILD_ENV, "AGENT_FILES_DIR": data_dir},
            )
            exit_code, stdout, stderr = proc.returncode, proc.stdout, proc.stderr
        except subprocess.TimeoutExpired as exc:
            exit_code, stdout = None, (exc.stdout or b"").decode(errors="replace")
            stderr = f"Check timed out after {TIMEOUT_S}s (the code probably does slow work at import time)."
        duration_ms = int((time.perf_counter() - started) * 1000)

        try:
            with open(report_path, encoding="utf-8") as f:
                report = json.load(f)
        except (OSError, ValueError):
            report = {"ok": False, "stage": "crashed", "errors": [stderr[-2000:] or "check produced no report"],
                      "warnings": [], "agents": 0}

    return {**report, "exit_code": exit_code, "stdout": stdout[-5000:], "stderr": stderr[-5000:],
            "duration_ms": duration_ms}


def run_agent(code: str, agent_model: str, api_key: str, question: str | None = None,
              egress_token: str | None = None, files: list | None = None, inputs: dict | None = None,
              run_key: str | None = None, secrets: dict | None = None) -> dict:
    """Run the file as a script (so main() runs), or ask its agent `question` instead.
    Network access only via the proxy. The API key and the run's egress token are passed
    per run and never stored here."""
    # The token in the proxy URL tells the egress proxy which run this is, so it can allow
    # the hosts written in this agent's code (httpx sends it as Proxy-Authorization).
    scheme, _, rest = EGRESS_PROXY.partition("://")
    proxy = f"{scheme}://{egress_token}:x@{rest}" if egress_token else EGRESS_PROXY
    env = {
        **CHILD_ENV,
        "ANTHROPIC_API_KEY": api_key,
        "AGENT_MODEL": agent_model,
        # httpx (used by the agent's tools and by the model client) honors these
        "HTTP_PROXY": proxy, "HTTPS_PROXY": proxy,
        "http_proxy": proxy, "https_proxy": proxy,
    }
    with tempfile.TemporaryDirectory(dir="/tmp") as folder:
        code_path = os.path.join(folder, "agent.py")
        trace_path = os.path.join(folder, "trace.json")
        env["AGENT_FILES_DIR"] = write_files(folder, files)
        env["AGENT_OUTPUT_DIR"] = os.path.join(folder, "outputs")      # charts the agent draws go here
        os.makedirs(env["AGENT_OUTPUT_DIR"], exist_ok=True)
        env["AGENT_PROGRESS_FILE"] = os.path.join(folder, "progress.jsonl")
        env["MPLCONFIGDIR"] = os.path.join(folder, ".matplotlib")     # matplotlib needs a writable folder
        env["MPLBACKEND"] = "Agg"
        for name, value in (secrets or {}).items():   # the user's keys this agent's code names
            if isinstance(name, str) and name.isupper() and name not in env and isinstance(value, str):
                env[name] = value
        with open(code_path, "w", encoding="utf-8") as f:
            f.write(code)
        started = time.perf_counter()
        try:
            # trace_run.py runs main() (or asks the question) and records every message of the run
            command = [sys.executable, "-I", "/app/trace_run.py", code_path, trace_path, question or ""]
            if inputs:
                inputs_path = os.path.join(folder, "inputs.json")
                with open(inputs_path, "w", encoding="utf-8") as fh:
                    json.dump(inputs, fh)
                command.append(inputs_path)
            proc = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                    cwd=folder, env=env)
            if run_key:
                _active[run_key] = {"proc": proc, "progress": env["AGENT_PROGRESS_FILE"], "stopped": False}
            try:
                stdout, stderr = proc.communicate(timeout=RUN_TIMEOUT_S)
                exit_code = proc.returncode
            except subprocess.TimeoutExpired:
                proc.kill()
                stdout, _ = proc.communicate()
                exit_code, stderr = None, f"Run timed out after {RUN_TIMEOUT_S}s."
            if run_key and _active.get(run_key, {}).get("stopped"):
                exit_code, stderr = None, "Stopped by you."
        finally:
            if run_key:
                _active.pop(run_key, None)
        try:
            with open(trace_path, encoding="utf-8") as f:
                trace = json.load(f)
        except (OSError, ValueError):
            trace = None   # e.g. it crashed while importing, before the agent ran
        outputs = collect_outputs(env["AGENT_OUTPUT_DIR"])
    return {"ok": exit_code == 0, "exit_code": exit_code, "stdout": (stdout or "")[-20000:],
            "stderr": (stderr or "")[-20000:], "trace": trace, "outputs": outputs,
            "duration_ms": int((time.perf_counter() - started) * 1000)}


def collect_outputs(folder: str) -> list[dict]:
    """Files the agent saved to AGENT_OUTPUT_DIR (charts, spreadsheets, PDFs, documents), small enough to send."""
    out = []
    try:
        names = sorted(os.listdir(folder))
    except OSError:
        return out
    for name in names:
        path = os.path.join(folder, name)
        ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
        if ext not in OUTPUT_TYPES or not os.path.isfile(path) or os.path.getsize(path) > MAX_OUTPUT_BYTES:
            continue
        with open(path, "rb") as fh:
            out.append({"name": name, "mime": OUTPUT_TYPES[ext], "data_b64": base64.b64encode(fh.read()).decode()})
        if len(out) >= MAX_OUTPUTS:
            break
    return out


def read_progress(run_key: str, since: int) -> dict:
    run = _active.get(run_key)
    if run is None:
        return {"running": False, "events": []}
    try:
        with open(run["progress"], encoding="utf-8") as fh:
            lines = fh.readlines()
    except OSError:
        lines = []
    events = []
    for line in lines[since:]:
        try:
            events.append(json.loads(line))
        except ValueError:
            pass
    return {"running": True, "events": events, "next": since + len(events)}


def stop_run(run_key: str) -> bool:
    run = _active.get(run_key)
    if run is None:
        return False
    run["stopped"] = True
    run["proc"].kill()
    return True


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/health":
            self._send(200, {"status": "ok"})
        elif self.path.startswith("/progress/"):
            key, _, since = self.path[len("/progress/"):].partition("?since=")
            self._send(200, read_progress(key, int(since) if since.isdigit() else 0))
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path.startswith("/stop/"):
            return self._send(200, {"stopped": stop_run(self.path[len("/stop/"):])})
        if self.path not in ("/check", "/run"):
            return self._send(404, {"error": "not found"})
        length = int(self.headers.get("Content-Length", 0))
        if length > MAX_REQUEST_BYTES:
            return self._send(413, {"error": "request too large"})
        try:
            body = json.loads(self.rfile.read(length))
            code = body["code"]
        except (ValueError, KeyError, TypeError):
            return self._send(400, {"error": 'expected JSON {"code": "..."}'})
        if self.path == "/check":
            self._send(200, run_check(code, body.get("files")))
        else:
            self._send(200, run_agent(code, body.get("agent_model") or "claude-opus-5-5", body.get("api_key") or "",
                                      (body.get("question") or "").strip() or None, body.get("egress_token"),
                                      body.get("files"), body.get("inputs") if isinstance(body.get("inputs"), dict) else None,
                                      str(body.get("run_key") or "")[:64] or None,
                                      body.get("secrets") if isinstance(body.get("secrets"), dict) else None))

    def _send(self, status: int, body: dict):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    print(f"sandbox listening on :8080 (check timeout {TIMEOUT_S}s)", flush=True)
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
