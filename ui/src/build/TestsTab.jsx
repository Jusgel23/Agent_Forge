// "Tests": questions with, in plain English, what a good answer must do. They run on every
// new version that passes its safety check, or on demand. A judge model marks each pass/fail.

import { useCallback, useEffect, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, FlaskConical, Loader2, Play, Plus, Sparkles, Trash2, TrendingDown, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import LiveProgress from "../live.jsx";
import Answer from "../Answer.jsx";
import { timeAgo } from "../shared.jsx";
import { money } from "../ui.jsx";
import { MAX_TESTS, TESTS_CHANGED, TestForm, testsChanged } from "./tests.jsx";

function useTests(runId) {
  const [tests, setTests] = useState(null);
  const [runs, setRuns] = useState(null);
  const [serverRunning, setServerRunning] = useState(false);
  const load = useCallback(async () => {
    try {
      const [t, r] = await Promise.all([api.evals(runId), api.evalRuns(runId, 10)]);
      setTests(t.tests);
      setServerRunning(!!t.running);
      setRuns(r);
    } catch (e) {
      setTests((x) => x ?? []);
      setRuns((x) => x ?? []);
    }
  }, [runId]);
  useEffect(() => {
    load();
    window.addEventListener(TESTS_CHANGED, load);
    return () => window.removeEventListener(TESTS_CHANGED, load);
  }, [load]);
  const running = serverRunning || !!runs?.some((r) => r.status === "running");
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [running, load]);
  return { tests, runs, running, load };
}

// Tests that passed in `before` and fail in `after`.
function flipped(before, after) {
  const was = new Map((before?.results ?? []).map((r) => [r.eval_id, r.passed]));
  return (after?.results ?? []).filter((r) => r.passed === false && was.get(r.eval_id) === true);
}

function Verdict({ result, waiting }) {
  if (waiting) return <span className="verdict waiting"><Loader2 className="spin" />Testing…</span>;
  if (!result) return <span className="verdict none">Not run yet</span>;
  if (result.error && result.passed == null) return <span className="verdict fail"><X />Error</span>;
  return result.passed
    ? <span className="verdict pass"><Check />Pass</span>
    : <span className="verdict fail"><X />Fail</span>;
}

