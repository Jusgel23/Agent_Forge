// What the built agent did during a Run / Ask, step by step: the question, Claude's
// thinking, each tool call and its result, retries, and the final answer. Built from
// the trace the sandbox records (every message of the agent's run).

import { useState } from "react";
import { humanizeNode, nodeHue } from "./WorkflowGraph.jsx";
import Answer from "./Answer.jsx";
import { Brain, MessageCircle, MessageSquareText, Package, RotateCcw, Wrench } from "lucide-react";

function short(value, limit = 1200) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text && text.length > limit ? text.slice(0, limit) + `… (${text.length} chars)` : text;
}

// Flatten the messages into display steps
function toSteps(trace) {
  const steps = [];
  for (const message of trace) {
    for (const part of message.parts ?? []) {
      switch (part.part_kind) {
        case "user-prompt":
          steps.push({ kind: "prompt", text: typeof part.content === "string" ? part.content : short(part.content) });
          break;
        case "thinking":
          if (part.content) steps.push({ kind: "thinking", text: part.content });
          break;
        case "text":
          if (part.content) steps.push({ kind: "text", text: part.content });
          break;
        case "tool-call":
          steps.push({ kind: "call", tool: part.tool_name, args: part.args });
          break;
        case "tool-return":
          steps.push({ kind: "result", tool: part.tool_name, content: part.content });
          break;
        case "retry-prompt":
          steps.push({ kind: "retry", tool: part.tool_name, text: short(part.content) });
          break;
        default:
          break;
      }
    }
    if (message.kind === "response" && message.usage) {
      steps.push({ kind: "usage", usage: message.usage, model: message.model_name });
    }
  }
  return steps;
}

const ICONS = { prompt: MessageCircle, thinking: Brain, text: MessageSquareText, call: Wrench, result: Package, retry: RotateCcw };
const LABELS = { prompt: "Question", thinking: "Thinking", text: "Said", call: "Tool call", result: "Tool result", retry: "Retry" };

// Consecutive messages from the same workflow node, or null when the trace has no nodes
// (a single agent's run).
function groupByNode(trace) {
  if (!trace.some((m) => m.node)) return null;
  const groups = [];
  for (const message of trace) {
    const last = groups[groups.length - 1];
    if (last && last.node === (message.node ?? null)) last.messages.push(message);
    else groups.push({ node: message.node ?? null, agent: message.agent ?? null, messages: [message] });
  }
  return groups;
}

function StepList({ steps }) {
  return (
    <ol className="trace-steps">
      {steps.map((step, i) =>
        step.kind === "usage" ? (
          <li key={i} className="trace-usage muted small">
            {step.usage.input_tokens ?? 0} tokens in · {step.usage.output_tokens ?? 0} out
          </li>
        ) : (
          <li key={i} className={`trace-step trace-${step.kind}`}>
            <div className="trace-head small">
              {(() => { const Icon = ICONS[step.kind]; return <Icon className="trace-icon" aria-hidden="true" />; })()}
              <strong>{LABELS[step.kind]}</strong>
              {step.tool && <code className="trace-tool">{step.tool}</code>}
            </div>
            {step.kind === "call" && <pre className="log-pre">{short(step.args)}</pre>}
            {step.kind === "result" && <pre className="log-pre">{short(step.content)}</pre>}
            {step.kind === "text" && <Answer text={step.text} className="compact" />}
            {(step.kind === "thinking" || step.kind === "prompt" || step.kind === "retry") && (
              <div className={step.kind === "thinking" ? "thought-text" : "trace-text"}>{step.text}</div>
            )}
          </li>
        ),
      )}
    </ol>
  );
}

export default function RunTrace({ trace, costUsd, label = "Run trace", defaultOpen = true }) {
  const [open, setOpen] = useState(defaultOpen);
  if (!trace?.length) return null;
  const steps = toSteps(trace);
  const toolCalls = steps.filter((s) => s.kind === "call").length;
  const modelCalls = steps.filter((s) => s.kind === "usage").length;
  const groups = groupByNode(trace);
  const nodeCount = groups ? groups.filter((g) => g.node).length : 0;

  return (
    <details className="trace" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="small">
        <strong>{label}</strong>
        <span className="muted">
          {" "}· {groups && `${nodeCount} step${nodeCount === 1 ? "" : "s"} · `}
          {modelCalls} model call{modelCalls === 1 ? "" : "s"} · {toolCalls} tool call{toolCalls === 1 ? "" : "s"}
          {costUsd != null && ` · ≈ $${costUsd.toFixed(4)}`}
        </span>
      </summary>
      {groups ? (
        <div className="trace-groups">
          {groups.map((g, i) => (
            <section key={i} className="trace-group" style={g.node ? { "--chip-h": nodeHue(g.node) } : undefined}>
              <header className="trace-group-head small">
                <span className="wf-dot" />
                <strong>{g.node ? humanizeNode(g.node) : "Other"}</strong>
                {g.agent && <span className="muted">· <code>{g.agent}</code></span>}
              </header>
              <StepList steps={toSteps(g.messages)} />
            </section>
          ))}
        </div>
      ) : <StepList steps={steps} />}
    </details>
  );
}
