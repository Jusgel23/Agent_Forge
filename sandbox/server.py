"""Sandbox server. The only way code gets into this container.

  POST /check  {"code": "..."}  -> check report (JSON)
  GET  /health                  -> {"status": "ok"}

Each check writes the code to a fresh temp folder and runs check.py on it in a
separate process with a time limit. The container itself is the security boundary
(see docker-compose.yml): no internet, can't reach db or ollama, read-only
filesystem, no Linux capabilities, runs as nobody, memory/CPU/process limits.

Standard library only, so there is as little as possible in here.
"""

import json
import os
import subprocess
import sys
import tempfile
import time
from http.server import *

TIMEOUT_S = int(os.getenv("CHECK_TIMEOUT_S", "60"))
MAX_CODE_BYTES = 1_000_000
CHILD_ENV = {
    "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
    "HOME": "/tmp",
    "PYDANTIC_AI_NO_BANNER": "1",
    "OLLAMA_BASE_URL": "http://ollama-not-reachable:11434/v1",
}


def run_check(code: str) -> dict:
    with tempfile.TemporaryDirectory(dir="/tmp") as folder:
        code_path = os.path.join(folder, "agent.py")
        report_path = os.path.join(folder, "report.json")
        with open(code_path, "w", encoding="utf-8") as f:
            f.write(code)

        started = time.perf_counter()
        try:
            proc = subprocess.run(
                [sys.executable, "-I", "/app/check.py", code_path, report_path],
                capture_output=True, text=True, timeout=TIMEOUT_S, cwd=folder, env=CHILD_ENV,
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


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/health":
            self._send(200, {"status": "ok"})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/check":
            return self._send(404, {"error": "not found"})
        length = int(self.headers.get("Content-Length", 0))
        if length > MAX_CODE_BYTES:
            return self._send(413, {"error": "code too large"})
        try:
            code = json.loads(self.rfile.read(length))["code"]
        except (ValueError, KeyError, TypeError):
            return self._send(400, {"error": 'expected JSON {"code": "..."}'})
        self._send(200, run_check(code))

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
