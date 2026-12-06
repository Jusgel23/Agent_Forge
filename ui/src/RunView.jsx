// One build, as a guided flow: 1 what it will do (or live progress), 2 try it,
// 3 approve or ask for changes. Everything technical (code, checks, sites, knowledge,
// thinking, logs) sits in a Details section that starts closed. Live updates come from
// the server's event stream.

import { useEffect, useRef, useState } from "react";
import {
  Bot, Check, ChevronDown, Code2, GitBranch, Download, Globe, Loader2, MessageSquare, Pause, Play, RotateCcw,
  ScrollText, ShieldAlert, ShieldCheck, Sparkles, X,
} from "lucide-react";
import { api } from "./api.js";
import { openBuild } from "./router.js";
import { CopyButton, StatusBadge, duration, useTick } from "./shared.jsx";
import ThinkingPanel from "./Thinking.jsx";
import RunTrace from "./RunTrace.jsx";
import LogsView from "./LogsView.jsx";
import { KnowledgeMatches } from "./Knowledge.jsx";
import WorkflowGraph, { workflowSteps } from "./WorkflowGraph.jsx";
import { BuildChip, STEP_LABELS, money, needsFixing } from "./ui.jsx";

const PLAN_PREVIEW_LINES = 6;

// The last run was of the code you have now.
const triedCurrent = (run) => run.execution?.state === "done" && run.execution.revision === run.revision;

