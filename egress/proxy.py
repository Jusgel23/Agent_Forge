"""Egress proxy: the sandbox's only way out when a built agent runs.

A request is forwarded only if its host is allowed for that run:
  - the default sites in /etc/egress/allowlist (regex lines: the Claude API, ...), or
  - the hosts written as URLs in that agent's own code. The api works these out when you
    click Run and registers them under a one-time token; the sandbox puts the token in
    the proxy URL (http://<token>:x@egress:8888), so it reaches us as the Basic
    Proxy-Authorization username. We look the token up at the api (cached briefly).

Internal names (no dot, IP addresses, localhost, Docker service names) are always refused,
whatever the lists say.

Handles HTTPS (CONNECT host:443) and plain HTTP (absolute-URI requests). Standard library only.
"""

import asyncio
import base64
import ipaddress
import json
import os
import re
import time
import urllib.request

PORT = 8888
API_URL = os.getenv("API_URL", "http://api:8000")
ALLOWLIST_PATH = os.getenv("ALLOWLIST_PATH", "/etc/egress/allowlist")
TOKEN_CACHE_S = 15
INTERNAL_NAMES = {"localhost", "db", "api", "ui", "mcp", "sandbox", "egress", "sandbox-gateway", "ingest"}

_token_cache: dict[str, tuple[float, set[str]]] = {}


def load_patterns() -> list[re.Pattern]:
    try:
        with open(ALLOWLIST_PATH, encoding="utf-8") as f:
            return [re.compile(line.strip()) for line in f if line.strip() and not line.startswith("#")]
    except OSError:
        return []


def is_internal(host: str) -> bool:
    host = host.lower().rstrip(".")
    if host in INTERNAL_NAMES or "." not in host or host.endswith((".local", ".internal", ".localhost")):
        return True
    try:
        ipaddress.ip_address(host.strip("[]"))
        return True   # no raw IPs at all
    except ValueError:
        return False


def run_hosts(token: str | None) -> set[str]:
    """Hosts registered for this run's token (empty if none or unknown)."""
    if not token:
        return set()
    cached = _token_cache.get(token)
    if cached and time.monotonic() - cached[0] < TOKEN_CACHE_S:
        return cached[1]
    try:
        with urllib.request.urlopen(f"{API_URL}/internal/egress/{token}", timeout=5) as response:
            hosts = set(json.load(response).get("hosts", []))
    except Exception:
        hosts = set()
    _token_cache[token] = (time.monotonic(), hosts)
    return hosts


def allowed(host: str, token: str | None) -> bool:
    host = host.lower().rstrip(".")
    if is_internal(host):
        return False
    if any(p.search(host) for p in load_patterns()):
        return True
    return host in run_hosts(token)


def token_from(headers: dict) -> str | None:
    value = headers.get("proxy-authorization", "")
    if not value.lower().startswith("basic "):
        return None
    try:
        return base64.b64decode(value[6:]).decode().split(":", 1)[0] or None
    except Exception:
        return None


async def pipe(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    try:
        while data := await reader.read(65536):
            writer.write(data)
            await writer.drain()
    except (ConnectionError, asyncio.IncompleteReadError):
        pass
    finally:
        writer.close()


async def refuse(writer, host: str, token: str | None) -> None:
    print(f"DENY  {host}  (run {(token or '-')[:8]})", flush=True)
    writer.write(b"HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n"
                 + f"Agent Forge egress: {host} is not allowed for this run\n".encode())
    await writer.drain()
    writer.close()


async def handle(client_reader: asyncio.StreamReader, client_writer: asyncio.StreamWriter) -> None:
    try:
        head = await asyncio.wait_for(client_reader.readuntil(b"\r\n\r\n"), timeout=30)
    except Exception:
        client_writer.close()
        return
    lines = head.decode("latin-1").split("\r\n")
    try:
        method, target, version = lines[0].split(" ", 2)
    except ValueError:
        client_writer.close()
        return
    headers = {k.strip().lower(): v.strip() for k, _, v in (l.partition(":") for l in lines[1:] if ":" in l)}
    token = token_from(headers)

    if method.upper() == "CONNECT":   # HTTPS: open a tunnel, the client does TLS through it
        host, _, port = target.rpartition(":")
        if port != "443" or not allowed(host, token):
            return await refuse(client_writer, host, token)
        try:
            server_reader, server_writer = await asyncio.wait_for(asyncio.open_connection(host, 443), timeout=20)
        except Exception:
            client_writer.write(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")
            client_writer.close()
            return
        print(f"ALLOW {host}:443  (run {(token or '-')[:8]})", flush=True)
        client_writer.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
        await client_writer.drain()
    else:                             # plain HTTP: forward one request
        match = re.match(r"http://([^/:]+)(?::(\d+))?(/.*)?$", target)
        if not match:
            return await refuse(client_writer, target[:60], token)
        host, port, path = match.group(1), int(match.group(2) or 80), match.group(3) or "/"
        if port not in (80, 8080) or not allowed(host, token):
            return await refuse(client_writer, host, token)
        try:
            server_reader, server_writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=20)
        except Exception:
            client_writer.write(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")
            client_writer.close()
            return
        print(f"ALLOW {host}:{port}  (run {(token or '-')[:8]})", flush=True)
        kept = [l for l in lines[1:] if l and not l.lower().startswith(("proxy-", "connection:"))]
        server_writer.write((f"{method} {path} {version}\r\n" + "\r\n".join(kept)
                             + "\r\nConnection: close\r\n\r\n").encode("latin-1"))
        await server_writer.drain()

    await asyncio.gather(pipe(client_reader, server_writer), pipe(server_reader, client_writer))


async def main() -> None:
    server = await asyncio.start_server(handle, "0.0.0.0", PORT)
    print(f"egress proxy on :{PORT}; default sites from {ALLOWLIST_PATH}; run sites from {API_URL}", flush=True)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
