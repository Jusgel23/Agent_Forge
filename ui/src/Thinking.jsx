// What Claude thought at each step: the summarized thinking the API returns for every
// model call, plus the start of what it answered. The newest call is open.

import { clockTime } from "./shared.jsx";
import { Sparkles } from "lucide-react";

const AGENT_LABELS = {
  reasoner: "Planner",
  coder: "Coder",
  router: "Router",
  prompt_specialist: "Prompt specialist",
  tools_specialist: "Tools specialist",
  agent_specialist: "Agent specialist",
};

export default function ThinkingPanel({ calls, live }) {
  return (
    <details className="panel thinking" open>
      <summary>
        <Sparkles className="h-icon" aria-hidden="true" /><h3>Thinking</h3>
        <span className="muted small"> · {calls.length} model call{calls.length === 1 ? "" : "s"}{live ? " · live" : ""}</span>
      </summary>
      <p className="muted small">
        Claude's summarized reasoning for each step (the API returns a summary, not the raw chain of thought).
      </p>
      {calls.map((call, i) => (
        <details key={call.id} className="thought" open={i === calls.length - 1}>
          <summary>
            <span className="thought-agent">{AGENT_LABELS[call.agent] ?? call.agent}</span>
            <span className="muted small">
              {" "}· {clockTime(call.created_at, { seconds: true })}
              {call.latency_ms != null && ` · ${(call.latency_ms / 1000).toFixed(1)}s`}
              {call.output_tokens != null && ` · ${call.output_tokens} tokens out`}
              {call.cost_usd != null && ` · ≈ $${call.cost_usd.toFixed(4)}`}
            </span>
          </summary>
          {call.error && <pre className="log-pre error-text">{call.error}</pre>}
          {call.thinking ? (
            <div className="thought-text">{call.thinking}</div>
          ) : (
            <p className="muted small">
              No thinking summary for this call (made before summaries were turned on, or Claude
              answered without extended reasoning).
            </p>
          )}
          {call.said && (
            <details className="said">
              <summary className="muted small">What it answered (start)</summary>
              <pre className="log-pre">{call.said}{call.said.length >= 600 ? "…" : ""}</pre>
            </details>
          )}
        </details>
      ))}
    </details>
  );
}
