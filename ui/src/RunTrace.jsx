// What the built agent did during a Run / Ask, step by step: the question, Claude's
// thinking, each tool call and its result, retries, and the final answer. Built from
// the trace the sandbox records (every message of the agent's run).

import { useState } from "react";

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

const ICONS = { prompt: "💬", thinking: "💭", text: "🗨️", call: "🔧", result: "📦", retry: "↻" };
const LABELS = { prompt: "Question", thinking: "Thinking", text: "Said", call: "Tool call", result: "Tool result", retry: "Retry" };

export default function RunTrace({ trace, costUsd }) {
  const [open, setOpen] = useState(true);
  if (!trace?.length) return null;
  const steps = toSteps(trace);
  const toolCalls = steps.filter((s) => s.kind === "call").length;
  const modelCalls = steps.filter((s) => s.kind === "usage").length;

  return (
    <details className="trace" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="small">
        <strong>Run trace</strong>
        <span className="muted">
          {" "}· {modelCalls} model call{modelCalls === 1 ? "" : "s"} · {toolCalls} tool call{toolCalls === 1 ? "" : "s"}
          {costUsd != null && ` · ≈ $${costUsd.toFixed(4)}`}
        </span>
      </summary>
      <ol className="trace-steps">
        {steps.map((step, i) =>
          step.kind === "usage" ? (
            <li key={i} className="trace-usage muted small">
              {step.usage.input_tokens ?? 0} tokens in · {step.usage.output_tokens ?? 0} out
            </li>
          ) : (
            <li key={i} className={`trace-step trace-${step.kind}`}>
              <div className="trace-head small">
                <span>{ICONS[step.kind]}</span> <strong>{LABELS[step.kind]}</strong>
                {step.tool && <code className="trace-tool">{step.tool}</code>}
              </div>
              {step.kind === "call" && <pre className="log-pre">{short(step.args)}</pre>}
              {step.kind === "result" && <pre className="log-pre">{short(step.content)}</pre>}
              {(step.kind === "thinking" || step.kind === "text" || step.kind === "prompt" || step.kind === "retry") && (
                <div className={step.kind === "thinking" ? "thought-text" : "trace-text"}>{step.text}</div>
              )}
            </li>
          ),
        )}
      </ol>
    </details>
  );
}
