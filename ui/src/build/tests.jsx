// Tests (evals) shared pieces: the latest score for a version (header badge, app chip),
// the add-test form, and "Add as test" for any answer.

import { useCallback, useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, FlaskConical, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";

// Anything that changes tests or starts a run fires this; scores and lists reload.
export const TESTS_CHANGED = "forge-tests-changed";
export const testsChanged = () => window.dispatchEvent(new Event(TESTS_CHANGED));

export const MAX_TESTS = 25;

// The newest test run for this version (or the newest overall), polled while it runs.
export function useTestScore(runId, revision) {
  const [runs, setRuns] = useState(null);
  const load = useCallback(() => api.evalRuns(runId, 5).then(setRuns).catch(() => setRuns((r) => r ?? [])), [runId]);
  useEffect(() => {
    load();
    window.addEventListener(TESTS_CHANGED, load);
    return () => window.removeEventListener(TESTS_CHANGED, load);
  }, [load, revision]);
  const forVersion = runs?.find((r) => r.revision === revision) ?? null;
  const running = !!runs?.some((r) => r.status === "running");
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [running, load]);
  const done = runs?.find((r) => r.revision === revision && r.status === "done") ?? null;
  return { runs, latest: forVersion, done, testing: forVersion?.status === "running", load };
}

export function scoreTone(passed, total) {
  if (!total) return "gray";
  return passed === total ? "green" : "amber";
}

// "✓ 8/8 tests" / "6/8 tests" / "Testing…", for the current version.
export function TestBadge({ runId, revision, href }) {
  const { latest, done, testing } = useTestScore(runId, revision);
  if (testing) {
    return <a className="test-badge tone-blue" href={href} title="Its tests are running on this version"><Loader2 className="spin" />Testing…</a>;
  }
  const run = done ?? (latest?.status === "done" ? latest : null);
  if (!run || !run.total) return null;
  const all = run.passed === run.total;
  return (
    <a className={`test-badge tone-${scoreTone(run.passed, run.total)}`} href={href}
       title={`${run.passed} of ${run.total} tests passed on Version ${run.revision}. Open Tests.`} aria-label={`${run.passed} of ${run.total} tests passed on Version ${run.revision}. Open Tests.`}>
      {all && <Check />}{run.passed}/{run.total} tests
    </a>
  );
}

// Question + "what a good answer must do". Used by the Tests tab and "Add as test".
export function TestForm({ runId, initialQuestion = "", questionPlaceholder, onDone, onCancel, autoFocus = true }) {
  const [question, setQuestion] = useState(initialQuestion);
  const [expect, setExpect] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = async (e) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // Left empty for a report card: ask for its regular update in words the agent understands.
      await api.addEval(runId, question.trim() || "Give me your regular update.", expect.trim());
      toast.success("Test added");
      testsChanged();
      onDone?.();
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };
  return (
    <form className="test-form" onSubmit={save}>
      <label className="field">
        <span>Question</span>
        <input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={questionPlaceholder ?? "What would you ask it?"}
               autoFocus={autoFocus && !initialQuestion && !questionPlaceholder} />
      </label>
      <label className="field">
        <span>What a good answer must do</span>
        <textarea rows={3} value={expect} onChange={(e) => setExpect(e.target.value)} autoFocus={autoFocus && (!!initialQuestion || !!questionPlaceholder)}
                  placeholder="What it must include, or must not do. e.g. Names the round and its score"
                  onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && save()} />
      </label>
      {error && <p className="error small">{error}</p>}
      <div className="dialog-actions">
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
        <button type="submit" className="primary" disabled={busy || (!question.trim() && !questionPlaceholder) || expect.trim().length < 3}>
          {busy ? "Adding…" : "Add test"}
        </button>
      </div>
    </form>
  );
}

// "Add as test" under an answer: opens the form, prefilled with the question behind it.
// Report cards have no question; they get an empty field with "Its regular update" as placeholder.
export function AddTestButton({ runId, question, report = false }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="quiet-action" onClick={() => setOpen(true)} title="Check this kind of answer automatically on every new version">
        <FlaskConical />Add as test
      </button>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog">
            <div className="dialog-head">
              <Dialog.Title>Add as test</Dialog.Title>
              <Dialog.Close asChild><button className="icon-btn" aria-label="Close"><X /></button></Dialog.Close>
            </div>
            <Dialog.Description className="muted small">
              Tests run on every new version, so you know when a change makes answers worse.
            </Dialog.Description>
            {open && (
              <TestForm runId={runId} initialQuestion={report ? "" : question ?? ""}
                        questionPlaceholder={report ? "Its regular update" : undefined}
                        onDone={() => setOpen(false)} onCancel={() => setOpen(false)} />
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
