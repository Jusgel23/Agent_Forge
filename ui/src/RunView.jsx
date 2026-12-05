// One build: live progress (from the server's event stream), the plan, the code, the
// sandbox result, and the feedback box when the build is waiting for review.

import { useEffect, useState } from "react";
import { api } from "./api.js";
import { CopyButton, StatusBadge, duration, useTick } from "./shared.jsx";
import ThinkingPanel from "./Thinking.jsx";
import RunTrace from "./RunTrace.jsx";
import { KnowledgeMatches } from "./Knowledge.jsx";

const STEP_LABELS = {
  lookup: "Checking what we know",
  reasoner: "Planning",
  retrieve: "Reading the docs",
  coder: "Writing code",
  check: "Sandbox check",
  human_review: "Your review",
  route: "Routing your feedback",
  prompt_specialist: "Prompt specialist",
  tools_specialist: "Tools specialist",
  agent_specialist: "Agent specialist",
  merge: "Merging changes",
};

export default function RunView({ runId, onChange, onOpenBuild }) {
  const [run, setRun] = useState(null);
  const [draft, setDraft] = useState("");   // feedback text; RunPanel can fill it from a crashed run

  useEffect(() => {
    let lastStatus = null;
    return api.watchRun(runId, (update) => {
      setRun(update);
      if (update.status !== lastStatus) {
        lastStatus = update.status;
        onChange(); // refresh the sidebar's status badges
      }
    });
  }, [runId]);

  useTick(run?.status === "running" || run?.execution?.state === "running");

  if (!run) return <p className="muted">Loading…</p>;

  return (
    <section className="run-view">
      <header className="run-header">
        <h2>{run.description}</h2>
        <div className="row">
          <StatusBadge status={run.status} />
          <span className="muted small">revision {run.revision} · started {new Date(run.started_at).toLocaleString()}</span>
          {run.cost_usd > 0 && (
            <span className="muted small"
                  title={`Estimated from token counts × list price. Building: $${(run.build_cost_usd ?? 0).toFixed(4)}, Try it runs: $${(run.run_cost_usd ?? 0).toFixed(4)}`}>
              · ≈ ${run.cost_usd.toFixed(run.cost_usd < 0.1 ? 3 : 2)} so far
            </span>
          )}
        </div>
      </header>

      <div className="columns">
        <div className="col-progress">
          <h3>Progress</h3>
          <Steps steps={run.steps} />
        </div>

        <div className="col-content">
          {run.waiting_for_feedback && (
            <FeedbackBox runId={runId} text={draft} setText={setDraft}
                         lastRunCrashed={run.execution?.state === "done" && run.execution.exit_code !== 0
                                         && run.execution.revision === run.revision} />
          )}
          {run.status === "approved" && (
            <>
              <div className="notice ok">
                Approved. The final code is below. You can still reopen it with feedback.
                {run.registry_outcome?.added?.length > 0 && (
                  <div className="small">
                    Added to the egress registry (validated by a successful run): {run.registry_outcome.added.join(", ")}.
                    Every agent can now use {run.registry_outcome.added.length === 1 ? "it" : "them"}.
                  </div>
                )}
                {run.registry_outcome && !run.registry_outcome.added?.length && run.registry_outcome.reason && (
                  <div className="small muted">Egress registry: nothing added; {run.registry_outcome.reason}</div>
                )}
              </div>
              <FeedbackBox runId={runId} text={draft} setText={setDraft} reopen />
            </>
          )}
          {run.status === "failed" && <RetryNotice runId={runId} />}

          <KnowledgeMatches matches={run.known_matches} onOpenBuild={onOpenBuild} />

          {run.sandbox && <Sandbox sandbox={run.sandbox} />}

          {run.code && <RunPanel runId={runId} execution={run.execution} buildBusy={run.status === "running"}
                                 currentRevision={run.revision} reachable={run.reachable_sites}
                                 onUseAsFeedback={run.waiting_for_feedback || run.status === "approved" ? setDraft : null} />}

          {run.thinking?.length > 0 && <ThinkingPanel calls={run.thinking} live={run.status === "running"} />}

          {run.code && (
            <div className="panel">
              <div className="panel-head">
                <h3>Code</h3>
                <div className="row tight">
                  <CopyButton text={run.code} />
                  <a className="small-btn button-link" href={api.exportUrl(runId)}
                     title="agent.py + requirements.txt + README.md">Download .zip</a>
                </div>
              </div>
              <pre className="code">{run.code}</pre>
            </div>
          )}

          {run.scope && (
            <details className="panel" open={!run.code}>
              <summary><h3>Plan</h3></summary>
              <pre className="plan">{run.scope}</pre>
            </details>
          )}

          {!run.code && !run.scope && run.status === "running" && (
            <p className="muted">Working on it. Steps appear on the left as they happen.</p>
          )}
        </div>
      </div>
    </section>
  );
}

