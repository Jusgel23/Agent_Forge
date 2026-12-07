// "Use it": ask the agent something (or run its example), with optional run settings,
// and see the latest answer.

import { useLayoutEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Loader2, Play, RotateCcw, Settings2, X } from "lucide-react";
import { api } from "../api.js";
import Answer from "../Answer.jsx";
import { useCanEdit } from "../auth.jsx";
import LiveProgress, { stoppedByYou } from "../live.jsx";
import Outputs from "../Outputs.jsx";
import InputsForm, { cleanInputs, defaultInputs, describeInputs, inputFields } from "../InputsForm.jsx";
import RunTrace from "../RunTrace.jsx";
import { clockTime, duration } from "../shared.jsx";
import { needsFixing } from "../ui.jsx";
import AddToRoutine from "./AddToRoutine.jsx";
import { ImprovePrompt, RateButtons } from "./Rating.jsx";
import { AddTestButton } from "./tests.jsx";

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

// Long answers start folded to about one screen, with a fade and "Show full answer".
const FOLD_PX = 520;
function Folded({ children }) {
  const ref = useRef(null);
  const [tall, setTall] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (ref.current) setTall(ref.current.scrollHeight > FOLD_PX + 120);
  }, []);
  const folded = tall && !open;
  return (
    <div className="folded-wrap">
      <div ref={ref} className={folded ? "folded" : ""} style={folded ? { maxHeight: FOLD_PX } : undefined}>{children}</div>
      {tall && (
        <button className="link show-more" onClick={() => setOpen(!open)} aria-expanded={open}>
          <ChevronDown className={open ? "flip" : ""} />{open ? "Show less" : "Show full answer"}
        </button>
      )}
    </div>
  );
}

export function SettingsButton({ schema, values, onChange, disabled }) {
  const fields = inputFields(schema);
  if (!fields.length) return null;
  const summary = fields.slice(0, 2).map((f) => `${f.title}: ${values[f.name] === "" || values[f.name] == null ? "default" : String(values[f.name])}`).join(" · ");
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button className="settings-chip" disabled={disabled} title="Run settings">
          <Settings2 /><span className="clamp-1">{summary}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover" align="end" sideOffset={8} collisionPadding={12}>
          <InputsForm schema={schema} values={values} onChange={onChange} />
          <Popover.Close asChild><button className="small-btn popover-done">Done</button></Popover.Close>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export default function UseTab({ runId, run, onAskChanges }) {
  const schema = run.sandbox?.inputs;
  const execution = run.execution;
  const [inputs, setInputs] = useState(() => defaultInputs(schema));
  const [question, setQuestion] = useState("");
  const [error, setError] = useState(null);
  const buildBusy = run.status === "running";
  const running = execution?.state === "running";
  const done = execution?.state === "done";
  const crashed = done && execution.exit_code !== 0;
  const sameCode = done && execution.revision === run.revision;
  const canEdit = useCanEdit();
  const canChange = canEdit && (run.waiting_for_feedback || run.status === "approved");

  if (!run.code) {
    return (
      <p className="muted empty-tab">
        {needsFixing(run.status)
          ? "This build stopped before its first version was written. Use “Try again” above to pick up where it stopped."
          : run.waiting_for === "answers"
            ? "It has a few questions first. Answer them in How it works, then it builds the agent."
            : "You can use it as soon as the first version is written."}
      </p>
    );
  }

  const start = async () => {
    setError(null);
    try {
      await api.executeRun(runId, question.trim(), inputFields(schema).length ? cleanInputs(schema, inputs) : null);
    } catch (e) {
      setError(e.message);
    }
  };
  const usedSettings = describeInputs(schema, execution?.inputs);

  return (
    <div className="use-tab">
      <ImprovePrompt runId={runId} run={run} />
      <div className="ask-row">
        <input className="question" value={question} onChange={(e) => setQuestion(e.target.value)}
               placeholder="Ask it something, or leave empty to run its example"
               onKeyDown={(e) => e.key === "Enter" && !running && !buildBusy && start()} aria-label="Ask the agent" />
        <SettingsButton schema={schema} values={inputs} onChange={setInputs} disabled={running || buildBusy} />
        {/* While Approve is the header's primary action, this one stays quiet. */}
        <button className={run.waiting_for_feedback ? "run-btn" : "primary run-btn"} disabled={running || buildBusy || !canEdit} onClick={start}
                title={canEdit ? undefined : "Your role can't run test runs. Use the agent's app page instead."}>
          {running ? <Loader2 className="spin" /> : <Play />}{running ? "Running…" : question.trim() ? "Ask" : "Run example"}
        </button>
      </div>
      {error && <p className="error small">{error}</p>}
      {buildBusy && <p className="muted small">It's building a new version. You can use it again when that's ready.</p>}

      {running && (
        <LiveProgress runId={runId} since={execution.started_at} className="tryit-live"
                      label={execution.question ? `Asking: “${execution.question}”` : "Running its example"} />
      )}
      {!execution && !running && <p className="muted small">It runs for real, safely, and usually answers in a few seconds.</p>}

      {done && (
        <div className="latest">
          <div className="answer-meta small">
            {crashed
              ? <span className="error"><X />{stoppedByYou(execution.stderr) ? "Stopped" : execution.exit_code == null ? "Didn't finish" : "Crashed"}</span>
              : <span className="ok-text"><Check />Answered</span>}
            <span className="muted clamp-1">
              {execution.question ? `“${execution.question}”` : "Its example"}{usedSettings && ` · ${usedSettings}`}
            </span>
            <span className="faint">
              {execution.duration_ms != null && `${duration(0, execution.duration_ms)} · `}{clockTime(execution.created_at)}
              {!sameCode && execution.revision != null && ` · Version ${execution.revision}`}
            </span>
          </div>
          {crashed && sameCode && !execution.question && (
            <p className="notice bad small">This version crashed, so running it again gives the same result. Ask for a fix first.</p>
          )}
          {execution.stdout && <Folded key={execution.created_at}><Answer text={execution.stdout} /></Folded>}
          <Outputs outputs={execution.outputs} />
          {!crashed && execution.stdout && (
            <div className="quiet-actions">
              <RateButtons runId={runId} source="tryit" sourceId={execution.created_at} question={execution.question}
                           answer={execution.stdout} revision={execution.revision} />
              {canEdit && execution.question && <AddToRoutine runId={runId} question={execution.question} steps={run.routine_steps ?? []} />}
              {canEdit && <AddTestButton runId={runId} question={execution.question} report={!execution.question} />}
            </div>
          )}
          {execution.stderr && (
            <details className="what-went-wrong" open={crashed}>
              <summary className="small">{crashed ? "What went wrong" : "Warnings"}</summary>
              <pre className="log-pre error-text">{execution.stderr}</pre>
            </details>
          )}
          {crashed && canChange && execution.stderr && (
            <button className="small-btn" onClick={() => onAskChanges(crashFeedback(execution.stderr))}><RotateCcw />Ask to fix this</button>
          )}
          <RunTrace trace={execution.trace} costUsd={execution.cost_usd} label="How it got this answer" defaultOpen={false} />
        </div>
      )}

      {canChange && !crashed && (
        <p className="subtle-line">Not quite right? <button className="link inline" onClick={() => onAskChanges()}>Ask for changes</button></p>
      )}
    </div>
  );
}
