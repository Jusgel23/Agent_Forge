// A finished agent, ready to use. Report agents lead with their latest report as a live
// card; ask-anything agents lead with a chat. A collapsible side panel holds its data, the
// "Every update" questions, and pinned answers. Editing lives in the workspace (#/builds/<id>).

import { useCallback, useEffect, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Check, Copy, Download, FileText, LayoutPanelTop, Loader2, MessageSquare, MessageSquarePlus, MoreHorizontal, PanelRight, Pencil, Pin, PinOff,
  Play, Wand2, X,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { timeAgo } from "../shared.jsx";
import Answer from "../Answer.jsx";
import { BuildChip } from "../ui.jsx";
import { FilesSection, triggerText } from "../build/DataTab.jsx";
import { displayName } from "../build/Header.jsx";
import { exampleQuestions, purposeLine } from "../build/plan.js";
import { Composer, MessageList, suggestionsFor, useChat } from "./Chat.jsx";
import ReportView, { useReports } from "./ReportView.jsx";

const RAIL_KEY = "forge.app.rail";

export default function AgentApp({ runId }) {
  const [run, setRun] = useState(null);
  const [draft, setDraft] = useState("");
  const [rail, setRail] = useState(() => {
    const saved = localStorage.getItem(RAIL_KEY);
    return saved == null ? window.innerWidth >= 1400 : saved === "1";
  });
  const [askOpen, setAskOpen] = useState(false);
  const chat = useChat(runId);
  const reportsState = useReports(runId, run?.agent?.report_running);

  useEffect(() => api.watchRun(runId, (update) => setRun({ ...update, run_id: runId })), [runId]);
  // Settings saved here show at once; the event stream catches up after.
  const applySettings = (agent) => setRun((r) => ({ ...r, agent: { ...r.agent, ...agent } }));
  useEffect(() => localStorage.setItem(RAIL_KEY, rail ? "1" : "0"), [rail]);

  if (!run) return <div className="agent-app"><span className="skeleton" style={{ height: 60 }} /><span className="skeleton mt" style={{ height: 300 }} /></div>;

  const name = displayName(run);
  const purpose = purposeLine(run.scope);
  const files = run.files ?? [];
  const suggestions = suggestionsFor(run, exampleQuestions(run.scope));
  const reportMode = run.agent?.mode === "report";
  const pinned = chat.data?.pinned ?? [];
  const steps = run.routine_steps ?? [];
  // Report agents without data, routine or pins don't need the side panel at all.
  const hasPanel = !reportMode || files.length > 0 || steps.length > 0 || pinned.length > 0;
  const showRail = rail && hasPanel;
  const setMode = async (mode) => {
    try {
      applySettings(await api.agentSettings(runId, { mode }));
      toast.success(mode === "report" ? "Showing as a report card" : mode === "ask" ? "Showing as a chat" : "The plan decides how it's shown");
    } catch (e) {
      toast.error(e.message);
    }
  };

  return (
    <div className={`agent-app ${showRail ? "with-rail" : ""} ${reportMode ? "report-mode" : ""}`}>
      <header className="app-header">
        <BuildChip description={run.description} />
        <div className="app-title">
          <h1 className="clamp-1" title={run.description}>{name}</h1>
          <div className="app-sub">
            {purpose && <span className="clamp-1">{purpose}</span>}
            {files.length > 0 && (
              <button className="meta-file" onClick={() => setRail(true)} title={files.map((f) => f.filename).join(", ")}>
                <FileText />{files.length === 1 ? files[0].filename : `${files.length} files`}
              </button>
            )}
          </div>
        </div>
        <div className="app-actions">
          {run.status !== "approved" && <span className="pill tone-amber"><span className="dot" />Not approved yet</span>}
          <a className="btn" href={`#/builds/${runId}`}><Pencil />Edit agent</a>
          {hasPanel && (
            <button className={`icon-btn rail-toggle ${showRail ? "on" : ""}`} onClick={() => setRail(!rail)}
                    aria-pressed={showRail} aria-label={showRail ? "Hide side panel" : "Show side panel"} title="Data, every update, pinned"><PanelRight /></button>
          )}
          <AppMenu run={run} onNew={chat.startNew} onMode={setMode} />
        </div>
      </header>

      <div className="app-body">
        {reportMode ? (
          <main className="report-col">
            <ReportView runId={runId} run={run} name={name} purpose={purpose} reportsState={reportsState} onSettings={applySettings} />
            {askOpen ? (
              <section className="ask-section">
                <div className="ask-head">
                  <h4>Ask something else</h4>
                  <button className="link inline small" onClick={() => setAskOpen(false)}>Hide</button>
                </div>
                <MessageList chat={chat} run={run} runId={runId} name={name} suggestions={suggestions} onSuggest={setDraft} />
                <Composer chat={chat} run={run} draft={draft} setDraft={setDraft} />
              </section>
            ) : (
              <button className="link ask-link" onClick={() => setAskOpen(true)}><MessageSquare />Ask something else</button>
            )}
          </main>
        ) : (
          <main className="chat-col">
            <MessageList chat={chat} run={run} runId={runId} name={name} suggestions={suggestions} onSuggest={setDraft} />
            <Composer chat={chat} run={run} draft={draft} setDraft={setDraft} />
          </main>
        )}
        {showRail && (
          <>
            <div className="rail-backdrop" onClick={() => setRail(false)} aria-hidden="true" />
            <aside className="app-rail" aria-label="Agent panel">
              <button className="icon-btn rail-close" onClick={() => setRail(false)} aria-label="Close panel"><X /></button>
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

function AppMenu({ run, onNew, onMode }) {
  const mode = run.agent?.mode;
  const copy = () => {
    navigator.clipboard.writeText(run.code ?? "");
    toast.success("Code copied");
  };
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button className="icon-btn more-btn" aria-label="More actions"><MoreHorizontal /></button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align="end" sideOffset={6}>
          {mode === "report"
            ? <DropdownMenu.Item className="menu-item" onSelect={() => onMode("ask")}><MessageSquare />Show as chat</DropdownMenu.Item>
            : <DropdownMenu.Item className="menu-item" onSelect={() => onMode("report")}><LayoutPanelTop />Show as report card</DropdownMenu.Item>}
          {run.agent?.mode_source === "you" && (
            <DropdownMenu.Item className="menu-item" onSelect={() => onMode("auto")}><Wand2 />Let the plan decide</DropdownMenu.Item>
          )}
          {mode !== "report" && <DropdownMenu.Item className="menu-item" onSelect={onNew}><MessageSquarePlus />New conversation</DropdownMenu.Item>}
          <DropdownMenu.Separator className="menu-sep" />
          {run.code && (
            <>
              <DropdownMenu.Item className="menu-item" asChild><a href={api.exportUrl(run.run_id)}><Download />Download .zip</a></DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" onSelect={copy}><Copy />Copy code</DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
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
      <div className="rail-actions">
        <button className="small-btn" disabled={busy || running} onClick={runNow}>{running ? <Loader2 className="spin" /> : <Play />}{running ? "Running…" : "Run now"}</button>
        <a className="link-quiet small" href={`#/builds/${runId}/data`}>Reports and editing</a>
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