function Steps({ steps }) {
  if (!steps.length) return <p className="muted small">Starting…</p>;
  return (
    <ol className="steps">
      {steps.map((step, i) => (
        <li key={step.id} className={`step step-${step.status}`}>
          <span className="step-icon">{
            { running: "⏳", done: "✓", failed: "✗", waiting_for_feedback: "⏸", interrupted: "↻" }[step.status] ?? "•"
          }</span>
          <span className="step-name">{STEP_LABELS[step.node] ?? step.node}</span>
          <span className="muted small">
            {step.status === "waiting_for_feedback" ? (i === steps.length - 1 ? "waiting" : "paused") : step.status === "interrupted" ? "restarted" : duration(step.started_at, step.finished_at)}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Sandbox({ sandbox }) {
  return (
    <div className={`panel sandbox ${sandbox.ok ? "ok" : "bad"}`}>
      <h3>Sandbox check: {sandbox.ok ? "passed" : `failed at "${sandbox.stage}"`}</h3>
      {sandbox.errors?.map((e, i) => <pre key={i} className="error-text">{e}</pre>)}
      {sandbox.warnings?.length > 0 && (
        <details>
          <summary className="muted small">{sandbox.warnings.length} warning(s)</summary>
          {sandbox.warnings.map((w, i) => <div key={i} className="muted small mono">{w}</div>)}
        </details>
      )}
    </div>
  );
}

// The review box. `reopen`: the build is approved; feedback reopens it for another
// revision. `lastRunCrashed`: approving asks for a second click first.
function FeedbackBox({ runId, text, setText, reopen = false, lastRunCrashed = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [confirmApprove, setConfirmApprove] = useState(false);

  const send = async (approved) => {
    setBusy(true);
    setError(null);
    try {
      await api.sendFeedback(runId, approved, text.trim());
      setText("");
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
    setConfirmApprove(false);
  };

  const approve = () => (lastRunCrashed && !confirmApprove ? setConfirmApprove(true) : send(true));

  return (
    <div className="panel feedback">
      <h3>{reopen ? "Reopen with feedback" : "Your review"}</h3>
      <p className="muted small">
        {reopen ? "Send feedback to start another revision of this build. " : "Approve the code, or say what to change. "}
        Specific instructions work best (“in get_weather, also return the wind speed”).
      </p>
      <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="What should change?" />
      <div className="row">
        <button className="primary" disabled={busy || !text.trim()} onClick={() => send(false)}>Send feedback</button>
        {!reopen && (
          <button className="approve" disabled={busy} onClick={approve}>
            {confirmApprove ? "The last run crashed. Approve anyway?" : "Approve"}
          </button>
        )}
        {error && <span className="error">{error}</span>}
      </div>
    </div>
  );
}

// Runs the agent's main() for real in the sandbox. Network goes only through the
// egress proxy's allowlist (egress/allowlist), plus Ollama for the model.
// Turns a crashed run into feedback for the next revision: the final error line, and
// where in the agent's own code it happened.
function crashFeedback(stderr) {
  const lines = stderr.trim().split("\n");
  const error = lines[lines.length - 1];
  const frames = lines.filter((l) => l.includes("agent.py") && l.includes(", in "));
  const where = frames.length ? frames[frames.length - 1].trim().replace(/File "[^"]*agent\.py", /, "") : null;
  let text = `When I ran the agent it crashed with: ${error}`;
  if (where) text += ` (at ${where})`;
  if (error.includes("403 Filtered")) text += ". A tool tried to reach a site that isn't allowed; use only the allowed sites";
  return text + ". Fix the cause, and catch errors inside tools so one failed call doesn't crash the agent.";
}

function RunPanel({ runId, execution, buildBusy, currentRevision, reachable, onUseAsFeedback }) {
  const [error, setError] = useState(null);
  const [question, setQuestion] = useState("");
  const running = execution?.state === "running";
  const crashed = execution?.state === "done" && execution.exit_code !== 0;
  // The last run was of the code you have now (so running again would repeat it)
  const sameCode = execution?.state === "done" && execution.revision === currentRevision;

  const start = async (q) => {
    setError(null);
    try {
      await api.executeRun(runId, q);
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <div className={`panel run-panel ${execution?.state === "done" ? (execution.exit_code === 0 ? "ok" : "bad") : ""}`}>
      <div className="panel-head">
        <h3>Try it</h3>
        <span className="muted small">revision {currentRevision}</span>
      </div>
      <div className="row">
        <input className="question" value={question} onChange={(e) => setQuestion(e.target.value)}
               placeholder="Ask it something (try an edge case), or leave empty to run its main()"
               onKeyDown={(e) => e.key === "Enter" && question.trim() && !running && !buildBusy && start(question.trim())} />
        <button className="primary" disabled={running || buildBusy} onClick={() => start(question.trim())}>
          {running ? "Running…" : question.trim() ? "Ask" : "Run main()"}
        </button>
      </div>
      {crashed && sameCode && !execution.question && (
        <p className="notice bad small">
          This is the code that crashed. Running it again will give the same result: send feedback
          first (the button below fills it in) to get a new revision, then run that.
        </p>
      )}
      {execution?.state === "done" && !sameCode && execution.revision != null && (
        <p className="muted small">The result below is from revision {execution.revision}. The code is now at revision {currentRevision}.</p>
      )}
      {reachable && (
        <p className="muted small" title="A run can reach the default sites plus every host written as a URL in this code. Everything else is blocked.">
          Can reach:{" "}
          {reachable.from_code?.length
            ? reachable.from_code.map((h) => (
                <code key={h} className="trace-tool" title={reachable.from_code_registered?.includes(h) ? "In the egress registry" : "Allowed for this agent's runs"}>
                  {h}{reachable.from_code_registered?.includes(h) ? " ✓" : ""}
                </code>))
            : <span>no sites from its code</span>}
          {reachable.registered?.length > 0 && <span> · registry: {reachable.registered.length} site{reachable.registered.length === 1 ? "" : "s"}</span>}
          {reachable.defaults?.length > 0 && <span> · always: {reachable.defaults.join(", ")}</span>}
        </p>
      )}
      {!execution && !running && (
        <p className="muted small">
          Runs the agent for real in the sandbox: it calls Claude and its tools' APIs. Usually takes a few seconds.
        </p>
      )}
      {running && (
        <p className="muted small">
          {execution.question ? `Asking revision ${execution.revision}: “${execution.question}”` : `Running revision ${execution.revision}`}
          {" "}for {duration(execution.started_at)}…
        </p>
      )}
      {execution?.state === "done" && (
        <>
          {execution.question && <p className="small"><span className="muted">Asked:</span> “{execution.question}”</p>}
          <p className="small">
            {execution.exit_code === 0 ? "Finished" : execution.exit_code == null ? "Did not finish" : `Crashed (exit code ${execution.exit_code})`}
            {execution.duration_ms != null && ` in ${duration(0, execution.duration_ms)}`}
            <span className="muted"> · {new Date(execution.created_at).toLocaleTimeString()}</span>
          </p>
          {execution.stdout && (<><div className="muted small">Output</div><pre className="log-pre">{execution.stdout}</pre></>)}
          <RunTrace trace={execution.trace} costUsd={execution.cost_usd} />
          {execution.stderr && (<><div className="muted small">Errors</div><pre className="log-pre error-text">{execution.stderr}</pre></>)}
          {crashed && onUseAsFeedback && execution.stderr && (
            <button className="small-btn" onClick={() => onUseAsFeedback(crashFeedback(execution.stderr))}>
              Use as feedback ↑
            </button>
          )}
        </>
      )}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

// A failed build (for example a model call timed out) can continue from the step that
// failed: everything before it was saved.
function RetryNotice({ runId }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const retry = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.retryRun(runId);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <div className="notice bad">
      This build failed. The Logs tab (Errors) shows why.
      <div className="row">
        <button className="primary" disabled={busy} onClick={retry}>{busy ? "Retrying…" : "Retry from the failed step"}</button>
        {error && <span className="error">{error}</span>}
      </div>
    </div>
  );
}
