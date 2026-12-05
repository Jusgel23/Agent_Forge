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
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  return response.json();
}

export const api = {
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
