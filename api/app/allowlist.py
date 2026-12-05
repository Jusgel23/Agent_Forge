"""Which sites a generated agent can reach when it runs, read from egress/allowlist
(the same file the egress proxy enforces, mounted read-only into the api). Shown to
the reasoner, coder and tools specialist so they only plan tools that will work."""

import re

__all__ = ["allowed_sites", "allowed_sites_note"]

ALLOWLIST_PATH = "/srv/egress_allowlist"


def allowed_sites() -> list[str]:
    """The allowlist's regex lines turned back into readable host names."""
    try:
        with open(ALLOWLIST_PATH, encoding="utf-8") as f:
            lines = [line.strip() for line in f if line.strip() and not line.startswith("#")]
    except OSError:
        return []
    sites = []
    for line in lines:
        host = re.sub(r"^\^|\$$", "", line).replace(r"(^|\.)", "").replace("\\.", ".")
        if host not in ("ollama", "api.anthropic.com"):   # used by the model itself, not by tools
            sites.append(host)
    return sites


def allowed_sites_note() -> str:
    sites = allowed_sites()
    if not sites:
        return ""
    return ("When the agent runs, its tools can ONLY reach these sites (and their subdomains): "
            + ", ".join(sites) + ". Every other site is blocked, so don't plan or write tools for them.")
