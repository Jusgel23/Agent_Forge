// "Data & routine": the build's files (new versions, more files), the questions it answers
// after each update, and compact reports of those runs.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle, ArrowDown, ArrowUp, Check, ChevronDown, FilePlus, Loader2, Play, Plus, Trash2, Upload, X,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import Answer from "../Answer.jsx";
import LiveProgress from "../live.jsx";
import Outputs from "../Outputs.jsx";
import { ACCEPT, FileChip } from "../Files.jsx";
import RunTrace from "../RunTrace.jsx";
import { RemoveFileButton } from "./Danger.jsx";
import { RateButtons } from "./Rating.jsx";
import { AddTestButton } from "./tests.jsx";
import { duration, timeAgo } from "../shared.jsx";
import { money } from "../ui.jsx";

const MAX_STEPS = 10;
const EXAMPLES = ["Summarize the newest data", "Compare it to the average", "What should I focus on this week?"];
const EXT = { pdf: ".pdf", csv: ".csv", xlsx: ".xlsx" };
const hasDraggedFiles = (e) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

export default function DataTab({ runId, run }) {
  const files = run.files ?? [];
  const savedSteps = run.routine_steps ?? [];
  const [started, setStarted] = useState(false);
  const [reports, setReports] = useState(null);
  const loadReports = useCallback(() => api.routineRuns(runId).then(setReports).catch(() => setReports((r) => r ?? [])), [runId]);

  useEffect(() => { loadReports(); }, [loadReports]);
  const anyRunning = !!run.routine_running || reports?.some((r) => r.status === "running");
  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(loadReports, 3000);
    return () => clearInterval(timer);
  }, [anyRunning, loadReports]);

  if (!files.length && !savedSteps.length && !started && !reports?.length) {
    return (
      <div className="empty-tab data-empty">
        <p><strong>Give it data, and questions to answer every time it changes.</strong></p>
        <p className="muted small">Attach spreadsheets or PDFs, then save the questions you'd ask each time you upload a new version.</p>
        <button className="edit-only" onClick={() => setStarted(true)}><Plus />Add data or a routine</button>
      </div>
    );
  }

  return (
    <div className="data-tab">
      <FilesSection runId={runId} files={files} onRoutineStarted={loadReports} />
      <QuestionsSection runId={runId} savedSteps={savedSteps} running={anyRunning} onStarted={loadReports} />
      <ReportsSection runId={runId} reports={reports} />
    </div>
  );
}

export function FilesSection({ runId, files: allFiles, onRoutineStarted }) {
  // Hide removed files at once; the live update catches up after.
  const [removed, setRemoved] = useState([]);
  const [removeWarnings, setRemoveWarnings] = useState([]);
  const files = allFiles.filter((f) => !removed.includes(f.file_id));
  const onRemoved = (file, res) => {
    setRemoved((list) => [...list, file.file_id]);
    setRemoveWarnings(res.warnings ?? []);
  };
  const input = useRef(null);
  const depth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    const stop = (e) => hasDraggedFiles(e) && e.preventDefault();
    window.addEventListener("dragover", stop);
    window.addEventListener("drop", stop);
    return () => {
      window.removeEventListener("dragover", stop);
      window.removeEventListener("drop", stop);
    };
  }, []);

  const add = async (picked) => {
    const list = Array.from(picked ?? []);
    if (!list.length) return;
    setBusy(true);
    setResult(null);
    try {
      const res = await api.addFiles(runId, list);
      setResult(res);
      if (res.files?.length) toast.success(`Added ${res.files.map((f) => f.filename).join(", ")}`);
      if (res.routine_run_id) onRoutineStarted();
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };

  const drag = {
    onDragEnter: (e) => { if (!hasDraggedFiles(e)) return; e.preventDefault(); depth.current++; setDragging(true); },
    onDragOver: (e) => { if (hasDraggedFiles(e)) e.preventDefault(); },
    onDragLeave: () => { depth.current = Math.max(0, depth.current - 1); if (!depth.current) setDragging(false); },
    onDrop: (e) => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      add(e.dataTransfer.files);
    },
  };

  return (
    <section className={`data-section files-block ${dragging ? "dragging" : ""}`} {...drag}>
      <div className="data-head">
        <h4>Files</h4>
        <button className="small-btn edit-only" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? <Loader2 className="spin" /> : <FilePlus />}{busy ? "Adding…" : "Add files"}
        </button>
        <input ref={input} type="file" hidden multiple accept={ACCEPT} onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
      </div>
      {files.length === 0 && <p className="muted small">No files yet. Add PDF, CSV or XLSX files, or drop them here.</p>}
      <div className="file-rows">
        {files.map((f) => <FileRow key={f.file_id} runId={runId} file={f} onRoutineStarted={onRoutineStarted} onRemoved={onRemoved} />)}
      </div>
      {removeWarnings.map((w, i) => <div key={`rw${i}`} className="warn-line small"><AlertTriangle />{w}</div>)}
      {result && <AddResult runId={runId} result={result} />}
      {dragging && <div className="drop-overlay"><FilePlus />Drop to add these files</div>}
    </section>
  );
}

