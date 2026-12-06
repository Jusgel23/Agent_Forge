// "Details": the technical record, as an accordion. Closed items aren't mounted, so the
// logs only load when opened.

import * as Accordion from "@radix-ui/react-accordion";
import { ChevronDown, Download, ShieldAlert, ShieldCheck } from "lucide-react";
import { api } from "../api.js";
import LogsView from "../LogsView.jsx";
import { CopyButton } from "../shared.jsx";
import ThinkingPanel from "../Thinking.jsx";
import Steps from "./steps.jsx";

function Item({ value, title, hint, children }) {
  return (
    <Accordion.Item value={value} className="acc-item">
      <Accordion.Header className="acc-header">
        <Accordion.Trigger className="acc-trigger">
          <span>{title}</span>{hint && <span className="faint small">{hint}</span>}<ChevronDown className="acc-caret" />
        </Accordion.Trigger>
      </Accordion.Header>
      <Accordion.Content className="acc-content">{children}</Accordion.Content>
    </Accordion.Item>
  );
}

function Safety({ sandbox }) {
  return (
    <div className={`safety ${sandbox.ok ? "ok" : "bad"}`}>
      <p className="safety-line">
        {sandbox.ok ? <ShieldCheck className="ok-text" /> : <ShieldAlert className="error" />}
        {sandbox.ok ? "Passed the safety check." : `Failed the safety check at "${sandbox.stage}".`}
      </p>
      {sandbox.errors?.map((e, i) => <pre key={i} className="log-pre error-text">{e}</pre>)}
      {sandbox.warnings?.length > 0 && (
        <details>
          <summary className="muted small">{sandbox.warnings.length} warning(s)</summary>
          {sandbox.warnings.map((w, i) => <div key={i} className="muted small mono">{w}</div>)}
        </details>
      )}
    </div>
  );
}

export default function DetailsTab({ runId, run, open, onOpenChange }) {
  return (
    <Accordion.Root type="multiple" className="accordion" value={open} onValueChange={onOpenChange}>
      {run.code && (
        <Item value="code" title="Code" hint="agent.py">
          <div className="code-actions">
            <CopyButton text={run.code} />
            <a className="small-btn btn" href={api.exportUrl(runId)} title="agent.py + requirements.txt + README.md"><Download />Download .zip</a>
          </div>
          <pre className="code">{run.code}</pre>
        </Item>
      )}
      {run.sandbox && <Item value="safety" title="Safety check" hint={run.sandbox.ok ? "passed" : "failed"}><Safety sandbox={run.sandbox} /></Item>}
      {run.thinking?.length > 0 && (
        <Item value="thinking" title="Thinking" hint={`${run.thinking.length} model call${run.thinking.length === 1 ? "" : "s"}`}>
          <ThinkingPanel calls={run.thinking} live={run.status === "running"} />
        </Item>
      )}
      <Item value="steps" title="Steps" hint={run.steps?.length ? `${run.steps.length}` : null}><Steps steps={run.steps} /></Item>
      <Item value="logs" title="Logs"><LogsView runId={runId} /></Item>
    </Accordion.Root>
  );
}
