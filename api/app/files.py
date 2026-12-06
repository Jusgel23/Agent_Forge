"""Uploaded documents: store them, profile them, and hand them to builds and runs.

Files live in the api's uploads volume (UPLOADS_DIR/<file_id>/<filename>); metadata and a
profile live in Postgres (files.uploads). The profile is what the planner and coder see:
  csv / xlsx: sheets, columns with types, row counts, a few sample rows
  pdf:        page count and the opening text
Only the profile goes into prompts. The sandbox gets the actual files (copied into its
temp folder) when it checks or runs an agent; generated code finds them in AGENT_FILES_DIR.
"""

import base64
import hashlib
import io
import os
import re
import uuid

from psycopg.rows import *
from psycopg.types.json import *

from app.db import *

__all__ = ["ALLOWED_KINDS", "MAX_FILE_BYTES", "save_upload", "replace_file", "add_files", "reads_all_files", "compare_profiles", "get_files",
           "attach_files", "run_files", "files_payload", "files_text", "file_path"]

UPLOADS_DIR = os.getenv("UPLOADS_DIR", "/srv/uploads")
ALLOWED_KINDS = {"pdf", "csv", "xlsx"}
MAX_FILE_BYTES = 20 * 1024 * 1024   # 20 MB per file
SAMPLE_ROWS = 5
PDF_PREVIEW_CHARS = 1500


def _safe_name(name: str) -> str:
    name = os.path.basename(name or "file").strip()
    name = re.sub(r"[^A-Za-z0-9._ -]+", "_", name)[:120]
    return name or "file"


def file_path(file_id, filename: str) -> str:
    return os.path.join(UPLOADS_DIR, str(file_id), filename)


# ---------- profiling ----------

def _table_profile(frame, max_cols: int = 40) -> dict:
    columns = []
    for col in list(frame.columns)[:max_cols]:
        series = frame[col]
        kind = str(series.dtype)
        kind = ("number" if kind.startswith(("int", "float", "Int", "Float")) else
                "date" if "datetime" in kind else "true/false" if kind == "bool" else "text")
        columns.append({"name": str(col), "type": kind, "empty": int(series.isna().sum())})
    sample = frame.head(SAMPLE_ROWS).astype(object).where(frame.head(SAMPLE_ROWS).notna(), None)
    return {"rows": int(len(frame)), "columns": columns,
            "sample_rows": [{str(k): (str(v) if v is not None else None) for k, v in row.items()}
                            for row in sample.to_dict(orient="records")]}


def profile(kind: str, data: bytes) -> dict:
    """What a planner needs to know about a file, without the whole file."""
    import pandas as pd   # imported here: only needed when profiling
    if kind == "csv":
        frame = pd.read_csv(io.BytesIO(data), sep=None, engine="python")   # sniffs , ; tab
        return {"kind": "csv", **_table_profile(frame)}
    if kind == "xlsx":
        sheets = pd.read_excel(io.BytesIO(data), sheet_name=None, engine="openpyxl")
        return {"kind": "xlsx", "sheets": [{"name": name, **_table_profile(frame)}
                                           for name, frame in list(sheets.items())[:10]]}
    if kind == "pdf":
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(data))
        text = ""
        for page in reader.pages[:5]:
            text += (page.extract_text() or "") + "\n"
            if len(text) > PDF_PREVIEW_CHARS:
                break
        text = re.sub(r"\s+\n", "\n", text).strip()
        return {"kind": "pdf", "pages": len(reader.pages), "opening_text": text[:PDF_PREVIEW_CHARS],
                "has_text": bool(text)}
    raise ValueError(f"unsupported file type: {kind}")


# ---------- storing ----------

async def save_upload(filename: str, data: bytes) -> dict:
    """Validate, store and profile one uploaded file. Raises ValueError with a friendly message."""
    name = _safe_name(filename)
    kind = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if kind not in ALLOWED_KINDS:
        raise ValueError(f"{name}: only PDF, CSV and XLSX files are supported")
    if len(data) > MAX_FILE_BYTES:
        raise ValueError(f"{name}: files can be up to {MAX_FILE_BYTES // (1024 * 1024)} MB")
    if not data:
        raise ValueError(f"{name}: the file is empty")
    try:
        prof = profile(kind, data)
    except Exception as exc:
        raise ValueError(f"{name}: couldn't read it as {kind.upper()} ({exc})") from exc
    file_id = uuid.uuid4()
    path = file_path(file_id, name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)
    async with pool.connection() as conn:
        await conn.execute(
            """INSERT INTO files.uploads (file_id, filename, kind, size_bytes, sha256, profile)
               VALUES (%s, %s, %s, %s, %s, %s)""",
            (file_id, name, kind, len(data), hashlib.sha256(data).hexdigest(), Jsonb(prof)))
    return {"file_id": str(file_id), "filename": name, "kind": kind, "size_bytes": len(data), "profile": prof}


