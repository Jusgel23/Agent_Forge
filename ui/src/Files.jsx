// Attached documents: upload state, the chip for each file, and its preview (columns and
// sample rows for spreadsheets, page count and opening text for PDFs).

import { useRef, useState } from "react";
import { AlertCircle, ChevronDown, FileSpreadsheet, FileText, Loader2, Paperclip, Sheet, X } from "lucide-react";
import { api } from "./api.js";

export const ACCEPT = ".pdf,.csv,.xlsx";
const MAX_BYTES = 20 * 1024 * 1024;
const KINDS = { pdf: "pdf", csv: "csv", xlsx: "xlsx" };

export const PRIVACY_NOTE =
  "Files stay on this computer. Only a short preview (columns and a few rows, or the opening text) is sent to Claude while planning; when the agent runs, the parts it reads are sent so it can answer.";

const kindOf = (name = "") => KINDS[name.split(".").pop().toLowerCase()] ?? null;

export function formatSize(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const ICONS = { pdf: FileText, csv: FileSpreadsheet, xlsx: Sheet };

// Attachments being added to a new build. Each file uploads on its own as soon as it is
// picked, so one bad file doesn't hold up the rest.
export function useAttachments() {
  const [items, setItems] = useState([]);
  const nextKey = useRef(0);
  const patch = (key, fields) => setItems((list) => list.map((it) => (it.key === key ? { ...it, ...fields } : it)));

  const add = (fileList) => {
    for (const f of Array.from(fileList ?? [])) {
      const key = nextKey.current++;
      const kind = kindOf(f.name);
      const base = { key, name: f.name, size: f.size, kind };
      if (!kind) {
        setItems((list) => [...list, { ...base, status: "error", error: "Only PDF, CSV and XLSX files are supported" }]);
        continue;
      }
      if (f.size > MAX_BYTES) {
        setItems((list) => [...list, { ...base, status: "error", error: "Larger than 20 MB" }]);
        continue;
      }
      setItems((list) => [...list, { ...base, status: "uploading" }]);
      api.uploadFiles([f])
        .then(({ files, errors }) => {
          if (files?.[0]) patch(key, { status: "ready", file: files[0] });
          else patch(key, { status: "error", error: cleanError(errors?.[0], f.name) });
        })
        .catch((e) => patch(key, { status: "error", error: cleanError(e.message, f.name) }));
    }
  };

  const remove = (key) => setItems((list) => list.filter((it) => it.key !== key));
  const clear = () => setItems([]);
  const ready = items.filter((it) => it.status === "ready").map((it) => it.file);
  const uploading = items.some((it) => it.status === "uploading");
  return { items, add, remove, clear, ready, uploading };
}

// "notes.txt: only PDF..." -> "Only PDF..." (the chip already shows the name)
function cleanError(message = "Upload failed", filename) {
  const text = message.startsWith(`${filename}:`) ? message.slice(filename.length + 1).trim() : message;
  return text.replace(/^\w/, (c) => c.toUpperCase());
}

// `accept` narrows the picker (a template that needs a spreadsheet); `highlight` draws a
// soft ring and a label so it's clear a file is needed.
export function AttachButton({ onFiles, disabled, accept = ACCEPT, highlight = null }) {
  const input = useRef(null);
  return (
    <>
      <button type="button" className={`attach-btn ${highlight ? "attention" : ""}`} onClick={() => input.current?.click()} disabled={disabled}
              title={highlight ?? "Attach PDF, CSV or XLSX files (up to 20 MB each)"}>
        <Paperclip />{highlight ?? "Attach files"}
      </button>
      <input ref={input} type="file" accept={accept} multiple hidden
             onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
    </>
  );
}

// One file: icon, name, size, and a preview that opens on click. `item` is an upload in
// progress (status uploading | error | ready) or, for a saved build, just { file }.
export function FileChip({ item, onRemove }) {
  const [open, setOpen] = useState(false);
  const file = item.file;
  const status = item.status ?? "ready";
  const kind = file?.kind ?? item.kind;
  const Icon = status === "error" ? AlertCircle : ICONS[kind] ?? FileText;
  const name = file?.filename ?? item.name;
  const size = file?.size_bytes ?? item.size;
  const canPreview = status === "ready" && file?.profile;

  return (
    <div className={`file-item ${status} ${open ? "open" : ""}`}>
      <div className="file-chip">
        <button type="button" className="file-main" onClick={() => canPreview && setOpen(!open)} disabled={!canPreview}
                aria-expanded={canPreview ? open : undefined} title={canPreview ? "Show preview" : name}>
          {status === "uploading" ? <Loader2 className="spin" /> : <Icon className={`file-icon kind-${kind}`} />}
          <span className="file-name">{name}</span>
          <span className="file-size">{status === "error" ? item.error : status === "uploading" ? "Uploading…" : formatSize(size)}</span>
          {canPreview && <ChevronDown className={`file-caret ${open ? "flip" : ""}`} />}
        </button>
        {onRemove && (
          <button type="button" className="file-remove" onClick={onRemove} aria-label={`Remove ${name}`} title="Remove"><X /></button>
        )}
      </div>
      {open && canPreview && <FilePreview profile={file.profile} />}
    </div>
  );
}

export function FileList({ items, onRemove }) {
  if (!items.length) return null;
  return (
    <div className="file-list">
      {items.map((it) => <FileChip key={it.key ?? it.file?.file_id} item={it} onRemove={onRemove && (() => onRemove(it.key))} />)}
    </div>
  );
}

export function FilePreview({ profile }) {
  if (profile.kind === "pdf") return <PdfPreview profile={profile} />;
  if (profile.kind === "xlsx") return <WorkbookPreview sheets={profile.sheets ?? []} />;
  return <TablePreview table={profile} />;
}

function PdfPreview({ profile }) {
  return (
    <div className="file-preview">
      <div className="preview-meta">{profile.pages} page{profile.pages === 1 ? "" : "s"}</div>
      {profile.has_text === false
        ? <p className="preview-warn">No readable text found; scanned PDFs aren't supported yet.</p>
        : profile.opening_text && <pre className="preview-text">{profile.opening_text}</pre>}
    </div>
  );
}

function WorkbookPreview({ sheets }) {
  const [active, setActive] = useState(0);
  const sheet = sheets[active];
  return (
    <div className="file-preview">
      {sheets.length > 1 && (
        <div className="sheet-tabs" role="tablist">
          {sheets.map((s, i) => (
            <button key={s.name} type="button" role="tab" aria-selected={i === active}
                    className={i === active ? "on" : ""} onClick={() => setActive(i)}>
              {s.name} <span className="faint">{s.rows}</span>
            </button>
          ))}
        </div>
      )}
      {sheet ? <TablePreview table={sheet} bare /> : <p className="muted small">This workbook has no sheets.</p>}
    </div>
  );
}

function TablePreview({ table, bare = false }) {
  const columns = table.columns ?? [];
  const rows = table.sample_rows ?? [];
  const body = (
    <>
      <div className="preview-meta">
        {table.rows != null && `${table.rows.toLocaleString()} rows · `}{columns.length} column{columns.length === 1 ? "" : "s"}
      </div>
      <div className="preview-columns">
        {columns.map((c) => (
          <span key={c.name} className="col-chip" title={c.empty ? `${c.empty} empty` : undefined}>
            {c.name}<span className="col-type">{c.type}</span>
          </span>
        ))}
      </div>
      {rows.length > 0 && (
        <div className="preview-table">
          <table>
            <thead><tr>{columns.map((c) => <th key={c.name} className={c.type === "number" ? "num" : ""}>{c.name}</th>)}</tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>{columns.map((c) => <td key={c.name} className={c.type === "number" ? "num" : ""}>{String(r[c.name] ?? "")}</td>)}</tr>
              ))}
            </tbody>
          </table>
          <div className="faint tiny">First {rows.length} row{rows.length === 1 ? "" : "s"}</div>
        </div>
      )}
    </>
  );
  return bare ? body : <div className="file-preview">{body}</div>;
}
