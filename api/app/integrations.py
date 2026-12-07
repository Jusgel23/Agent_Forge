"""Reach: keys for agents, places to send results, and publishing agents.

Keys (vault): API keys and passwords, encrypted at rest with a key kept in the uploads volume
(UPLOADS_DIR/.vault/key, created on first use). Values are never sent back to the UI. An agent
gets only the keys its code mentions by name (os.environ["SPORTS_API_KEY"]), as environment
variables in the sandbox. The planner and coder are told which key names exist (not the values).

Destinations: a Slack incoming webhook, any webhook URL, or email over SMTP. Each agent can send
its report-card updates, routine reports and webhook-triggered answers to chosen destinations.
Deliveries are logged (files.deliveries); a failure raises an alert.

Publishing: a share link (a minimal public chat page), a private API key for
POST /v1/agents/{id}/ask (stored hashed; shown once), and a webhook trigger URL
(POST /hooks/{token}) that runs the agent and delivers the result.
"""

import asyncio
import base64
import datetime
import hashlib
import json
import os
import re
import secrets as pysecrets
import smtplib
import ssl
from email.message import EmailMessage

import httpx
from cryptography.fernet import Fernet
from psycopg.rows import *
from psycopg.types.json import *

from app.agentcfg import *
from app.db import *
from app.files import UPLOADS_DIR

__all__ = ["SECRET_NAME", "set_secret", "list_secrets", "delete_secret", "secrets_for_code", "keys_note",
           "add_destination", "list_destinations", "delete_destination", "deliver", "test_destination",
           "publish_state", "set_share", "new_api_key", "revoke_api_key", "set_webhook", "agent_for_share",
           "agent_for_api_key", "agent_for_webhook", "recent_deliveries"]

SECRET_NAME = re.compile(r"^[A-Z][A-Z0-9_]{1,63}$")
RESERVED = {"ANTHROPIC_API_KEY", "AGENT_MODEL", "PATH", "HOME", "HTTP_PROXY", "HTTPS_PROXY", "AGENT_FILES_DIR",
            "AGENT_OUTPUT_DIR", "AGENT_PROGRESS_FILE", "MPLCONFIGDIR", "MPLBACKEND"}
_known_names: set = set()   # cached secret names, for keys_note() in prompts (sync)


# ---------- encryption ----------

def _fernet() -> Fernet:
    folder = os.path.join(UPLOADS_DIR, ".vault")
    path = os.path.join(folder, "key")
    if not os.path.exists(path):
        os.makedirs(folder, exist_ok=True)
        with open(path, "wb") as fh:
            fh.write(Fernet.generate_key())
        os.chmod(path, 0o600)
    with open(path, "rb") as fh:
        return Fernet(fh.read().strip())


def _enc(value: str) -> bytes:
    return _fernet().encrypt(value.encode())


def _dec(blob) -> str:
    return _fernet().decrypt(bytes(blob)).decode()


# ---------- keys ----------

async def set_secret(name: str, value: str) -> dict:
    name = name.strip().upper()
    if not SECRET_NAME.match(name) or name in RESERVED:
        raise ValueError("use a name like SPORTS_API_KEY (capital letters, digits and _; not a reserved name)")
    if not value or len(value) > 10_000:
        raise ValueError("the value is empty or too long")
    async with pool.connection() as conn:
        await conn.execute(
            """INSERT INTO files.secrets (name, value_enc, last4) VALUES (%s, %s, %s)
               ON CONFLICT (name) DO UPDATE SET value_enc = EXCLUDED.value_enc, last4 = EXCLUDED.last4, updated_at = now()""",
            (name, _enc(value), value[-4:] if len(value) >= 8 else None))
    _known_names.add(name)
    return {"name": name}


async def list_secrets() -> list[dict]:
    """Names only (and the last 4 characters of long values), plus which agents use each."""
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT name, last4, created_at, updated_at FROM files.secrets ORDER BY name")
        rows = await cursor.fetchall()
        await cursor.execute("SELECT run_id::text, code FROM logs.runs WHERE code IS NOT NULL AND deleted_at IS NULL")
        codes = await cursor.fetchall()
    _known_names.clear()
    _known_names.update(r["name"] for r in rows)
    for r in rows:
        r["used_by"] = [c["run_id"] for c in codes if re.search(rf"\b{re.escape(r['name'])}\b", c["code"] or "")]
    return rows


async def delete_secret(name: str) -> bool:
    async with pool.connection() as conn:
        cursor = await conn.execute("DELETE FROM files.secrets WHERE name = %s", (name,))
    _known_names.discard(name)
    return cursor.rowcount > 0


async def secrets_for_code(code: str) -> dict:
    """The keys this code mentions by name, decrypted, for the sandbox run's environment."""
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT name, value_enc FROM files.secrets")
        rows = await cursor.fetchall()
    return {r["name"]: _dec(r["value_enc"]) for r in rows if re.search(rf"\b{re.escape(r['name'])}\b", code or "")}