export default function RunView({ runId, section, onChange, onOpenBuild }) {
  const [run, setRun] = useState(null);
  const [draft, setDraft] = useState("");   // feedback text; the Try it panel can fill it from a crashed run
  const [detailsTab, setDetailsTab] = useState(section === "logs" ? "logs" : null);
  const tryRef = useRef(null);
  const feedbackRef = useRef(null);
  const detailsRef = useRef(null);

  useEffect(() => {
    let lastStatus = null;
    return api.watchRun(runId, (update) => {
      setRun(update);
      if (update.status !== lastStatus) {
        lastStatus = update.status;
        onChange(); // refresh badges and lists
      }
    });
  }, [runId]);

  // Deep links: #/builds/<id>/try and #/builds/<id>/logs
  const loaded = run != null;
  useEffect(() => {
    if (!loaded) return;
    const target = section === "try" ? tryRef.current : section === "logs" ? detailsRef.current : null;
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [loaded, section]);

  useTick(run?.status === "running" || run?.execution?.state === "running");

  if (!run) return <RunSkeleton />;

  const useAsFeedback = (text) => {
    setDraft(text);
    setTimeout(() => feedbackRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
  };
  const openLogs = () => {
    setDetailsTab("logs");
    setTimeout(() => detailsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };

  return (
    <section className="run-view guided">
      <header className="run-header">
        <BuildChip description={run.description} size="lg" />
        <div className="run-header-main">
          <h2 className="clamp-3" title={run.description}>{run.description}</h2>
          <div className="row">
            <StatusBadge status={run.status} />
            <span className="muted small">version {run.revision} · started {new Date(run.started_at).toLocaleString()}</span>
            {run.cost_usd > 0 && (
              <span className="muted small"
                    title={`Estimated from token counts × list price. Building: $${(run.build_cost_usd ?? 0).toFixed(4)}, Try it runs: $${(run.run_cost_usd ?? 0).toFixed(4)}`}>
                · about {money(run.cost_usd)} so far
              </span>
            )}
          </div>
        </div>
        <StepIndicator run={run} />
      </header>

      <FlowSection n={1} title={run.status === "running" && !run.code ? "Building it" : "What it will do"}>
        <PlanSection run={run} />
      </FlowSection>

      <FlowSection n={2} title="Try it" ref={tryRef}>
        {run.code
          ? <RunPanel runId={runId} execution={run.execution} buildBusy={run.status === "running"} currentRevision={run.revision}
                      onUseAsFeedback={run.waiting_for_feedback || run.status === "approved" ? useAsFeedback : null} />
          : <p className="muted">You can try it as soon as the first version is written.</p>}
      </FlowSection>

      <FlowSection n={3} title={run.status === "approved" ? "Done" : "Happy with it?"} ref={feedbackRef}>
        <Decision run={run} runId={runId} draft={draft} setDraft={setDraft} openLogs={openLogs} />
      </FlowSection>

      <Details ref={detailsRef} run={run} runId={runId} tab={detailsTab} setTab={setDetailsTab} onOpenBuild={onOpenBuild} />
    </section>
  );
}

function FlowSection({ n, title, ref, children }) {
  return (
    <section className="flow-section card" ref={ref}>
      <header className="flow-head"><span className="flow-n">{n}</span><h3>{title}</h3></header>
      {children}
    </section>
  );
}

// 1 Plan, 2 Try it, 3 Approve
function StepIndicator({ run }) {
  let current;
  if (run.status === "approved") current = 4;
  else if (run.status === "awaiting_feedback") current = triedCurrent(run) ? 3 : 2;
  else current = 1;
  const broken = needsFixing(run.status);
  return (
    <ol className="stepper" aria-label="Progress">
      {["Plan", "Try it", "Approve"].map((label, i) => {
        const n = i + 1;
        const state = n < current ? "done" : n === current ? (broken ? "broken" : "current") : "todo";
        return (
          <li key={label} className={`stepper-item ${state}`} aria-current={state === "current" ? "step" : undefined}>
            <span className="stepper-dot">{state === "done" ? <Check /> : state === "broken" ? <X /> : n}</span>
            <span className="stepper-label">{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function PlanSection({ run }) {
  const [full, setFull] = useState(false);
  const building = run.status === "running";
  // The plan is written in markdown; show it as plain text.
  const plan = (run.scope ?? "").replace(/\*\*/g, "").replace(/^#{1,6}\s*/gm, "").replace(/`/g, "").trim();
  const lines = plan.split("\n");
  const long = lines.length > PLAN_PREVIEW_LINES;
  return (
    <>
      <Shape sandbox={run.sandbox} />
      {building && <Steps steps={run.steps} />}
      {run.scope ? (
        <div className={building ? "plan-wrap mt" : "plan-wrap"}>
          {building && <div className="faint tiny">The plan so far</div>}
          <pre className="plan friendly-plan">{full || !long ? plan : lines.slice(0, PLAN_PREVIEW_LINES).join("\n")}</pre>
          {long && (
            <button className="link show-more" onClick={() => setFull(!full)}>
              <ChevronDown className={full ? "flip" : ""} />{full ? "Show less" : "Show full plan"}
            </button>
          )}
        </div>
      ) : !building && <p className="muted small">No plan was saved for this build.</p>}
    </>
  );
}

// "Workflow · 3 steps" with its flow diagram, or "Single agent". Known once the code is checked.
function Shape({ sandbox }) {
  if (!sandbox?.kind) return null;
  if (sandbox.kind !== "workflow") {
    return <div className="shape-label"><Bot aria-hidden="true" />Single agent</div>;
  }
  const n = workflowSteps(sandbox.graph).length;
  return (
    <div className="shape">
      <div className="shape-label"><GitBranch aria-hidden="true" />Workflow · {n} step{n === 1 ? "" : "s"}</div>
      <WorkflowGraph graph={sandbox.graph} />
    </div>
  );
}

function Decision({ run, runId, draft, setDraft, openLogs }) {
  if (run.waiting_for_feedback) {
    return <FeedbackBox runId={runId} text={draft} setText={setDraft}
                        lastRunCrashed={run.execution?.state === "done" && run.execution.exit_code !== 0 && run.execution.revision === run.revision} />;
  }
  if (run.status === "approved") {
    return (
      <>
        <div className="notice ok done-notice">
          <Check aria-hidden="true" />
          <div>
            This agent is done. Download it from <a href="#/agents">My agents</a> or the Details below.
            {run.registry_outcome?.added?.length > 0 && (
              <div className="small">Your other agents can now use the websites it uses: {run.registry_outcome.added.join(", ")}.</div>
            )}
          </div>
        </div>
        <FeedbackBox runId={runId} text={draft} setText={setDraft} reopen />
      </>
    );
  }
  if (needsFixing(run.status)) return <RetryNotice runId={runId} status={run.status} description={run.description} openLogs={openLogs} />;
  return <p className="muted">When it's ready, you can approve it here or ask for changes.</p>;
}

const STEP_ICONS = {
  running: <Loader2 className="spin" />,
  done: <Check />,
  failed: <X />,
  waiting_for_feedback: <Pause />,
  interrupted: <RotateCcw />,
};

function RunSkeleton() {
  return (
    <section className="run-view guided">
      <header className="run-header">
        <span className="skeleton" style={{ width: 44, height: 44, borderRadius: 12 }} />
        <div className="run-header-main">
          <span className="skeleton" style={{ width: "60%", height: 22 }} />
          <span className="skeleton mt" style={{ width: "35%", height: 14 }} />
        </div>
      </header>
      {[120, 180, 140].map((h, i) => <div key={i} className="card flow-section"><span className="skeleton" style={{ height: h }} /></div>)}
    </section>
  );
}

const SEVERITY = ["done", "waiting_for_feedback", "running", "interrupted", "failed"];
const stepMs = (s) => (s.finished_at ? new Date(s.finished_at) : new Date()) - new Date(s.started_at);

// Each run of consecutive tryit_* steps (one Try it run) becomes a single "Test run" row:
// the worst status of the group, and the sum of their durations.
function collapseTestRuns(steps) {
  const out = [];
  for (const step of steps) {
    const prev = out[out.length - 1];
    if (!step.node.startsWith("tryit_")) out.push(step);
    else if (prev?.node === "tryit" && !prev.complete) {
      if (SEVERITY.indexOf(step.status) > SEVERITY.indexOf(prev.status)) prev.status = step.status;
      prev.ms += stepMs(step);
      prev.complete = step.node === "tryit_record";
    } else {
      out.push({ id: step.id, node: "tryit", status: step.status, ms: stepMs(step), complete: step.node === "tryit_record" });
    }
  }
  return out;
}

function Steps({ steps }) {
  if (!steps.length) return <p className="muted small">Getting started…</p>;
  const rows = collapseTestRuns(steps);
  const lastWaiting = rows.findLastIndex((s) => s.status === "waiting_for_feedback");
  return (
    <ol className="steps">
      {rows.map((step, i) => (
        <li key={step.id} className={`step step-${step.status}`}>
          <span className="step-icon">{STEP_ICONS[step.status] ?? <span className="step-bullet" />}</span>
          <span className="step-name">{STEP_LABELS[step.node] ?? step.node}{step.status === "running" ? "…" : ""}</span>
          <span className="muted small">
            {step.status === "waiting_for_feedback" ? (i === lastWaiting ? "waiting" : "paused")
              : step.status === "interrupted" ? "restarted"
              : step.ms != null ? duration(0, step.ms) : duration(step.started_at, step.finished_at)}
          </span>
        </li>
      ))}
    </ol>
  );
}

// Everything technical, closed by default.
const DETAIL_TABS = [
  { key: "steps", label: "Steps", icon: ScrollText, has: (r) => r.steps?.length > 0 },
  { key: "code", label: "Code", icon: Code2, has: (r) => !!r.code },
  { key: "check", label: "Safety check", icon: ShieldCheck, has: (r) => !!r.sandbox },
  { key: "sites", label: "Sites", icon: Globe, has: (r) => !!r.reachable_sites || !!r.registry_outcome },
  { key: "knew", label: "What it already knew", icon: Sparkles, has: (r) => r.known_matches != null },
  { key: "thinking", label: "Thinking", icon: MessageSquare, has: (r) => r.thinking?.length > 0 },
  { key: "logs", label: "Logs", icon: ScrollText, has: () => true },
];

function Details({ run, runId, tab, setTab, onOpenBuild, ref }) {
  const tabs = DETAIL_TABS.filter((t) => t.has(run));
  const active = tabs.some((t) => t.key === tab) ? tab : tabs[0].key;
  return (
    <details className="card details-section" ref={ref} open={tab != null || undefined}
             onToggle={(e) => setTab(e.currentTarget.open ? active : null)}>
      <summary>
        <h3>Details</h3>
        <span className="muted small"> · code, safety check, sites, thinking and logs</span>
      </summary>
      <nav className="tabs details-tabs" aria-label="Details">
        {tabs.map(({ key, label, icon: Icon }) => (
          <button key={key} className={active === key ? "active" : ""} onClick={() => setTab(key)}><Icon />{label}</button>
        ))}
      </nav>
      <div className="details-body">
        {active === "steps" && <Steps steps={run.steps} />}
        {active === "code" && (
          <div>
            <div className="panel-head">
              <span className="muted small">The agent's code (agent.py)</span>
              <div className="row tight">
                <CopyButton text={run.code} />
                <a className="small-btn btn" href={api.exportUrl(runId)} title="agent.py + requirements.txt + README.md"><Download />Download .zip</a>
              </div>
            </div>
            <pre className="code">{run.code}</pre>
          </div>
        )}
        {active === "check" && <Sandbox sandbox={run.sandbox} />}
        {active === "sites" && <ReachableSites reachable={run.reachable_sites} outcome={run.registry_outcome} />}
        {active === "knew" && <KnowledgeMatches matches={run.known_matches} onOpenBuild={onOpenBuild} />}
        {active === "thinking" && <ThinkingPanel calls={run.thinking} live={run.status === "running"} />}
        {active === "logs" && <LogsView runId={runId} />}
      </div>
    </details>
  );
}

function ReachableSites({ reachable, outcome }) {
  return (
    <div className="small">
      <p className="muted">
        A run can reach the default sites, the egress registry, and every host written as a URL in this code. Everything else is blocked.
      </p>
      {reachable && (
        <>
          <div className="muted tiny">From its code</div>
          <p>
            {reachable.from_code?.length
              ? reachable.from_code.map((h) => (
                  <code key={h} className="trace-tool" title={reachable.from_code_registered?.includes(h) ? "In the egress registry" : "Allowed for this agent's runs"}>
                    {h}{reachable.from_code_registered?.includes(h) ? " ✓" : ""}
                  </code>))
              : <span className="muted">no sites from its code</span>}
          </p>
          {reachable.registered?.length > 0 && <p className="muted">Egress registry: {reachable.registered.length} site{reachable.registered.length === 1 ? "" : "s"}</p>}
          {reachable.defaults?.length > 0 && <p className="muted">Always allowed: {reachable.defaults.join(", ")}</p>}
        </>
      )}
      {outcome?.added?.length > 0 && <p>Added to the egress registry on approval: {outcome.added.join(", ")}.</p>}
      {outcome && !outcome.added?.length && outcome.reason && <p className="muted">Egress registry: nothing added; {outcome.reason}</p>}
    </div>
  );
}

function Sandbox({ sandbox }) {
  return (
    <div className={`panel sandbox ${sandbox.ok ? "ok" : "bad"}`}>
      <div className="card-title">
        {sandbox.ok ? <ShieldCheck className="h-icon ok" aria-hidden="true" /> : <ShieldAlert className="h-icon bad" aria-hidden="true" />}
        <h3>Sandbox check: {sandbox.ok ? "passed" : `failed at "${sandbox.stage}"`}</h3>
      </div>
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

// The review box. `reopen`: the build is approved; feedback starts another version.
// `lastRunCrashed`: approving asks for a second click first.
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
    <div className="feedback-box">
      <p className="muted small">
        {reopen
          ? "Want something changed? Describe it and Agent Forge builds a new version."
          : "Tried it? If it does what you want, approve it. If not, say what to change and it will build a new version."}
        {" "}Specific works best (“also give the wind speed”).
      </p>
      <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)}
                placeholder={reopen ? "What should change?" : "What should change? (leave empty to just approve)"} />
      <div className="row">
        {!reopen && (
          <button className="approve big-approve" disabled={busy} onClick={approve}>
            <Check />{confirmApprove ? "The last try crashed. Approve anyway?" : "Approve"}
          </button>
        )}
        <button className={reopen ? "primary" : ""} disabled={busy || !text.trim()} onClick={() => send(false)}>
          <MessageSquare />Ask for changes
        </button>
        {error && <span className="error">{error}</span>}
      </div>
    </div>
  );
}

// Turns a crashed run into feedback for the next version: the final error line, and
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

// Runs the agent for real in the sandbox: its main(), or one question.
function RunPanel({ runId, execution, buildBusy, currentRevision, onUseAsFeedback }) {
  const [error, setError] = useState(null);
  const [question, setQuestion] = useState("");
  const running = execution?.state === "running";
  const done = execution?.state === "done";
  const crashed = done && execution.exit_code !== 0;
  const sameCode = done && execution.revision === currentRevision;

  const start = async (q) => {
    setError(null);
    try {
      await api.executeRun(runId, q);
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <div className={`run-panel-body ${done ? (crashed ? "bad" : "ok") : ""}`}>
      <div className="try-row">
        <input className="question" value={question} onChange={(e) => setQuestion(e.target.value)}
               placeholder="Ask it something, or leave empty to run its example"
               onKeyDown={(e) => e.key === "Enter" && question.trim() && !running && !buildBusy && start(question.trim())} />
        <button className="primary" disabled={running || buildBusy} onClick={() => start(question.trim())}>
          {running ? <Loader2 className="spin" /> : <Play />}{running ? "Running…" : question.trim() ? "Ask" : "Run"}
        </button>
      </div>
      {buildBusy && <p className="muted small">It's still building. You can try it when this version is ready.</p>}
      {!execution && !running && !buildBusy && (
        <p className="muted small">It runs for real, safely, and usually answers in a few seconds.</p>
      )}
      {running && (
        <p className="muted small live-line">
          <Loader2 className="spin" />{execution.question ? `Asking: “${execution.question}”` : "Running its example"} · {duration(execution.started_at)}
        </p>
      )}
      {crashed && sameCode && !execution.question && (
        <p className="notice bad small">
          This version crashed, so running it again gives the same result. Use “Ask to fix this” below to get a new version first.
        </p>
      )}
      {done && !sameCode && execution.revision != null && (
        <p className="muted small">This result is from version {execution.revision}. The agent is now at version {currentRevision}.</p>
      )}
      {done && (
        <div className="answer-wrap">
          <div className="answer-meta small">
            {execution.exit_code === 0
              ? <span className="ok-text"><Check />Worked</span>
              : <span className="error"><X />{execution.exit_code == null ? "Didn't finish" : "Crashed"}</span>}
            {execution.question && <span className="muted clamp-1">You asked: “{execution.question}”</span>}
            <span className="faint">
              {execution.duration_ms != null && `${duration(0, execution.duration_ms)} · `}{new Date(execution.created_at).toLocaleTimeString()}
            </span>
          </div>
          {execution.stdout && <pre className="answer">{execution.stdout}</pre>}
          {execution.stderr && (
            <details className="what-went-wrong" open={crashed}>
              <summary className="small">{crashed ? "What went wrong" : "Warnings"}</summary>
              <pre className="log-pre error-text">{execution.stderr}</pre>
            </details>
          )}
          {crashed && onUseAsFeedback && execution.stderr && (
            <button className="small-btn" onClick={() => onUseAsFeedback(crashFeedback(execution.stderr))}>
              <RotateCcw />Ask to fix this
            </button>
          )}
          <RunTrace trace={execution.trace} costUsd={execution.cost_usd} label="See how it got this answer" defaultOpen={false} />
        </div>
      )}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

// A failed or interrupted build continues from the step that stopped: everything before it
// was saved. Very old interrupted builds have nothing saved (409); those can only be built again.
function RetryNotice({ runId, status, description, openLogs }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [nothingSaved, setNothingSaved] = useState(false);
  const retry = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.retryRun(runId);
    } catch (e) {
      if (e.status === 409 && status === "interrupted") setNothingSaved(true);
      else setError(e.message);
      setBusy(false);
    }
  };
  const again = async () => {
    setBusy(true);
    setError(null);
    try {
      const { run_id } = await api.startRun(description);
      openBuild(run_id);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <div className="notice bad">
      {nothingSaved
        ? "This build is too old to pick up where it stopped. You can build it again from the same description."
        : `This build ${status === "interrupted" ? "was interrupted" : "stopped"} before it finished. Try again from where it stopped; nothing done so far is lost.`}
      <div className="row">
        {nothingSaved
          ? <button className="primary" disabled={busy} onClick={again}><RotateCcw />{busy ? "Starting…" : "Build it again"}</button>
          : <button className="primary" disabled={busy} onClick={retry}><RotateCcw />{busy ? "Retrying…" : "Try again"}</button>}
        <button className="link inline" onClick={openLogs}>See what went wrong</button>
        {error && <span className="error">{error}</span>}
      </div>
    </div>
  );
}
