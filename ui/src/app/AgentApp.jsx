// The Use tab of an approved agent (#/agents/<id>/use). Report agents lead with their latest
// report as a live card; ask-anything agents lead with a chat. A collapsible side panel holds
// its data, the "Every update" questions, and pinned answers. The page (RunView.jsx) owns the
// header, the tabs, and the side panel's open state.

import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, MessageSquare, Pin, PinOff, Play, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { agentHref } from "../router.js";
import { timeAgo } from "../shared.jsx";
import Answer from "../Answer.jsx";
import { useCanEdit } from "../auth.jsx";
import { FilesSection, triggerText } from "../build/DataTab.jsx";
import { displayName } from "../build/Header.jsx";
import { ImprovePrompt } from "../build/Rating.jsx";
import { exampleQuestions, purposeLine } from "../build/plan.js";
import { Composer, MessageList, suggestionsFor } from "./Chat.jsx";
import ReportView, { useReports } from "./ReportView.jsx";
import LiveProgress from "../live.jsx";

const RAIL_KEY = "forge.app.rail";

// The side panel's open state (remembered), and whether this agent needs one at all.
export function useRail(run, chat) {
  const [rail, setRail] = useState(() => {
    const saved = localStorage.getItem(RAIL_KEY);
    return saved == null ? window.innerWidth >= 1400 : saved === "1";
  });
  useEffect(() => localStorage.setItem(RAIL_KEY, rail ? "1" : "0"), [rail]);
  const reportMode = run?.agent?.mode === "report";
  const files = run?.files ?? [];
  const steps = run?.routine_steps ?? [];
  const pinned = chat.data?.pinned ?? [];
  // Report agents without data, routine or pins don't need the side panel at all.
  const hasPanel = !reportMode || files.length > 0 || steps.length > 0 || pinned.length > 0;
  return { rail, setRail, hasPanel, show: rail && hasPanel };
}

export default function AgentUse({ runId, run, chat, rail, onSettings, onOpenSettings }) {
  const [draft, setDraft] = useState("");
  const [askOpen, setAskOpen] = useState(false);
  const canEdit = useCanEdit();
  const reportsState = useReports(runId, run?.agent?.report_running);

  const name = displayName(run);
  const purpose = purposeLine(run.scope);
  const files = run.files ?? [];
  const suggestions = suggestionsFor(run, exampleQuestions(run.scope));
  const reportMode = run.agent?.mode === "report";
  const pinned = chat.data?.pinned ?? [];
  const steps = run.routine_steps ?? [];
  const showRail = rail.show;
  // A suggested question is sent right away, like typing it and pressing Enter.
  const askSuggestion = (q) => { if (!chat.running) chat.send(q, null); };

  return (
    <div className={`agent-app agent-use ${showRail ? "with-rail" : ""} ${reportMode ? "report-mode" : ""}`}>
      {run.agent?.budget?.reached && (
        <p className="calm-banner warn">
          This agent reached its monthly budget. {canEdit ? <>Raise it in <button className="link inline" onClick={onOpenSettings}>Settings</button>.</> : "Ask an admin to raise it."}
        </p>
      )}
      <ImprovePrompt runId={runId} run={run} />

      <div className="app-body">
        {reportMode ? (
          <main className="report-col">
            <ReportView runId={runId} run={run} name={name} purpose={purpose} reportsState={reportsState} onSettings={onSettings} />
            {askOpen ? (
              <section className="ask-section">
                <div className="ask-head">
                  <h4>Ask something else</h4>
                  <button className="link inline small" onClick={() => setAskOpen(false)}>Hide</button>
                </div>
                <MessageList chat={chat} run={run} runId={runId} name={name} suggestions={suggestions} onSuggest={askSuggestion} />
                <Composer chat={chat} run={run} draft={draft} setDraft={setDraft} />
              </section>
            ) : (
              <button className="link ask-link" onClick={() => setAskOpen(true)}><MessageSquare />Ask something else</button>
            )}
          </main>
        ) : (
          <main className="chat-col">
            <MessageList chat={chat} run={run} runId={runId} name={name} suggestions={suggestions} onSuggest={askSuggestion} />
            <Composer chat={chat} run={run} draft={draft} setDraft={setDraft} />
          </main>
        )}
        {showRail && (
          <>
            <div className="rail-backdrop" onClick={() => rail.setRail(false)} aria-hidden="true" />
            <aside className="app-rail" aria-label="Agent panel">
              <button className="icon-btn rail-close" onClick={() => rail.setRail(false)} aria-label="Close panel"><X /></button>
              {(!reportMode || files.length > 0) && (
                <RailSection title="Data"><FilesSection runId={runId} files={files} onRoutineStarted={() => {}} /></RailSection>
              )}
              {(!reportMode || steps.length > 0) && <RailSection title="Every update"><EveryUpdate runId={runId} run={run} /></RailSection>}
              {(!reportMode || pinned.length > 0) && (
                <RailSection title="Pinned"><Pinned pinned={pinned} onUnpin={(p) => chat.pin(p, false)} /></RailSection>
              )}
            </aside>
          </>
        )}
      </div>
    </div>
  );
}

function RailSection({ title, children }) {
  return <section className="rail-section"><h4>{title}</h4>{children}</section>;
}

function EveryUpdate({ runId, run }) {
  const steps = run.routine_steps ?? [];
  const [reports, setReports] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.routineRuns(runId).then(setReports).catch(() => setReports([])), [runId]);
  useEffect(() => { load(); }, [load]);
  const latest = reports?.[0];
  const running = !!run.routine_running || latest?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [running, load]);

  const runNow = async () => {
    setBusy(true);
    try {
      await api.runRoutine(runId);
      toast.success("Running your questions…");
      load();
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };

  if (!steps.length) {
    return <p className="muted small">No questions yet. Use “Ask this after every update” on an answer to add one.</p>;
  }
  return (
    <div className="every-update">
      <ol className="rail-steps">{steps.map((s, i) => <li key={i}><span className="routine-n">{i + 1}</span><span>{s}</span></li>)}</ol>
      {latest && (
        <p className="small rail-report">
          {running ? <Loader2 className="spin" /> : latest.status === "failed" ? <X className="error" /> : <Check className="ok-text" />}
          <span>{triggerText(latest)} · {timeAgo(latest.created_at)}</span>
        </p>
      )}
      {running && <LiveProgress runId={runId} label="Answering your questions" since={latest?.created_at} steps={false} className="rail-live" />}
      <div className="rail-actions">
        <button className="small-btn edit-only" disabled={busy || running} onClick={runNow}>{running ? <Loader2 className="spin" /> : <Play />}{running ? "Running…" : "Run now"}</button>
        <a className="link-quiet small" href={agentHref(runId, "data")}>Reports and editing</a>
      </div>
    </div>
  );
}

function Pinned({ pinned, onUnpin }) {
  const [open, setOpen] = useState(null);
  if (!pinned.length) return <p className="muted small">Pin an answer to keep it here.</p>;
  return (
    <ul className="pinned-list">
      {pinned.map((p) => (
        <li key={p.id} className={open === p.id ? "open" : ""}>
          <button className="pinned-head" onClick={() => setOpen(open === p.id ? null : p.id)} aria-expanded={open === p.id}>
            <Pin aria-hidden="true" />
            <span className="clamp-2">{p.question || p.content.slice(0, 80)}</span>
          </button>
          {open === p.id && (
            <div className="pinned-body">
              <Answer text={p.content} className="plain compact" />
              <button className="quiet-action" onClick={() => onUnpin(p)}><PinOff />Unpin</button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
