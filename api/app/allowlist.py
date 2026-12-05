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

__all__ = ["allowed_sites", "allowed_sites_note", "hosts_in_code", "reachable_sites", "set_registered_sites",
           "is_default_site"]

ALLOWLIST_PATH = "/srv/egress_allowlist"
_MODEL_HOSTS = ("api.anthropic.com",)   # used by the model itself, not by tools
_INTERNAL = {"localhost", "db", "api", "ui", "mcp", "sandbox", "egress", "sandbox-gateway", "ingest"}
_URL = re.compile(r"""https?://([A-Za-z0-9.-]+)(?::\d+)?""")
_registered: list[tuple[str, str]] = []   # (host, description) from the egress registry; set by app.registry


def set_registered_sites(sites: list[tuple[str, str]]) -> None:
    global _registered
    _registered = list(sites)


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


def is_default_site(host: str) -> bool:
    """True if a default-allowlist pattern (egress/allowlist) already covers this host."""
    try:
        with open(ALLOWLIST_PATH, encoding="utf-8") as f:
            patterns = [re.compile(l.strip()) for l in f if l.strip() and not l.startswith("#")]
    except OSError:
        return False
    return any(p.search(host) for p in patterns)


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
    registered = [h for h, _ in _registered]
    return {"defaults": allowed_sites(), "registered": registered,
            "from_code": hosts_in_code(code), "from_code_registered": [h for h in hosts_in_code(code) if h in registered]}


def allowed_sites_note() -> str:
    sites = allowed_sites()
    return (
        "Network access when the agent runs: the agent's tools can reach any public HTTPS API that "
        "needs no key, as long as every URL is written in the code as a full string literal "
        "(for example \"https://api.example.com/v1/items\"). The sandbox allows exactly the hosts "
        "written in the code, so never build hostnames at runtime. "
        + (f"Always available: {', '.join(sites)}. " if sites else "")
        + ("Validated by earlier approved agents (they worked; prefer them when they fit): "
           + "; ".join(f"{host} (used by: {desc[:80]})" for host, desc in _registered) + ". "
           if _registered else "")
        + "Pick a real, free, keyless API that has the data the user wants; only say data is "
        "unavailable if no such API exists."
    )
