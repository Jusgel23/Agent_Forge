// "Versions": every version of the agent's code, newest first. View or diff any version,
// bring an old one back (as a new version), or ask 2-3 versions the same question.

import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { diffLines } from "diff";
import { Check, Code2, GitCompare, History, Loader2, MessagesSquare, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import Answer from "../Answer.jsx";
import { CopyButton, duration, fullTime, timeAgo, useTick } from "../shared.jsx";
import { money } from "../ui.jsx";
import { TESTS_CHANGED, scoreTone } from "./tests.jsx";

const NOTE_MAX = 140;

const cap = (t) => t.replace(/^\w/, (c) => c.toUpperCase());
function sourceLine(v) {
  return cap(rawSourceLine(v));
}
function rawSourceLine(v) {
  if (v.source === "restore") return v.note || "Restored from an earlier version";
  if (v.source === "history") return v.note || "Recovered from history";
  if (v.source === "merge") return v.note || "Built from your feedback";
  return v.note || (v.revision === 1 ? "First version" : "Written by the builder");
}

function Note({ text }) {
  const [open, setOpen] = useState(false);
  if (text.length <= NOTE_MAX) return <span className="version-note">{text}</span>;
  return (
    <span className="version-note">
      {open ? text : `${text.slice(0, NOTE_MAX).trimEnd()}…`}{" "}
      <button className="link inline small" onClick={() => setOpen(!open)}>{open ? "Less" : "More"}</button>
    </span>
  );
}

function TestChip({ tests }) {
  if (!tests?.total) return null;
  const all = tests.passed === tests.total;
  return <span className={`test-badge tone-${scoreTone(tests.passed, tests.total)}`} title={`${tests.passed} of ${tests.total} tests passed`}>{all && <Check />}{tests.passed}/{tests.total} tests</span>;
}

function CodeDialog({ version, onOpenChange }) {
  return (
    <Dialog.Root open={!!version} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog dialog-wide code-dialog">
          <div className="dialog-head">
            <Dialog.Title>Version {version?.revision} code</Dialog.Title>
            <div className="row-actions">
              {version && <CopyButton text={version.code ?? ""} />}
              <Dialog.Close asChild><button className="icon-btn" aria-label="Close"><X /></button></Dialog.Close>
            </div>
          </div>
          <Dialog.Description className="sr-only">The agent's code at this version.</Dialog.Description>
          {version && <pre className="code-view">{version.code}</pre>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// A unified line diff: old version on the left of the arrow, current on the right.
function DiffView({ from, to }) {
  const rows = useMemo(() => {
    const out = [];
    let a = 1, b = 1;
    for (const part of diffLines(from.code ?? "", to.code ?? "")) {
      const lines = part.value.replace(/\n$/, "").split("\n");
      for (const line of lines) {
        if (part.added) out.push({ kind: "add", a: "", b: b++, line });
        else if (part.removed) out.push({ kind: "del", a: a++, b: "", line });
        else out.push({ kind: "same", a: a++, b: b++, line });
      }
    }
    return out;
  }, [from, to]);
  const added = rows.filter((r) => r.kind === "add").length;
  const removed = rows.filter((r) => r.kind === "del").length;
  // Long unchanged stretches fold to 3 lines of context either side.
  const [expanded, setExpanded] = useState(new Set());
  const shown = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i].kind !== "same") { shown.push(rows[i]); i++; continue; }
    let j = i;
    while (j < rows.length && rows[j].kind === "same") j++;
    const run = rows.slice(i, j);
    const head = i === 0 ? 0 : 3, tail = j === rows.length ? 0 : 3;
    if (run.length > head + tail + 4 && !expanded.has(i)) {
      shown.push(...run.slice(0, head));
      shown.push({ kind: "fold", key: i, count: run.length - head - tail });
      shown.push(...run.slice(run.length - tail));
    } else shown.push(...run);
    i = j;
  }
  return (
    <>
      <p className="small muted diff-stats">
        <span className="diff-add-text">+{added}</span> <span className="diff-del-text">−{removed}</span> lines,
        Version {from.revision} → Version {to.revision}
      </p>
      {added + removed === 0 ? <p className="muted small">The code is the same.</p> : (
        <div className="diff-view" role="table" aria-label={`Changes from version ${from.revision} to ${to.revision}`}>
          {shown.map((r, k) => r.kind === "fold" ? (
            <button key={`f${r.key}`} className="diff-fold" onClick={() => setExpanded(new Set([...expanded, r.key]))}>
              Show {r.count} unchanged lines
            </button>
          ) : (
            <div key={k} className={`diff-line ${r.kind}`} role="row">
              <span className="diff-n">{r.a}</span><span className="diff-n">{r.b}</span>
              <span className="diff-sign">{r.kind === "add" ? "+" : r.kind === "del" ? "−" : " "}</span>
              <span className="diff-code">{r.line || " "}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function DiffDialog({ pair, onOpenChange }) {
  return (
    <Dialog.Root open={!!pair} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog dialog-wide code-dialog">
          <div className="dialog-head">
            <Dialog.Title>Version {pair?.from.revision} compared with current</Dialog.Title>
            <Dialog.Close asChild><button className="icon-btn" aria-label="Close"><X /></button></Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">Lines added and removed between the two versions.</Dialog.Description>
          {pair && <DiffView from={pair.from} to={pair.to} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function RestoreDialog({ runId, version, onOpenChange, onRestored }) {
  const [busy, setBusy] = useState(false);
  const restore = async () => {
    setBusy(true);
    try {
      const res = await api.restoreVersion(runId, version.revision);
      toast.success(`Version ${version.revision} is back as version ${res.new_revision}. It's being re-checked.`);
      onOpenChange(false);
      onRestored?.();
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  return (
    <Dialog.Root open={!!version} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog dialog-confirm" onOpenAutoFocus={(e) => { e.preventDefault(); e.currentTarget.querySelector("[data-cancel]")?.focus(); }}>
          <Dialog.Title>Restore version {version?.revision}?</Dialog.Title>
          <Dialog.Description className="muted">
            Bring back version {version?.revision} as a new version? It's re-checked, then waits for your review.
          </Dialog.Description>
          <div className="dialog-actions">
            <Dialog.Close asChild><button data-cancel>Cancel</button></Dialog.Close>
            <button className="primary" disabled={busy} onClick={restore}><RotateCcw />{busy ? "Restoring…" : "Restore"}</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Elapsed({ since }) {
  useTick(true);
  return <span className="faint">{duration(since)}</span>;
}

function CompareDialog({ runId, versions, open, onOpenChange }) {
  const [picked, setPicked] = useState([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(null);   // ISO start time while waiting
  const [results, setResults] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!open) return;
    setPicked(versions.slice(0, 2).map((v) => v.revision));
    setResults(null);
    setError(null);
  }, [open]);
  const toggle = (rev) => setPicked((p) => (p.includes(rev) ? p.filter((r) => r !== rev) : p.length >= 3 ? p : [...p, rev]));
  const run = async () => {
    setBusy(new Date().toISOString());
    setError(null);
    setResults(null);
    try {
      const order = [...picked].sort((a, b) => b - a);
      setResults(await api.compareVersions(runId, question.trim(), order));
    } catch (e) {
      setError(e.message);
    }
    setBusy(null);
  };
  const cols = results ?? (busy ? [...picked].sort((a, b) => b - a).map((revision) => ({ revision, pending: true })) : null);
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog dialog-wide compare-dialog">
          <div className="dialog-head">
            <Dialog.Title>Compare answers</Dialog.Title>
            <Dialog.Close asChild><button className="icon-btn" aria-label="Close" disabled={!!busy}><X /></button></Dialog.Close>
          </div>
          <Dialog.Description className="muted small">Ask two or three versions the same question and read the answers side by side.</Dialog.Description>
          <div className="compare-picks" role="group" aria-label="Versions to compare">
            {versions.map((v, i) => (
              <label key={v.revision} className={`pick-chip ${picked.includes(v.revision) ? "on" : ""}`}>
                <input type="checkbox" checked={picked.includes(v.revision)} onChange={() => toggle(v.revision)} disabled={!!busy || (!picked.includes(v.revision) && picked.length >= 3)} />
                Version {v.revision}{i === 0 ? " · current" : ""}
              </label>
            ))}
          </div>
          <div className="ask-row">
            <input className="question" value={question} onChange={(e) => setQuestion(e.target.value)} disabled={!!busy}
                   placeholder="Ask them something" aria-label="Question for each version"
                   onKeyDown={(e) => e.key === "Enter" && question.trim() && picked.length >= 2 && !busy && run()} />
            <button className="primary" disabled={!!busy || !question.trim() || picked.length < 2} onClick={run}>
              {busy ? <Loader2 className="spin" /> : <MessagesSquare />}{busy ? "Asking…" : "Compare"}
            </button>
          </div>
          <p className="tiny faint">This runs each version once (a few cents). It takes up to a minute{busy && <> · <Elapsed since={busy} /></>}.</p>
          {error && <p className="error small">{error}</p>}
          {cols && (
            <div className="compare-cols" style={{ gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` }}>
              {cols.map((c) => (
                <section key={c.revision} className="compare-col">
                  <header className="compare-col-head">
                    <strong>Version {c.revision}</strong>
                    {!c.pending && <span className="faint small">{c.duration_ms != null && duration(0, c.duration_ms)}{c.cost_usd != null && ` · ${money(c.cost_usd)}`}</span>}
                  </header>
                  {c.pending ? <div className="compare-wait"><span className="skeleton" style={{ height: 14, width: "80%" }} /><span className="skeleton" style={{ height: 14, width: "60%" }} /><span className="skeleton" style={{ height: 14, width: "70%" }} /></div>
                    : c.ok ? <Answer text={c.answer ?? ""} className="plain compact" />
                    : <p className="calm-error small">{c.error || "It couldn't answer."}</p>}
                </section>
              ))}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default function VersionsTab({ runId, run }) {
  const [versions, setVersions] = useState(null);
  const [error, setError] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [diff, setDiff] = useState(null);
  const [restoring, setRestoring] = useState(null);
  const [comparing, setComparing] = useState(false);
  const load = useCallback(() => api.versions(runId).then(setVersions).catch((e) => setError(e.message)), [runId]);
  useEffect(() => {
    load();
    window.addEventListener(TESTS_CHANGED, load);
    return () => window.removeEventListener(TESTS_CHANGED, load);
  }, [load, run.revision, run.status]);

  if (error) return <p className="error small empty-tab">{error}</p>;
  if (versions == null) return <span className="skeleton" style={{ height: 200, display: "block" }} />;
  if (!versions.length) return <p className="muted empty-tab">No versions yet. The first one appears when it writes the code.</p>;

  const current = versions.find((v) => v.revision === run.revision) ?? versions[0];
  const busy = run.status === "running";

  return (
    <div className="versions-tab">
      <div className="data-head">
        <h4>Versions <span className="faint">{versions.length}</span></h4>
        {versions.length > 1 && <button className="small-btn" onClick={() => setComparing(true)}><MessagesSquare />Compare answers…</button>}
      </div>
      {busy && <p className="muted small live-line"><Loader2 className="spin" />It's building a new version. Restoring is available when that's done.</p>}
      <ol className="version-list">
        {versions.map((v) => {
          const isCurrent = v.revision === current.revision;
          return (
            <li key={v.revision} className={`version-row ${isCurrent ? "current" : ""}`}>
              <span className="tl-mark" aria-hidden="true">{v.source === "restore" ? <RotateCcw /> : v.source === "history" ? <History /> : <span className="tl-pt" />}</span>
              <div className="version-main">
                <div className="version-title">
                  <strong>Version {v.revision}</strong>
                  {isCurrent && <span className="faint">· current</span>}
                  <TestChip tests={v.tests} />
                  <span className="faint small version-time" title={fullTime(v.created_at)}>{timeAgo(v.created_at)}</span>
                </div>
                <div className="small muted"><Note text={sourceLine(v)} /></div>
                <div className="quiet-actions">
                  <button className="quiet-action" onClick={() => setViewing(v)}><Code2 />View code</button>
                  {!isCurrent && <button className="quiet-action" onClick={() => setDiff({ from: v, to: current })}><GitCompare />Compare with current</button>}
                  {!isCurrent && <button className="quiet-action edit-only" disabled={busy} onClick={() => setRestoring(v)}><RotateCcw />Restore this version</button>}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      <CodeDialog version={viewing} onOpenChange={(o) => !o && setViewing(null)} />
      <DiffDialog pair={diff} onOpenChange={(o) => !o && setDiff(null)} />
      <RestoreDialog runId={runId} version={restoring} onOpenChange={(o) => !o && setRestoring(null)} onRestored={load} />
      <CompareDialog runId={runId} versions={versions} open={comparing} onOpenChange={setComparing} />
    </div>
  );
}
