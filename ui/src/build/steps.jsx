// The builder's step list, and the current step for the slim progress line.

import { Check, Loader2, Pause, RotateCcw, X } from "lucide-react";
import { duration } from "../shared.jsx";
import { STEP_LABELS } from "../ui.jsx";

const STEP_ICONS = {
  running: <Loader2 className="spin" />,
  done: <Check />,
  failed: <X />,
  waiting_for_feedback: <Pause />,
  interrupted: <RotateCcw />,
};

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

export const stepLabel = (node) => STEP_LABELS[node] ?? node;

export function currentStep(steps = []) {
  return [...steps].reverse().find((s) => s.status === "running") ?? null;
}

export default function Steps({ steps }) {
  if (!steps?.length) return <p className="muted small">Getting started…</p>;
  const rows = collapseTestRuns(steps);
  const lastWaiting = rows.findLastIndex((s) => s.status === "waiting_for_feedback");
  return (
    <ol className="steps">
      {rows.map((step, i) => (
        <li key={step.id} className={`step step-${step.status}`}>
          <span className="step-icon">{STEP_ICONS[step.status] ?? <span className="step-bullet" />}</span>
          <span className="step-name">{stepLabel(step.node)}{step.status === "running" ? "…" : ""}</span>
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
