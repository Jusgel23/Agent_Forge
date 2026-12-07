// Report agents: the latest report as a live card, with Refresh, an update schedule, a
// "Show on Home" switch, and the earlier reports below.

import { useCallback, useEffect, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import * as Tooltip from "@radix-ui/react-tooltip";
import { AlertTriangle, CalendarClock, ChevronDown, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import Answer from "../Answer.jsx";
import { useCanEdit } from "../auth.jsx";
import LiveProgress, { stoppedByYou } from "../live.jsx";
import Outputs from "../Outputs.jsx";
import RunTrace from "../RunTrace.jsx";
import { fullTime, timeAgo } from "../shared.jsx";
import { HOURS, localTimeZone, scheduleLabel, whenLabel } from "./schedule.js";
import { RateButtons } from "../build/Rating.jsx";
import { AddTestButton } from "../build/tests.jsx";

// 👍 / 👎 and "Add as test" under a report.
function ReportActions({ runId, report }) {
  if (!report?.content) return null;
  return (
    <div className="quiet-actions">
      <RateButtons runId={runId} source="report" sourceId={report.id} answer={report.content} revision={report.revision} />
      <span className="edit-only"><AddTestButton runId={runId} report /></span>
    </div>
  );
}

// Reports for one agent, polled every 2 s while one is being written.
export function useReports(runId, serverBusy) {
  const [reports, setReports] = useState(null);
  const load = useCallback(() => api.reports(runId, 10).then(setReports).catch(() => setReports((r) => r ?? [])), [runId]);
  useEffect(() => { load(); }, [load]);
  const running = !!serverBusy || reports?.some((r) => r.status === "running");
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [running, load]);

  const refresh = async () => {
    try {
      await api.runReport(runId);
      await load();
    } catch (e) {
      toast.message(e.status === 409 ? "It's already updating." : e.message);
    }
  };
  return { reports, running, refresh, load };
}

export function Updated({ report, prefix = "Updated" }) {
  const when = report.finished_at || report.created_at;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <span className="updated" tabIndex={0}>
          {prefix} {timeAgo(when)}{report.trigger === "schedule" && <span className="sched-tag"> · scheduled</span>}
        </span>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="tooltip" sideOffset={6}>{fullTime(when)}<Tooltip.Arrow className="tooltip-arrow" /></Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function Getting({ runId, since }) {
  return <LiveProgress runId={runId} label="Getting the latest…" since={since} className="getting" />;
}

// When the next update would happen for a schedule that isn't saved yet.
function previewNext(kind, hours, time) {
  const now = new Date();
  if (kind === "interval") return new Date(now.getTime() + Number(hours) * 3600000).toISOString();
  const [h, m] = (time || "08:00").split(":").map(Number);
  const next = new Date(now);
  next.setHours(h, m, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.toISOString();
}

// "Each update costs about $0.0006 (based on recent runs)." from the median of its last runs.
export function updateCostNote(typical) {
  if (typical == null) return "Each update costs a few cents, depending on the model.";
  const digits = typical >= 0.1 ? 2 : typical >= 0.01 ? 3 : 4;
  return `Each update costs about $${typical.toFixed(digits)} (based on recent runs).`;
}

export function ScheduleChip({ runId, agent, onSaved }) {
  const canEdit = useCanEdit();
  const current = agent?.schedule ?? { kind: "off" };
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState(current.kind);
  const [hours, setHours] = useState(current.hours ?? 3);
  const [time, setTime] = useState(current.time ?? "08:00");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // The saved schedule's own next time applies only if nothing was changed here.
  const unchanged = kind === current.kind
    && (kind !== "interval" || Number(hours) === Number(current.hours))
    && (kind !== "daily" || time === current.time);

  const reset = (isOpen) => {
    setOpen(isOpen);
    if (isOpen) {
      setKind(current.kind);
      setHours(current.hours ?? 3);
      setTime(current.time ?? "08:00");
      setError(null);
    }
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    const schedule = kind === "interval" ? { kind, hours: Number(hours) } : kind === "daily" ? { kind, time, tz: localTimeZone() } : { kind: "off" };
    try {
      const settings = await api.agentSettings(runId, { schedule });
      onSaved?.(settings);
      toast.success(kind === "off" ? "Automatic updates are off" : `Updates: ${scheduleLabel(schedule).replace("Updates: ", "")}`);
      setOpen(false);
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };

  return (
    <Popover.Root open={open} onOpenChange={reset}>
      <Popover.Trigger asChild>
        <button className="schedule-chip" disabled={!canEdit} title={canEdit ? undefined : "Your role can't change the schedule"}><CalendarClock />{scheduleLabel(current)}</button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover schedule-pop" align="end" sideOffset={8} collisionPadding={12}>
          <div className="pop-title">Automatic updates</div>
          <div className="radio-list" role="radiogroup" aria-label="Update schedule">
            <label><input type="radio" name="sched" checked={kind === "off"} onChange={() => setKind("off")} />Off</label>
            <label>
              <input type="radio" name="sched" checked={kind === "interval"} onChange={() => setKind("interval")} />Every
              <select value={hours} onChange={(e) => { setHours(e.target.value); setKind("interval"); }} aria-label="Hours between updates">
                {HOURS.map((h) => <option key={h} value={h}>{h === 1 ? "hour" : `${h} hours`}</option>)}
              </select>
            </label>
            <label>
              <input type="radio" name="sched" checked={kind === "daily"} onChange={() => setKind("daily")} />Daily at
              <input type="time" value={time} onChange={(e) => { setTime(e.target.value); setKind("daily"); }} aria-label="Time of day" />
            </label>
          </div>
          {kind !== "off" && (
            <p className="small muted">
              Next update: {whenLabel(unchanged && agent?.next_run_at ? agent.next_run_at : previewNext(kind, hours, time))}
            </p>
          )}
          <p className="tiny faint">{updateCostNote(agent?.typical_run_cost_usd)} Updates pause automatically if the monthly budget is reached.</p>
          {error && <p className="error small">{error}</p>}
          <div className="dialog-actions">
            <Popover.Close asChild><button className="small-btn">Cancel</button></Popover.Close>
            <button className="small-btn primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function HomeToggle({ runId, agent, onSaved }) {
  const canEdit = useCanEdit();
  const [busy, setBusy] = useState(false);
  const on = !!agent?.on_home;
  const toggle = async () => {
    setBusy(true);
    try {
      const settings = await api.agentSettings(runId, { on_home: !on });
      onSaved?.(settings);
      toast.success(!on ? "Shown on Home" : "Removed from Home");
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  return (
    <label className="switch">
      <input type="checkbox" checked={on} disabled={busy || !canEdit} onChange={toggle} />
      <span className="switch-track" /><span className="small muted">Show on Home</span>
    </label>
  );
}

function HistoryItem({ runId, report }) {
  const [open, setOpen] = useState(false);
  const first = (report.content || report.error || "").split("\n").map((l) => l.replace(/[#*_`>|-]/g, "").trim()).find(Boolean) ?? "";
  return (
    <li className={`history-item ${open ? "open" : ""}`}>
      <button className="history-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="faint small nowrap">{timeAgo(report.finished_at || report.created_at)}</span>
        <span className={`clamp-1 small ${report.status === "failed" ? "error" : ""}`}>{report.status === "failed" ? `Failed: ${first}` : first}</span>
        <ChevronDown className={`acc-caret ${open ? "flip" : ""}`} />
      </button>
      {open && (
        <div className="history-body">
          {report.content ? <Answer text={report.content} className="plain" /> : <pre className="log-pre error-text">{report.error}</pre>}
          <Outputs outputs={report.outputs} />
          <ReportActions runId={runId} report={report} />
          {report.trace?.length > 0 && <RunTrace trace={report.trace} costUsd={report.cost_usd} label="How it got this answer" defaultOpen={false} />}
        </div>
      )}
    </li>
  );
}

export default function ReportView({ runId, run, name, purpose, reportsState, onSettings }) {
  const { reports, running, refresh } = reportsState;
  const [starting, setStarting] = useState(false);
  const busy = running || starting;
  const start = async () => {
    setStarting(true);
    await refresh();
    setStarting(false);
  };

  if (reports == null) return <div className="report-card"><span className="skeleton" style={{ height: 180 }} /></div>;

  const live = reports.find((r) => r.status === "running");
  const latestDone = reports.find((r) => r.status === "done");
  const latestFailed = reports[0]?.status === "failed" ? reports[0] : null;
  const shown = latestDone;
  const earlier = reports.filter((r) => r !== shown && r !== live && r !== latestFailed);

  const controls = (
    <div className="report-controls">
      <HomeToggle runId={runId} agent={run.agent} onSaved={onSettings} />
      <ScheduleChip runId={runId} agent={run.agent} onSaved={onSettings} />
      <button className="primary" disabled={busy} onClick={start}>
        {busy ? <Loader2 className="spin" /> : <RefreshCw />}{busy ? "Updating…" : "Refresh"}
      </button>
    </div>
  );

  if (!shown && !live && !latestFailed) {
    return (
      <div className="report-view">
        <div className="report-empty">
          <Sparkles aria-hidden="true" />
          <h3>{name}</h3>
          {purpose && <p className="muted">{purpose}</p>}
          <button className="primary big" disabled={busy} onClick={start}>{busy ? <Loader2 className="spin" /> : <RefreshCw />}Get the latest</button>
        </div>
        <div className="report-controls quiet">
          <HomeToggle runId={runId} agent={run.agent} onSaved={onSettings} />
          <ScheduleChip runId={runId} agent={run.agent} onSaved={onSettings} />
        </div>
      </div>
    );
  }

  return (
    <div className="report-view">
      <div className="report-bar">
        <div className="report-status-line">
          {live ? <Getting runId={runId} since={live.created_at} /> : shown ? <Updated report={shown} /> : null}
        </div>
        {controls}
      </div>

      {latestFailed && !live && (
        <div className="report-failed">
          <AlertTriangle aria-hidden="true" />
          <span>{stoppedByYou(latestFailed.error) ? "You stopped the last update." : <>The last update didn't work{latestFailed.error ? `: ${latestFailed.error.split("\n").pop()}` : "."}</>}</span>
          <button className="small-btn" disabled={busy} onClick={start}><RefreshCw />Try again</button>
        </div>
      )}

      {shown ? (
        <article className={`report-card ${live ? "refreshing" : ""}`} aria-busy={!!live}>
          <Answer text={shown.content} className="plain" />
          <Outputs outputs={shown.outputs} />
          <ReportActions runId={runId} report={shown} />
          {shown.trace?.length > 0 && <RunTrace trace={shown.trace} costUsd={shown.cost_usd} label="How it got this answer" defaultOpen={false} />}
        </article>
      ) : live && <article className="report-card refreshing"><span className="skeleton" style={{ height: 140 }} /></article>}

      {earlier.length > 0 && (
        <section className="history">
          <h4>Earlier</h4>
          <ul className="history-list">{earlier.map((r) => <HistoryItem key={r.id} runId={runId} report={r} />)}</ul>
        </section>
      )}
    </div>
  );
}