function FileRow({ runId, file, onRoutineStarted, onRemoved }) {
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const upload = async (picked) => {
    if (!picked) return;
    setBusy(true);
    setResult(null);
    try {
      const res = await api.replaceFile(runId, file.file_id, picked);
      setResult(res);
      toast.success(res.file.uploaded_as && res.file.uploaded_as !== res.file.filename
        ? `${res.file.uploaded_as} saved as ${res.file.filename}` : `${res.file.filename} updated`);
      if (res.routine_run_id) onRoutineStarted();
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };

  return (
    <div className="file-row">
      <div className="file-row-main">
        <FileChip item={{ file }} />
        <button className="small-btn edit-only" disabled={busy} onClick={() => input.current?.click()} title={`Replace ${file.filename} with a newer copy`}>
          {busy ? <Loader2 className="spin" /> : <Upload />}{busy ? "Uploading…" : "Upload new version"}
        </button>
        <input ref={input} type="file" hidden accept={EXT[file.kind] ?? ""} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} />
        <span className="edit-only"><RemoveFileButton runId={runId} file={file} onRemoved={onRemoved} /></span>
      </div>
      {result && (result.changes?.length > 0 || result.warnings?.length > 0 || result.routine_run_id) && (
        <div className="file-row-result small">
          {result.changes?.length > 0 && <div className="muted">{result.changes.join("; ")}</div>}
          {result.warnings?.map((w, i) => <div key={i} className="warn-line"><AlertTriangle />{w} — the agent may need updating; ask for changes.</div>)}
          {result.routine_run_id && <div className="running-line"><Loader2 className="spin" />Running your questions…</div>}
        </div>
      )}
    </div>
  );
}

