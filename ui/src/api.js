// All calls go to /api/..., which nginx forwards to the api service.

async function request(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!response.ok) {
    let detail = response.statusText;
    try {
      detail = (await response.json()).detail ?? detail;
    } catch {}
    const error = new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
    error.status = response.status;
    throw error;
  }
  return response.json();
}

export const api = {
  dashboard: () => request("/dashboard"),
  assistant: (messages) => request("/assistant", { method: "POST", body: JSON.stringify({ messages }) }),
  // Streams the assistant's reply (Server-Sent Events over a POST, so fetch, not EventSource).
  // Calls onDelta(text) per chunk and onStatus(text) while it looks things up.
  assistantStream: async (messages, { onDelta, onStatus }) => {
    const response = await fetch("/api/assistant/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages }),
    });
    if (!response.ok || !response.body) throw new Error(response.statusText || "stream unavailable");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const handle = (raw) => {
      let event = "message";
      const data = [];
      for (const line of raw.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      const payload = data.length ? JSON.parse(data.join("\n")) : {};
      if (event === "delta") onDelta(payload.text ?? "");
      else if (event === "status") onStatus?.(payload.text ?? "");
      else if (event === "error") throw new Error(payload.message || "the assistant failed");
      return event === "done";
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
      let cut;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const raw = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        if (raw.trim() && handle(raw)) {
          reader.cancel().catch(() => {});
          return;
        }
      }
    }
  },
  listRuns: () => request("/runs"),
  startRun: (description) => request("/runs", { method: "POST", body: JSON.stringify({ description }) }),
  sendFeedback: (runId, approved, feedback = "") =>
    request(`/runs/${runId}/feedback`, { method: "POST", body: JSON.stringify({ approved, feedback }) }),
  executeRun: (runId, question = "") =>
    request(`/runs/${runId}/execute`, { method: "POST", body: JSON.stringify({ question }) }),
  exportUrl: (runId) => `/api/runs/${runId}/export`,
  retryRun: (runId) => request(`/runs/${runId}/retry`, { method: "POST" }),
  runLogs: (runId) => request(`/runs/${runId}/logs`),
  egressSites: () => request("/egress/sites"),
  knowledge: () => request("/knowledge"),
  knowledgeSearch: (q) => request(`/knowledge/search?q=${encodeURIComponent(q)}`),
  knowledgeRebuild: () => request("/knowledge/rebuild", { method: "POST" }),
  removeSite: (host) => request(`/egress/sites/${encodeURIComponent(host)}`, { method: "DELETE" }),
  modelCall: (id) => request(`/model_calls/${id}`),
  // Live updates: calls onUpdate(run) every time the run changes. Returns a function to stop.
  watchRun: (runId, onUpdate) => {
    const source = new EventSource(`/api/runs/${runId}/events`);
    source.addEventListener("update", (e) => onUpdate(JSON.parse(e.data)));
    return () => source.close();
  },
};
