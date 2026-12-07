// Live progress for an agent's runs in progress (chat replies, reports, Try it, routines,
// tests): GET /runs/<id>/live polled every second, a calm one-line status ("Calling get
// games…"), an expandable list of the steps so far, and Stop.

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Loader2, PenLine, Sparkles, Square, Wrench } from "lucide-react";
import { toast } from "sonner";
import { api } from "./api.js";
import { duration, useTick } from "./shared.jsx";

// A run that was stopped with Stop ends with this error.
export const stoppedByYou = (error) => /stopped by you/i.test(String(error ?? ""));

export const toolName = (name = "") => name.replace(/_/g, " ").replace(/\s+/g, " ").trim();
const agentName = (name = "") => toolName(name).replace(/^\w/, (c) => c.toUpperCase());

// One event as a short sentence.
export function describe(event) {
  if (!event) return null;
  switch (event.type) {
    case "tool_start": return `Calling ${toolName(event.tool)}…`;
    case "tool_end": return `Got results from ${toolName(event.tool)}`;
    case "thinking": return "Thinking it through…";
    case "writing": return "Writing the answer…";
    case "agent_start": return event.agent ? `${agentName(event.agent)} is starting…` : "Starting…";
    case "agent_end": return event.agent ? `${agentName(event.agent)} finished` : "Wrapping up…";
    default: return null;
  }
}

// Polls /live while `active`. Keeps each run's events (only new ones are fetched, using
// each run's `next`), and drops runs that finished.
export function useLive(runId, active = true, interval = 1000) {
  const [state, setState] = useState({ running: false, runs: [] });
  const store = useRef(new Map());
  useEffect(() => {
    store.current = new Map();
    setState({ running: false, runs: [] });
    if (!active || !runId) return;
    let stopped = false;
    let timer;
    const tick = async () => {
      try {
        const since = [...store.current.values()].map((r) => `${r.run_key}:${r.next}`).join(",");
        const res = await api.live(runId, since);
        if (stopped) return;
        const next = new Map();
        for (const r of res.runs ?? []) {
          const prev = store.current.get(r.run_key);
          const events = [...(prev?.events ?? []), ...(r.events ?? [])];
          next.set(r.run_key, { run_key: r.run_key, started_at: r.started_at, running: r.running, events, next: r.next ?? events.length });
        }
        store.current = next;
        setState({ running: !!res.running, runs: [...next.values()] });
      } catch {}
      if (!stopped) timer = setTimeout(tick, interval);
    };
    tick();
    return () => { stopped = true; clearTimeout(timer); };
  }, [runId, active, interval]);

  // The newest run is the one shown.
  const latest = [...state.runs].sort((a, b) => String(b.started_at ?? "").localeCompare(String(a.started_at ?? "")))[0] ?? null;
  const events = latest?.events ?? [];
  const last = [...events].reverse().find((e) => describe(e)) ?? null;
  return { running: state.running, runs: state.runs, latest, events, last, line: describe(last) };
}

// Stop every run of this agent in progress. A secondary pill with a square icon.
export function StopButton({ runId, onStopped, small = true }) {
  const [busy, setBusy] = useState(false);
  const stop = async () => {
    setBusy(true);
    try {
      const { stopped } = await api.stopRuns(runId);
      if (stopped) toast.success(stopped === 1 ? "Stopped" : `Stopped ${stopped} runs`);
      else toast.message("It had already finished.");
      onStopped?.();
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  return (
    <button className={`${small ? "small-btn" : ""} stop-btn`} onClick={stop} disabled={busy} title="Stop it now">
      <Square aria-hidden="true" />{busy ? "Stopping…" : "Stop"}
    </button>
  );
}

const STEP_ICONS = { tool_start: Wrench, tool_end: Check, thinking: Sparkles, writing: PenLine, agent_start: Sparkles, agent_end: Check };

function StepList({ events }) {
  const shown = events.filter((e) => describe(e));
  if (!shown.length) return null;
  return (
    <ol className="live-steps">
      {shown.map((e, i) => {
        const Icon = STEP_ICONS[e.type] ?? Sparkles;
        const detail = e.type === "tool_start" ? e.args : e.type === "tool_end" ? e.result : null;
        return (
          <li key={i} className={`live-step ${e.type}`}>
            <Icon aria-hidden="true" />
            <span className="live-step-text">
              {describe(e)}
              {detail && <span className="faint live-step-detail clamp-1" title={String(detail)}>{String(detail)}</span>}
            </span>
            {e.t_ms != null && <span className="faint tiny nowrap">{(e.t_ms / 1000).toFixed(1)}s</span>}
          </li>
        );
      })}
    </ol>
  );
}

// The progress block used wherever a run is in progress: spinner + label + elapsed + Stop,
// then the live line, then (optional) the steps so far.
//   variant "dots" (chat) or "spin" (default)
export default function LiveProgress({ runId, label = "Working…", since, active = true, variant = "spin", canStop = true, steps = true, className = "" }) {
  useTick(active);
  const live = useLive(runId, active);
  const [open, setOpen] = useState(false);
  const started = since ?? live.latest?.started_at;
  const count = live.events.filter((e) => describe(e)).length;
  return (
    <div className={`live-progress ${className}`} aria-live="polite">
      <div className="live-head">
        {variant === "dots" ? <span className="thinking-dots"><i /><i /><i /></span> : <Loader2 className="spin" aria-hidden="true" />}
        <span className="live-label">{label}</span>
        {started && <span className="faint live-elapsed">{duration(started)}</span>}
        {canStop && <StopButton runId={runId} />}
      </div>
      {live.line && (
        <div className="live-now">
          <span key={live.line} className="live-now-text">{live.line}</span>
          {steps && count > 1 && (
            <button className="link inline live-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
              {open ? "Hide steps" : `${count} steps`}<ChevronDown className={open ? "flip" : ""} />
            </button>
          )}
        </div>
      )}
      {open && <StepList events={live.events} />}
    </div>
  );
}
