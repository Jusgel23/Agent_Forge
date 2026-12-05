"""Which sites a built agent can reach when it runs.

  - The default sites in egress/allowlist (mounted read-only into the api).
  - Plus every host written as a URL in the agent's own code. These are allowed per run,
    automatically: the executor registers them under a one-time token that the egress
    proxy checks. So the agents can use any free public API, as long as each URL appears
    in the code as a full string literal (that's also what makes it visible in the UI).

Internal names (no dot, IPs, localhost, Docker service names) are never allowed.
"""

import ipaddress
import re

__all__ = ["allowed_sites", "allowed_sites_note", "hosts_in_code", "reachable_sites"]

ALLOWLIST_PATH = "/srv/egress_allowlist"
_MODEL_HOSTS = ("api.anthropic.com",)   # used by the model itself, not by tools
_INTERNAL = {"localhost", "db", "api", "ui", "mcp", "sandbox", "egress", "sandbox-gateway", "ingest"}
_URL = re.compile(r"""https?://([A-Za-z0-9.-]+)(?::\d+)?""")


def allowed_sites() -> list[str]:
    """The default sites, as readable host names."""
    try:
        with open(ALLOWLIST_PATH, encoding="utf-8") as f:
            lines = [line.strip() for line in f if line.strip() and not line.startswith("#")]
    except OSError:
        return []
    sites = []
    for line in lines:
        host = re.sub(r"^\^|\$$", "", line).replace(r"(^|\.)", "").replace("\\.", ".")
        if host not in _MODEL_HOSTS:
            sites.append(host)
    return sites


def _is_public_host(host: str) -> bool:
    host = host.lower().rstrip(".")
    if host in _INTERNAL or "." not in host or host.endswith((".local", ".internal", ".localhost")):
        return False
    try:
        ipaddress.ip_address(host)
        return False
    except ValueError:
        return True


def hosts_in_code(code: str | None) -> list[str]:
    """Public hosts that appear in URLs written in the code, in order of appearance."""
    hosts = [h.lower().rstrip(".") for h in _URL.findall(code or "")]
    return list(dict.fromkeys(h for h in hosts if _is_public_host(h) and h not in _MODEL_HOSTS))


def reachable_sites(code: str | None) -> dict:
    """For the UI: what a run of this code could reach."""
    return {"defaults": allowed_sites(), "from_code": hosts_in_code(code)}


def allowed_sites_note() -> str:
    sites = allowed_sites()
    return (
        "Network access when the agent runs: the agent's tools can reach any public HTTPS API that "
        "needs no key, as long as every URL is written in the code as a full string literal "
        "(for example \"https://api.example.com/v1/items\"). The sandbox allows exactly the hosts "
        "written in the code, so never build hostnames at runtime. "
        + (f"Always available: {', '.join(sites)}. " if sites else "")
        + "Pick a real, free, keyless API that has the data the user wants; only say data is "
        "unavailable if no such API exists."
    )