function AddResult({ runId, result }) {
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const ask = async () => {
    setBusy(true);
    try {
      await api.sendFeedback(runId, false, result.suggested_feedback);
      setAsked(true);
      toast.success("Asked. It's building a version that reads all files.");
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  return (
    <div className="add-result small">
      {result.files?.map((f) => (
        <div key={f.file_id} className="muted">
          {f.filename}: <span className={`layout-tag ${f.same_layout_as ? "same" : "new"}`}>{f.same_layout_as ? `same layout as ${f.same_layout_as}` : "new layout"}</span>
        </div>
      ))}
      {result.errors?.map((e, i) => <div key={`e${i}`} className="error">{e}</div>)}
      {result.warnings?.map((w, i) => <div key={`w${i}`} className="warn-line"><AlertTriangle />{w}</div>)}
      {result.suggested_feedback && (
        <div className="suggest-box">
          <span><AlertTriangle className="warn-icon" />This agent won't read the new files yet.</span>
          {asked
            ? <span className="running-line"><Loader2 className="spin" />Building a version that reads all files…</span>
            : <button className="small-btn edit-only" disabled={busy} onClick={ask} title={result.suggested_feedback}>Ask it to read all files</button>}
        </div>
      )}
      {result.routine_run_id && <div className="running-line"><Loader2 className="spin" />Running your questions…</div>}
    </div>
  );
}

function QuestionsSection({ runId, savedSteps, running, onStarted }) {
  const [steps, setSteps] = useState(savedSteps.length ? savedSteps : [""]);
  const [busy, setBusy] = useState(false);
  const clean = steps.map((s) => s.trim()).filter(Boolean);
  const dirty = JSON.stringify(clean) !== JSON.stringify(savedSteps);

  // Take the server's copy when it changes and nothing is being edited.
  const savedKey = JSON.stringify(savedSteps);
  const lastSaved = useRef(savedKey);
  useEffect(() => {
    if (savedKey !== lastSaved.current && !dirty) setSteps(savedSteps.length ? savedSteps : [""]);
    lastSaved.current = savedKey;
  }, [savedKey]);

  const update = (i, value) => setSteps((list) => list.map((s, j) => (j === i ? value : s)));
  const move = (i, by) => setSteps((list) => {
    const next = [...list];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    return next;
  });
  const remove = (i) => setSteps((list) => (list.length === 1 ? [""] : list.filter((_, j) => j !== i)));

  const save = async () => {
    setBusy(true);
    try {
      const { steps: saved } = await api.saveRoutine(runId, clean);
      setSteps(saved.length ? saved : [""]);
      toast.success("Questions saved");
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  const runNow = async () => {
    setBusy(true);
    try {
      await api.runRoutine(runId);
      toast.success("Running your questions…");
      onStarted();
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };

  return (
    <section className="data-section">
      <div className="data-head">
        <h4>After each update, answer</h4>
        {dirty && <span className="unsaved">Unsaved</span>}
      </div>
      <ol className="routine-steps">
        {steps.map((step, i) => (
          <li key={i} className="routine-step">
            <span className="routine-n">{i + 1}</span>
            <input className="question" value={step} onChange={(e) => update(i, e.target.value)}
                   placeholder={`e.g. “${EXAMPLES[i % EXAMPLES.length]}”`} aria-label={`Question ${i + 1}`} />
            <span className="step-tools edit-only">
              <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up" title="Move up"><ArrowUp /></button>
              <button className="icon-btn" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label="Move down" title="Move down"><ArrowDown /></button>
              <button className="icon-btn" onClick={() => remove(i)} aria-label="Remove" title="Remove"><Trash2 /></button>
            </span>
          </li>
        ))}
      </ol>
      <div className="data-actions edit-only">
        <button className="link add-q" disabled={steps.length >= MAX_STEPS} onClick={() => setSteps((l) => [...l, ""])}>
          <Plus />Add question{steps.length >= MAX_STEPS ? ` (max ${MAX_STEPS})` : ""}
        </button>
        <span className="spacer" />
        {dirty
          ? <button className="primary" disabled={busy} onClick={save}><Check />{busy ? "Saving…" : "Save"}</button>
          : <button className="primary" disabled={busy || running || !savedSteps.length} onClick={runNow}
                    title={savedSteps.length ? "Answer every saved question on the current data" : "Save at least one question first"}>
              {running ? <Loader2 className="spin" /> : <Play />}{running ? "Running…" : "Run now"}
            </button>}
      </div>
    </section>
  );
}

export function triggerText(report) {
  if (report.trigger !== "upload") return "Run manually";
  const names = (report.file_versions ?? []).map((v) => v.uploaded_as || v.filename);
  return names.length ? `After uploading ${names.join(", ")}` : "After an upload";
}

// First meaningful line of a markdown answer, as plain text.
function summaryOf(answer = "") {
  const line = answer.split("\n").map((l) => l.trim()).find((l) => l && !/^\|?\s*[-:|\s]+$/.test(l) && !l.startsWith("|")) ?? "";
  return line.replace(/^#+\s*/, "").replace(/[*_`]/g, "").replace(/^[-•]\s*/, "");
}

function ReportsSection({ runId, reports }) {
  if (reports == null) return <section className="data-section"><span className="skeleton" style={{ height: 48 }} /></section>;
  if (!reports.length) return null;
  const [latest, ...older] = reports;
  return (
    <section className="data-section">
      <div className="data-head"><h4>Latest report</h4></div>
      <Report runId={runId} report={latest} />
      {older.length > 0 && (
        <details className="older-reports">
          <summary className="small muted">{older.length} earlier report{older.length === 1 ? "" : "s"}</summary>
          {older.map((r) => <Report key={r.id} runId={runId} report={r} />)}
        </details>
      )}
    </section>
  );
}

function Report({ runId, report }) {
  const running = report.status === "running";
  const warnings = (report.file_versions ?? []).flatMap((v) => v.warnings ?? []);
  const changes = (report.file_versions ?? []).flatMap((v) => v.changes ?? []);
  return (
    <div className={`report ${report.status}`}>
      <div className="report-line small">
        <strong>{triggerText(report)}</strong>
        <span className="faint">{timeAgo(report.created_at)}{report.cost_usd != null && ` · ${money(report.cost_usd)}`}</span>
        <span className={`report-status ${report.status}`}>
          {running ? <><Loader2 className="spin" />Running</> : report.status === "failed" ? <><X />Failed</> : <><Check />Done</>}
        </span>
      </div>
      {changes.length > 0 && <div className="faint small">{changes.join("; ")}</div>}
      {warnings.map((w, i) => <div key={i} className="warn-line small"><AlertTriangle />{w}</div>)}
      {running && <LiveProgress runId={runId} label="Answering your questions" since={report.created_at} className="routine-live" />}
      <ol className="report-steps">
        {report.steps.map((step, i) => <StepResult key={i} n={i + 1} step={step} result={report.results?.[i]} running={running}
                                                     runId={runId} rateId={`${report.id}:${i}`} revision={report.revision} />)}
      </ol>
    </div>
  );
}

function StepResult({ n, step, result, running, runId, rateId, revision }) {
  const [open, setOpen] = useState(false);
  if (!result) {
    return (
      <li className="step-line pending">
        <span className="routine-n">{n}</span><span className="step-line-title">{step}</span>
        <span className="faint small">{running ? <><Loader2 className="spin" />waiting</> : "not run"}</span>
      </li>
    );
  }
  return (
    <li className={`step-line ${result.ok ? "ok" : "bad"} ${open ? "open" : ""}`}>
      <button className="step-line-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="routine-n">{n}</span>
        <span className="step-line-text">
          <span className="step-line-title">{result.step || step}</span>
          <span className="faint small clamp-1">{result.ok ? summaryOf(result.answer) : result.error || "This question failed."}</span>
        </span>
        <span className="faint small nowrap">{result.duration_ms != null ? duration(0, result.duration_ms) : ""}</span>
        <ChevronDown className={`acc-caret ${open ? "flip" : ""}`} />
      </button>
      {open && (
        <div className="step-line-body">
          {result.ok ? <Answer text={result.answer} className="plain" /> : <pre className="log-pre error-text">{result.error || "This question failed."}</pre>}
          <Outputs outputs={result.outputs} />
          {result.ok && (
            <div className="quiet-actions">
              <RateButtons runId={runId} source="routine" sourceId={rateId} question={result.step || step} answer={result.answer} revision={revision} />
              <span className="edit-only"><AddTestButton runId={runId} question={result.step || step} /></span>
            </div>
          )}
          {result.trace?.length > 0 && <RunTrace trace={result.trace} costUsd={result.cost_usd} label="How it got this answer" defaultOpen={false} />}
        </div>
      )}
    </li>
  );
}