async def get_files(file_ids: list) -> list[dict]:
    if not file_ids:
        return []
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT file_id::text, filename, kind, size_bytes, profile FROM files.uploads
               WHERE file_id = ANY(%s::uuid[]) ORDER BY created_at""", ([str(i) for i in file_ids],))
        return await cursor.fetchall()


async def attach_files(run_id, file_ids: list) -> None:
    async with pool.connection() as conn:
        for file_id in file_ids:
            await conn.execute("INSERT INTO files.run_files (run_id, file_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                               (run_id, file_id))


async def run_files(run_id) -> list[dict]:
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT u.file_id::text, u.filename, u.kind, u.size_bytes, u.profile
               FROM files.run_files r JOIN files.uploads u USING (file_id)
               WHERE r.run_id = %s ORDER BY u.created_at""", (run_id,))
        return await cursor.fetchall()


def files_payload(files: list[dict]) -> list[dict]:
    """The files' bytes, for the sandbox (it writes them into AGENT_FILES_DIR)."""
    out = []
    for f in files:
        with open(file_path(f["file_id"], f["filename"]), "rb") as fh:
            out.append({"name": f["filename"], "data_b64": base64.b64encode(fh.read()).decode()})
    return out


def files_text(files: list[dict]) -> str:
    """The files as the planner and coder see them."""
    if not files:
        return ""
    lines = ["The user attached these files. At run time they are in the folder given by the "
             "AGENT_FILES_DIR environment variable (default ./data). More files with the same layout "
             "may be added to that folder later. Build the agent around their real contents:"]
    for f in files:
        p = f.get("profile") or {}
        size_kb = max(1, f["size_bytes"] // 1024)
        if f["kind"] == "pdf":
            lines.append(f"- {f['filename']} (PDF, {p.get('pages')} pages, {size_kb} KB). Opening text:\n"
                         f"  {(p.get('opening_text') or '(no extractable text; it may be a scanned image)')[:1200]}")
        else:
            tables = p.get("sheets") or [{"name": None, **p}]
            for t in tables:
                where = f"{f['filename']}" + (f", sheet '{t['name']}'" if t.get("name") else "")
                cols = ", ".join(f"{c['name']} ({c['type']})" for c in t.get("columns", []))
                lines.append(f"- {where} ({f['kind'].upper()}, {t.get('rows')} rows). Columns: {cols}.")
                for row in t.get("sample_rows", [])[:3]:
                    lines.append(f"    sample: {row}")
    return "\n".join(lines)


# ---------- new versions ----------

def _tables(profile: dict) -> dict:
    """{sheet name (or "" for a CSV): {"rows": n, "columns": [names]}}"""
    if profile.get("kind") == "xlsx":
        return {t["name"]: {"rows": t.get("rows"), "columns": [c["name"] for c in t.get("columns", [])]}
                for t in profile.get("sheets", [])}
    return {"": {"rows": profile.get("rows"), "columns": [c["name"] for c in profile.get("columns", [])]}}


def compare_profiles(old: dict, new: dict) -> dict:
    """What changed between two versions of a file. Additions are fine; anything the agent may
    rely on that disappeared is a warning."""
    changes, warnings = [], []
    if old.get("kind") == "pdf":
        if old.get("pages") != new.get("pages"):
            changes.append(f"{old.get('pages')} -> {new.get('pages')} pages")
        if not new.get("has_text", True):
            warnings.append("no readable text found in the new version")
        return {"changes": changes, "warnings": warnings}
    old_t, new_t = _tables(old), _tables(new)
    for sheet, before in old_t.items():
        label = f"sheet '{sheet}': " if sheet else ""
        after = new_t.get(sheet)
        if after is None:
            warnings.append(f"sheet '{sheet}' is missing")
            continue
        added = [c for c in after["columns"] if c not in before["columns"]]
        missing = [c for c in before["columns"] if c not in after["columns"]]
        if added:
            changes.append(f"{label}added column{'s' if len(added) > 1 else ''} {', '.join(added)}")
        if missing:
            warnings.append(f"{label}missing column{'s' if len(missing) > 1 else ''} {', '.join(missing)}")
        if before["rows"] != after["rows"]:
            changes.append(f"{label}{before['rows']} -> {after['rows']} rows")
    for sheet in new_t:
        if sheet not in old_t:
            changes.append(f"new sheet '{sheet}'")
    return {"changes": changes, "warnings": warnings}


async def replace_file(run_id, old_file_id, uploaded_name: str, data: bytes) -> dict:
    """Store a new version of one of a build's files. It is saved under the original file name,
    because that's the name the agent's code opens. Returns the new file and what changed.
    Raises ValueError with a friendly message (wrong type, too big, unreadable, not this build's)."""
    current = {f["file_id"]: f for f in await run_files(run_id)}
    old = current.get(str(old_file_id))
    if old is None:
        raise ValueError("that file isn't attached to this build")
    new_kind = _safe_name(uploaded_name).rsplit(".", 1)[-1].lower()
    if new_kind != old["kind"]:
        raise ValueError(f"the new version must also be a {old['kind'].upper()} file")
    saved = await save_upload(old["filename"], data)   # validates, profiles, stores under the original name
    diff = compare_profiles(old.get("profile") or {}, saved["profile"])
    async with pool.connection() as conn:
        await conn.execute("UPDATE files.uploads SET replaces = %s, uploaded_as = %s WHERE file_id = %s",
                           (old["file_id"], _safe_name(uploaded_name), saved["file_id"]))
        await conn.execute("DELETE FROM files.run_files WHERE run_id = %s AND file_id = %s", (run_id, old["file_id"]))
        await conn.execute("INSERT INTO files.run_files (run_id, file_id) VALUES (%s, %s)", (run_id, saved["file_id"]))
    return {**saved, "uploaded_as": _safe_name(uploaded_name), "replaced": old["file_id"], **diff}


# ---------- adding more files ----------

def _layout(profile: dict) -> set:
    """The column names of every table in a file (empty for PDFs)."""
    return {c for t in _tables(profile).values() for c in t["columns"]} if profile.get("kind") != "pdf" else set()


def reads_all_files(code: str) -> bool:
    """Does the agent's code look in the whole folder (so added files are picked up), rather
    than opening fixed file names only?"""
    return bool(re.search(r"\.(r?glob|iterdir)\(|os\.listdir\(|glob\.glob\(", code or ""))


async def add_files(run_id, uploads: list[tuple[str, bytes]], code: str | None) -> dict:
    """Attach more files to a build (e.g. next month's CSV). Each is profiled and compared with
    the files already there: same layout (same columns) or a new layout. If the agent's code only
    opens fixed file names, says so and suggests feedback that makes it read every file."""
    existing = await run_files(run_id)
    names = {f["filename"] for f in existing}
    added, errors = [], []
    for name, data in uploads:
        if _safe_name(name) in names:
            errors.append(f"{_safe_name(name)}: a file with this name is already attached; use Upload new version to replace it")
            continue
        try:
            saved = await save_upload(name, data)
        except ValueError as exc:
            errors.append(str(exc))
            continue
        layout = _layout(saved["profile"])
        match = next((f["filename"] for f in existing if f["kind"] == saved["kind"] and layout
                      and _layout(f.get("profile") or {}) == layout), None)
        if not match and saved["kind"] == "pdf":
            match = next((f["filename"] for f in existing if f["kind"] == "pdf"), None)
        saved["same_layout_as"] = match
        names.add(saved["filename"])
        added.append(saved)
    if added:
        await attach_files(run_id, [f["file_id"] for f in added])
    warnings, suggested = [], None
    if added and code and not reads_all_files(code):
        warnings.append("This agent only opens the files it was built with, so it won't read the new ones yet.")
        suggested = ("Read every file in the AGENT_FILES_DIR folder, not just fixed file names: combine all "
                     "CSV/XLSX files that have the same columns (add a source_file column) and search all PDFs. "
                     f"New files: {', '.join(f['filename'] for f in added)}.")
    for f in added:
        if f["kind"] != "pdf" and not f["same_layout_as"]:
            warnings.append(f"{f['filename']} has different columns from the existing files; the agent may need changes to use it.")
    return {"files": added, "errors": errors, "warnings": warnings, "suggested_feedback": suggested}
