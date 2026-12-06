"""Sends generated code to the sandbox container for checking. The api never runs it."""

import httpx

from app.config import *
from app.logs import *

__all__ = ["check_code"]


async def check_code(code: str, files: list | None = None) -> dict:
    """Returns the sandbox's report: ok, stage, errors, warnings, stdout, stderr, ..."""
    try:
        async with httpx.AsyncClient(timeout=120, proxy=settings.sandbox_proxy) as client:
            response = await client.post(f"{settings.sandbox_url}/check", json={"code": code, "files": files or []})
            response.raise_for_status()
            report = response.json()
    except Exception as exc:
        report = {"ok": False, "stage": "unreachable", "errors": [f"Sandbox unavailable: {exc!r}"],
                  "warnings": [], "exit_code": None, "stdout": "", "stderr": "", "duration_ms": None}
    await log_sandbox_result(
        command=f"check (stage: {report['stage']})",
        exit_code=report.get("exit_code"),
        stdout=report.get("stdout", ""),
        stderr="\n".join(report["errors"] + report["warnings"]) + ("\n" + report["stderr"] if report.get("stderr") else ""),
        duration_ms=report.get("duration_ms"),
    )
    return report