def keys_note() -> str:
    """For the planner and coder: which key names exist (never the values)."""
    if not _known_names:
        return ""
    names = ", ".join(sorted(_known_names))
    return (f"The user stored these API keys: {names}. An agent may use one by reading "
            f'os.environ["NAME"] (exactly that name) and sending it as the API requires. Only use a key when '
            "the request needs that service; never print or return a key.")


# ---------- destinations ----------

def _summary(kind: str, config: dict) -> str:
    if kind == "email":
        return f"to {config.get('to')}"
    url = config.get("url", "")
    host = re.sub(r"^https?://", "", url).split("/")[0]
    return f"{host}/…{url[-4:]}" if url else ""


async def add_destination(kind: str, name: str, config: dict) -> dict:
    if kind not in ("slack", "webhook", "email"):
        raise ValueError("kind must be slack, webhook or email")
    if kind in ("slack", "webhook"):
        url = (config.get("url") or "").strip()
        if not re.match(r"^https://[^\s/]+\.[^\s/]+/", url):
            raise ValueError("give the full https:// URL")
        config = {"url": url}
    else:
        needed = ("host", "port", "username", "password", "from", "to")
        missing = [k for k in needed if not str(config.get(k) or "").strip()]
        if missing:
            raise ValueError(f"email needs: {', '.join(missing)}")
        config = {k: str(config[k]).strip() for k in needed}
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            "INSERT INTO files.destinations (kind, name, config_enc, summary) VALUES (%s, %s, %s, %s) RETURNING id, kind, name, summary",
            (kind, name.strip()[:80] or kind, _enc(json.dumps(config)), _summary(kind, config)))
        return await cursor.fetchone()


async def list_destinations() -> list[dict]:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT id, kind, name, summary, created_at FROM files.destinations ORDER BY id")
        return await cursor.fetchall()


async def delete_destination(dest_id: int) -> bool:
    async with pool.connection() as conn:
        cursor = await conn.execute("DELETE FROM files.destinations WHERE id = %s", (dest_id,))
        return cursor.rowcount > 0


def _send_email(config: dict, subject: str, text: str, attachments: list | None = None) -> None:
    msg = EmailMessage()
    msg["Subject"], msg["From"], msg["To"] = subject, config["from"], config["to"]
    msg.set_content(text)
    for att in attachments or []:   # files the agent made (spreadsheets, PDFs, charts)
        maintype, _, subtype = att["mime"].partition("/")
        msg.add_attachment(att["data"], maintype=maintype or "application", subtype=subtype or "octet-stream",
                           filename=att["name"])
    port = int(config["port"])
    if port == 465:
        with smtplib.SMTP_SSL(config["host"], port, context=ssl.create_default_context(), timeout=30) as smtp:
            smtp.login(config["username"], config["password"])
            smtp.send_message(msg)
    else:
        with smtplib.SMTP(config["host"], port, timeout=30) as smtp:
            smtp.starttls(context=ssl.create_default_context())
            smtp.login(config["username"], config["password"])
            smtp.send_message(msg)


async def _attachments(outputs: list | None) -> list[dict]:
    """The agent's output files, for email attachments (up to 20 MB in total)."""
    if not outputs:
        return []
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT name, mime, data FROM files.outputs WHERE id = ANY(%s::uuid[])",
                             ([o["id"] for o in outputs],))
        rows = await cursor.fetchall()
    out, total = [], 0
    for r in rows:
        total += len(r["data"])
        if total > 20_000_000:
            break
        out.append({"name": r["name"], "mime": r["mime"], "data": bytes(r["data"])})
    return out


async def _send(dest: dict, title: str, text: str, payload: dict, outputs: list | None = None) -> None:
    config = json.loads(_dec(dest["config_enc"]))
    if dest["kind"] == "email":
        await asyncio.to_thread(_send_email, config, title, text, await _attachments(outputs))
        return
    if outputs:
        text += "\n\nFiles: " + ", ".join(o["name"] for o in outputs)
    body = ({"text": f"*{title}*\n\n{text[:35000]}"} if dest["kind"] == "slack"
            else {"title": title, "text": text, "files": [{"name": o["name"], "path": f"/api/outputs/{o['id']}"}
                                                          for o in outputs or []], **payload})
    async with httpx.AsyncClient(timeout=20) as client:
        response = await client.post(config["url"], json=body)
        response.raise_for_status()


