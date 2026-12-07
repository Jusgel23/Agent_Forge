"""Accounts and login.

Agent Forge stays open (no login) until the first account is created; that account is an admin.
From then on, requests that come through the web UI (nginx marks them with X-Forge-Via: ui)
need a session cookie. Internal callers on the Docker network (the MCP server, the egress
proxy) don't go through nginx, so they keep working; when deploying, publish only the ui port.

Roles:
  admin   everything, including managing people
  member  build, change and use agents
  viewer  use agents (ask, refresh, rate) but not build, change or delete them

Passwords are hashed with scrypt; sessions are random tokens stored as SHA-256 hashes.
"""

import datetime
import hashlib
import hmac
import re
import secrets
import uuid

from psycopg.rows import *

from app.db import *

__all__ = ["SESSION_COOKIE", "SESSION_DAYS", "ROLES", "users_exist", "create_user", "list_users", "update_user",
           "delete_user", "check_login", "new_session", "end_session", "session_user", "set_password",
           "allowed_for_role", "PUBLIC_PREFIXES"]

SESSION_COOKIE = "forge_session"
SESSION_DAYS = 30
ROLES = ("admin", "member", "viewer")
PUBLIC_PREFIXES = ("/health", "/auth/status", "/auth/login", "/auth/setup", "/public/", "/v1/", "/hooks/",
                   "/internal/", "/outputs/", "/docs", "/openapi.json")
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


# ---------- passwords ----------

def _hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${digest.hex()}"


def _verify(password: str, stored: str) -> bool:
    try:
        _, salt, digest = stored.split("$")
        test = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=2 ** 14, r=8, p=1, dklen=32)
        return hmac.compare_digest(test.hex(), digest)
    except Exception:
        return False


def _check_password(password: str) -> None:
    if len(password or "") < 10:
        raise ValueError("use a password of at least 10 characters")


# ---------- users ----------

async def users_exist() -> bool:
    """Checked on every browser request (cheap), so removing all accounts reopens the app at once."""
    async with pool.connection() as conn:
        cursor = await conn.execute("SELECT EXISTS (SELECT 1 FROM auth.users)")
        return (await cursor.fetchone())[0]


async def create_user(email: str, name: str, password: str, role: str = "member") -> dict:
    email = (email or "").strip().lower()
    if not EMAIL.match(email):
        raise ValueError("enter a valid email address")
    if role not in ROLES:
        raise ValueError("role must be admin, member or viewer")
    _check_password(password)
    user_id = uuid.uuid4()
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        try:
            await cursor.execute(
                """INSERT INTO auth.users (id, email, name, role, password_hash) VALUES (%s, %s, %s, %s, %s)
                   RETURNING id::text, email, name, role, created_at""",
                (user_id, email, (name or "").strip()[:80] or email.split("@")[0], role, _hash_password(password)))
        except Exception as exc:
            if "unique" in str(exc).lower():
                raise ValueError("there's already an account with that email")
            raise
        user = await cursor.fetchone()
    return user


async def list_users() -> list[dict]:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT id::text, email, name, role, created_at, last_login FROM auth.users ORDER BY created_at")
        return await cursor.fetchall()


async def _admin_count(conn) -> int:
    cursor = await conn.execute("SELECT count(*) FROM auth.users WHERE role = 'admin'")
    return (await cursor.fetchone())[0]


async def update_user(user_id, name: str | None = None, role: str | None = None) -> dict:
    if role is not None and role not in ROLES:
        raise ValueError("role must be admin, member or viewer")
    async with pool.connection() as conn:
        if role is not None and role != "admin":
            cursor = await conn.execute("SELECT role FROM auth.users WHERE id = %s", (user_id,))
            row = await cursor.fetchone()
            if row and row[0] == "admin" and await _admin_count(conn) <= 1:
                raise ValueError("keep at least one admin")
        if name is not None:
            await conn.execute("UPDATE auth.users SET name = %s WHERE id = %s", (name.strip()[:80], user_id))
        if role is not None:
            await conn.execute("UPDATE auth.users SET role = %s WHERE id = %s", (role, user_id))
            await conn.execute("DELETE FROM auth.sessions WHERE user_id = %s", (user_id,))   # re-login with the new role
    return next((u for u in await list_users() if u["id"] == str(user_id)), None)


async def delete_user(user_id) -> bool:
    async with pool.connection() as conn:
        cursor = await conn.execute("SELECT role FROM auth.users WHERE id = %s", (user_id,))
        row = await cursor.fetchone()
        if row is None:
            return False
        if row[0] == "admin" and await _admin_count(conn) <= 1:
            raise ValueError("keep at least one admin")
        await conn.execute("DELETE FROM auth.users WHERE id = %s", (user_id,))
    return True


async def set_password(user_id, current: str | None, new: str, by_admin: bool = False) -> None:
    _check_password(new)
    async with pool.connection() as conn:
        cursor = await conn.execute("SELECT password_hash FROM auth.users WHERE id = %s", (user_id,))
        row = await cursor.fetchone()
        if row is None:
            raise ValueError("account not found")
        if not by_admin and not _verify(current or "", row[0]):
            raise ValueError("your current password isn't right")
        await conn.execute("UPDATE auth.users SET password_hash = %s WHERE id = %s", (_hash_password(new), user_id))
        await conn.execute("DELETE FROM auth.sessions WHERE user_id = %s", (user_id,))


async def check_login(email: str, password: str) -> dict | None:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT id::text, email, name, role, password_hash FROM auth.users WHERE email = %s",
                             ((email or "").strip().lower(),))
        user = await cursor.fetchone()
        if user is None or not _verify(password or "", user["password_hash"]):
            _verify(password or "", "scrypt$00$00")   # similar timing whether or not the email exists
            return None
        await conn.execute("UPDATE auth.users SET last_login = now() WHERE id = %s", (user["id"],))
    user.pop("password_hash")
    return user


# ---------- sessions ----------

def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def new_session(user_id) -> str:
    token = secrets.token_urlsafe(32)
    expires = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=SESSION_DAYS)
    async with pool.connection() as conn:
        await conn.execute("INSERT INTO auth.sessions (token_hash, user_id, expires_at) VALUES (%s, %s, %s)",
                           (_token_hash(token), user_id, expires))
        await conn.execute("DELETE FROM auth.sessions WHERE expires_at < now()")
    return token


async def end_session(token: str) -> None:
    async with pool.connection() as conn:
        await conn.execute("DELETE FROM auth.sessions WHERE token_hash = %s", (_token_hash(token),))


async def session_user(token: str | None) -> dict | None:
    if not token:
        return None
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT u.id::text, u.email, u.name, u.role FROM auth.sessions s JOIN auth.users u ON u.id = s.user_id
               WHERE s.token_hash = %s AND s.expires_at > now()""", (_token_hash(token),))
        return await cursor.fetchone()


# ---------- roles ----------

VIEWER_POSTS = (r"^/runs/[^/]+/(chat|chat/new|chat/\d+/pin|report|ratings|ask|stop)$", r"^/alerts/read$",
                r"^/auth/(logout|password)$", r"^/assistant(/stream)?$")


def allowed_for_role(role: str, method: str, path: str) -> bool:
    """Admins can do everything; members everything except managing people; viewers can read
    and use agents, but not build, change or delete them."""
    if role == "admin":
        return True
    if path.startswith("/users"):
        return False
    if role == "member" or method in ("GET", "HEAD", "OPTIONS"):
        return True
    return method == "POST" and any(re.match(p, path) for p in VIEWER_POSTS)