function DeleteTest({ runId, test }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      await api.deleteEval(runId, test.id);
      toast.success("Test deleted");
      setOpen(false);
      testsChanged();
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button className="icon-btn test-trash edit-only" aria-label="Delete test" title="Delete test"><Trash2 /></button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover confirm-pop" align="end" sideOffset={6} collisionPadding={12}
                         onOpenAutoFocus={(e) => { e.preventDefault(); e.currentTarget.querySelector("[data-cancel]")?.focus(); }}>
          <p className="small">Delete this test? Its past results stay in the history.</p>
          <div className="dialog-actions">
            <Popover.Close asChild><button className="small-btn" data-cancel>Cancel</button></Popover.Close>
            <button className="small-btn danger-btn" disabled={busy} onClick={remove}>{busy ? "Deleting…" : "Delete"}</button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function TestRow({ runId, test, result, waiting, worse }) {
  const [open, setOpen] = useState(false);
  return (
    <li className={`test-row ${worse ? "worse" : ""}`}>
      <div className="test-main">
        <div className="test-q">{test.question}</div>
        <div className="test-expect small muted">Expects: {test.expect}</div>
        {result?.reason && <div className={`test-reason small ${result.passed ? "" : "fail"}`}>{result.reason}</div>}
        {result?.error && !result.reason && <div className="test-reason small fail">{result.error}</div>}
        {result?.answer && (
          <>
            <button className="link inline small test-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
              <ChevronDown className={open ? "flip" : ""} />{open ? "Hide answer" : "Show answer"}
            </button>
            {open && <div className="test-answer"><Answer text={result.answer} className="plain compact" /></div>}
          </>
        )}
      </div>
      <div className="test-side">
        <Verdict result={result} waiting={waiting} />
        <DeleteTest runId={runId} test={test} />
      </div>
    </li>
  );
}

function Suggestions({ runId, existing, room, onClose }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [added, setAdded] = useState(new Set());
  useEffect(() => {
    api.suggestEvals(runId).then((r) => setList(r.suggestions ?? [])).catch((e) => setError(e.message));
  }, [runId]);
  const add = async (items) => {
    const todo = items.filter((s) => !added.has(s.question)).slice(0, Math.max(0, room - added.size));
    if (!todo.length) return toast.message(room <= 0 ? `An agent can have up to ${MAX_TESTS} tests.` : "Already added.");
    const next = new Set(added);
    try {
      for (const s of todo) {
        await api.addEval(runId, s.question, s.expect);
        next.add(s.question);
      }
      toast.success(todo.length === 1 ? "Test added" : `${todo.length} tests added`);
    } catch (e) {
      toast.error(e.message);
    }
    setAdded(next);
    testsChanged();
  };
  const fresh = (list ?? []).filter((s) => !existing.has(s.question.trim().toLowerCase()) || added.has(s.question));
  return (
    <section className="tests-suggest">
      <div className="suggest-head">
        <h4><Sparkles />Suggested tests</h4>
        <div className="suggest-actions">
          {fresh.length > 1 && <button className="small-btn" onClick={() => add(fresh)} disabled={fresh.every((s) => added.has(s.question))}>Add all</button>}
          <button className="icon-btn" aria-label="Close suggestions" onClick={onClose}><X /></button>
        </div>
      </div>
      {error ? <p className="error small">{error}</p> : list == null ? (
        <p className="muted small live-line"><Loader2 className="spin" />Drafting tests from what it's meant to do…</p>
      ) : fresh.length === 0 ? <p className="muted small">No new suggestions. Your tests already cover it.</p> : (
        <ul className="suggest-cards">
          {fresh.map((s) => (
            <li key={s.question} className="suggest-card">
              <div className="test-q">{s.question}</div>
              <div className="small muted">Expects: {s.expect}</div>
              {added.has(s.question)
                ? <button className="small-btn" disabled><Check />Added</button>
                : <button className="small-btn" onClick={() => add([s])}><Plus />Add</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function HistoryRun({ run }) {
  const [open, setOpen] = useState(false);
  return (
    <li className={`history-item ${open ? "open" : ""}`}>
      <button className="history-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="faint small nowrap">{timeAgo(run.finished_at || run.created_at)}</span>
        <span className="small clamp-1">
          Version {run.revision} · {run.status === "failed" ? "didn't finish" : `${run.passed}/${run.total} passing`}
          <span className="faint"> · {run.trigger === "manual" ? "run by you" : "new version"}</span>
        </span>
        <ChevronDown className={`acc-caret ${open ? "flip" : ""}`} />
      </button>
      {open && (
        <ul className="history-body history-results">
          {(run.results ?? []).map((r) => (
            <li key={r.eval_id}>
              <Verdict result={r} />
              <span className="small">{r.question}<span className="faint"> · {r.reason || r.error}</span></span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export default function TestsTab({ runId, run }) {
  const { tests, runs, running } = useTests(runId);
  const [adding, setAdding] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [starting, setStarting] = useState(false);

  if (tests == null || runs == null) return <span className="skeleton" style={{ height: 200, display: "block" }} />;

  const latest = runs[0];
  const live = latest?.status === "running" ? latest : null;
  const results = new Map((latest?.results ?? []).map((r) => [r.eval_id, r]));
  const previous = latest ? runs.find((r) => r !== latest && r.status === "done" && r.revision !== latest.revision) : null;
  const worse = latest?.status === "done" && previous && previous.passed > latest.passed ? flipped(previous, latest) : [];
  const worseIds = new Set(worse.map((r) => r.eval_id));
  const existing = new Set(tests.map((t) => t.question.trim().toLowerCase()));
  const room = MAX_TESTS - tests.length;
  const canRun = !!run.code && run.status !== "running";

  const start = async () => {
    setStarting(true);
    try {
      await api.runEvals(runId);
      toast.success("Running the tests…");
      testsChanged();
    } catch (e) {
      toast.error(e.message);
    }
    setStarting(false);
  };

  const addForm = adding && (
    <div className="add-test-box">
      <TestForm runId={runId} onDone={() => setAdding(false)} onCancel={() => setAdding(false)} />
    </div>
  );
  const suggestBox = suggesting && <Suggestions runId={runId} existing={existing} room={room} onClose={() => setSuggesting(false)} />;

  if (!tests.length && !runs.length) {
    return (
      <div className="tests-tab">
        <div className="tests-empty">
          <FlaskConical aria-hidden="true" />
          <p>Tests are questions with what a good answer must do. They run on every new version, so you know when a change makes it worse.</p>
          <div className="row-actions edit-only">
            <button onClick={() => setSuggesting(true)} disabled={suggesting}><Sparkles />Suggest tests</button>
            <button onClick={() => setAdding(true)} disabled={adding}><Plus />Add test</button>
          </div>
        </div>
        {suggestBox}
        {addForm}
      </div>
    );
  }

  const doneCount = live ? (live.results ?? []).length : 0;
  const total = live ? live.total || tests.length : 0;

  return (
    <div className="tests-tab">
      <section className="tests-summary">
        <div className="score-block">
          {live ? (
            <>
              <div className="score-big muted"><Loader2 className="spin" />Testing…</div>
              <div className="small muted">{doneCount} of {total} done · Version {live.revision}</div>
              <div className="budget-bar"><span style={{ width: `${total ? (doneCount / total) * 100 : 0}%` }} /></div>
              <LiveProgress runId={runId} label="Running the tests" since={live.created_at} className="tests-live" />
            </>
          ) : latest ? (
            <>
              <div className={`score-big ${latest.status === "failed" ? "" : latest.passed === latest.total ? "all" : "some"}`}>
                {latest.status === "failed" ? "Didn't finish" : <>{latest.passed}/{latest.total} <span className="score-word">passing</span></>}
              </div>
              <div className="small muted">
                Version {latest.revision}{latest.revision !== run.revision ? ` (current is ${run.revision})` : ""} · {timeAgo(latest.finished_at || latest.created_at)}
                {latest.cost_usd > 0 && <span className="faint"> · cost {money(latest.cost_usd)}</span>}
              </div>
            </>
          ) : (
            <>
              <div className="score-big muted">Not run yet</div>
              <div className="small muted">They run on their own when it builds a new version.</div>
            </>
          )}
        </div>
        <div className="score-actions edit-only">
          <button className="primary" disabled={!canRun || running || starting || !tests.length} onClick={start}>
            {running || starting ? <Loader2 className="spin" /> : <Play />}{running ? "Running…" : "Run tests"}
          </button>
          <span className="tiny faint">Runs each test once on version {run.revision} (about a cent each)</span>
        </div>
      </section>

      {worse.length > 0 && (
        <div className="calm-banner warn worse-banner">
          <TrendingDown aria-hidden="true" />
          <div>
            <strong>{worse.length === 1 ? "1 test got worse" : `${worse.length} tests got worse`} since version {previous.revision}</strong>
            <ul>{worse.map((r) => <li key={r.eval_id} className="small">{r.question}</li>)}</ul>
          </div>
        </div>
      )}

      <section className="tests-list-section">
        <div className="data-head">
          <h4>Tests <span className="faint">{tests.length}</span></h4>
          <div className="row-actions edit-only">
            <button className="small-btn" onClick={() => setSuggesting(true)} disabled={suggesting || room <= 0}><Sparkles />Suggest tests</button>
            <button className="small-btn" onClick={() => setAdding(true)} disabled={adding || room <= 0}><Plus />Add test</button>
          </div>
        </div>
        {suggestBox}
        {addForm}
        {tests.length === 0 ? <p className="muted small">No tests right now. Add one, or let it suggest a few.</p> : (
          <ul className="test-list">
            {tests.map((t) => (
              <TestRow key={t.id} runId={runId} test={t} result={results.get(t.id)}
                       waiting={!!live && !results.has(t.id)} worse={worseIds.has(t.id)} />
            ))}
          </ul>
        )}
        {room <= 0 && <p className="tiny faint">An agent can have up to {MAX_TESTS} tests.</p>}
      </section>

      {runs.length > 1 && (
        <section className="history">
          <h4>Earlier runs</h4>
          <ul className="history-list">{runs.slice(1).map((r) => <HistoryRun key={r.id} run={r} />)}</ul>
        </section>
      )}
    </div>
  );
}