async def deliver(run_id, event: str, title: str, text: str, payload: dict | None = None,
                  only: list[int] | None = None, outputs: list | None = None) -> list[dict]:
    """Send a result to the agent's destinations for this event (or to `only`). Logged; failures alert."""
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        if only is None:
            await cursor.execute("SELECT deliver FROM files.agent_settings WHERE run_id = %s", (run_id,))
            row = await cursor.fetchone()
            config = (row or {}).get("deliver") or {}
            if event not in (config.get("on") or []):
                return []
            only = config.get("destinations") or []
        if not only:
            return []
        await cursor.execute("SELECT id, kind, name, config_enc FROM files.destinations WHERE id = ANY(%s)", (only,))
        dests = await cursor.fetchall()
    results = []
    for dest in dests:
        try:
            await _send(dest, title, text, {"agent_id": str(run_id), "event": event, **(payload or {})}, outputs)
            status, error = "sent", None
        except Exception as exc:
            status, error = "failed", str(exc)[:500]
            await add_alert(run_id, "delivery_failed", f"Couldn't send to {dest['name']}", error)
        async with pool.connection() as conn:
            await conn.execute("INSERT INTO files.deliveries (run_id, destination_id, event, status, error) VALUES (%s, %s, %s, %s, %s)",
                               (run_id, dest["id"], event, status, error))
        results.append({"destination": dest["name"], "status": status, "error": error})
    return results


async def test_destination(dest_id: int) -> dict:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT id, kind, name, config_enc FROM files.destinations WHERE id = %s", (dest_id,))
        dest = await cursor.fetchone()
    if dest is None:
        raise ValueError("destination not found")
    try:
        await _send(dest, "Agent Forge test", "This is a test message from Agent Forge. It works!", {"event": "test"})
        return {"status": "sent"}
    except Exception as exc:
        return {"status": "failed", "error": str(exc)[:500]}


async def recent_deliveries(run_id, limit: int = 10) -> list[dict]:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT d.event, d.status, d.error, d.created_at, x.name AS destination
               FROM files.deliveries d LEFT JOIN files.destinations x ON x.id = d.destination_id
               WHERE d.run_id = %s ORDER BY d.id DESC LIMIT %s""", (run_id, limit))
        return await cursor.fetchall()


# ---------- publishing ----------

def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


async def publish_state(run_id) -> dict:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT share_token, share_enabled, api_key_last4, webhook_token, webhook_enabled
               FROM files.publish WHERE run_id = %s""", (run_id,))
        row = await cursor.fetchone() or {}
    return {"share_enabled": bool(row.get("share_enabled")),
            "share_token": row.get("share_token") if row.get("share_enabled") else None,
            "api_key_last4": row.get("api_key_last4"),
            "webhook_enabled": bool(row.get("webhook_enabled")),
            "webhook_token": row.get("webhook_token") if row.get("webhook_enabled") else None}


async def _ensure_row(conn, run_id) -> None:
    await conn.execute("INSERT INTO files.publish (run_id) VALUES (%s) ON CONFLICT DO NOTHING", (run_id,))


async def set_share(run_id, enabled: bool) -> dict:
    async with pool.connection() as conn:
        await _ensure_row(conn, run_id)
        await conn.execute(
            """UPDATE files.publish SET share_enabled = %s, updated_at = now(),
                      share_token = CASE WHEN %s AND share_token IS NULL THEN %s ELSE share_token END
               WHERE run_id = %s""", (enabled, enabled, pysecrets.token_urlsafe(16), run_id))
    return await publish_state(run_id)


async def new_api_key(run_id) -> str:
    """A new private API key for this agent (replaces any old one). Returned once, stored hashed."""
    key = "afk_" + pysecrets.token_urlsafe(30)
    async with pool.connection() as conn:
        await _ensure_row(conn, run_id)
        await conn.execute("UPDATE files.publish SET api_key_hash = %s, api_key_last4 = %s, updated_at = now() WHERE run_id = %s",
                           (_hash(key), key[-4:], run_id))
    return key


async def revoke_api_key(run_id) -> None:
    async with pool.connection() as conn:
        await conn.execute("UPDATE files.publish SET api_key_hash = NULL, api_key_last4 = NULL, updated_at = now() WHERE run_id = %s",
                           (run_id,))


async def set_webhook(run_id, enabled: bool, rotate: bool = False) -> dict:
    async with pool.connection() as conn:
        await _ensure_row(conn, run_id)
        await conn.execute(
            """UPDATE files.publish SET webhook_enabled = %s, updated_at = now(),
                      webhook_token = CASE WHEN (%s AND webhook_token IS NULL) OR %s THEN %s ELSE webhook_token END
               WHERE run_id = %s""", (enabled, enabled, rotate, pysecrets.token_urlsafe(24), run_id))
    return await publish_state(run_id)


async def _lookup(sql: str, value: str):
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(sql, (value,))
        row = await cursor.fetchone()
    return row["run_id"] if row else None


async def agent_for_share(token: str):
    return await _lookup("SELECT run_id FROM files.publish WHERE share_enabled AND share_token = %s", token)


async def agent_for_api_key(key: str):
    return await _lookup("SELECT run_id FROM files.publish WHERE api_key_hash = %s", _hash(key))


async def agent_for_webhook(token: str):
    return await _lookup("SELECT run_id FROM files.publish WHERE webhook_enabled AND webhook_token = %s", token)
