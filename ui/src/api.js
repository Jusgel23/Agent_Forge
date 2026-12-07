// All calls go to /api/..., which nginx forwards to the api service.
// Once accounts exist, a 401 anywhere means "sign in": the app listens for AUTH_REQUIRED and
// re-checks /auth/status (showing the sign-in screen). A 403 (role) is shown as a toast.

import { toast } from "sonner";

export const AUTH_REQUIRED = "forge-auth-required";

function checkAuth(path, status, detail) {
  if (status === 401 && !path.startsWith("/auth/")) window.dispatchEvent(new Event(AUTH_REQUIRED));
  if (status === 403) toast.error(detail || "Your role can't do that. Ask an admin.", { id: "forbidden" });
}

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
    const message = typeof detail === "string" ? detail : JSON.stringify(detail);
    checkAuth(path, response.status, message);
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

// Multipart upload: no JSON Content-Type, so the browser sets the multipart boundary.
async function multipart(path, form) {
  const response = await fetch(`/api${path}`, { method: "POST", body: form });
  let body = null;
  try {
    body = await response.json();
  } catch {}
  if (!response.ok) {
    const detail = body?.detail ?? response.statusText;
    checkAuth(path, response.status, typeof detail === "string" ? detail : "");
    const error = new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
    error.status = response.status;
    throw error;
  }
  return body;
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
  startRun: (description, fileIds = []) =>
    request("/runs", { method: "POST", body: JSON.stringify({ description, file_ids: fileIds }) }),
  uploadFiles: (files) => {
    const form = new FormData();
    for (const f of files) form.append("files", f);
    return multipart("/files", form);
  },
  sendFeedback: (runId, approved, feedback = "") =>
    request(`/runs/${runId}/feedback`, { method: "POST", body: JSON.stringify({ approved, feedback }) }),
  sendAnswers: (runId, answers, skip = false) =>
    request(`/runs/${runId}/answers`, { method: "POST", body: JSON.stringify({ answers, skip }) }),
  executeRun: (runId, question = "", inputs = null) =>
    request(`/runs/${runId}/execute`, { method: "POST", body: JSON.stringify(inputs ? { question, inputs } : { question }) }),
  // Report agents: settings (mode, schedule, Home card), on-demand reports, Home cards
  agentSettings: (runId, settings) => request(`/runs/${runId}/agent_settings`, { method: "PUT", body: JSON.stringify(settings) }),
  runReport: (runId) => request(`/runs/${runId}/report`, { method: "POST" }),
  reports: (runId, limit = 10) => request(`/runs/${runId}/reports?limit=${limit}`),
  cards: () => request("/cards"),
  // Chat with a built agent (conversations keep context server-side)
  chat: (runId, conversation) => request(`/runs/${runId}/chat${conversation ? `?conversation=${conversation}` : ""}`),
  sendChat: (runId, question, { inputs = null, conversation = null } = {}) =>
    request(`/runs/${runId}/chat`, {
      method: "POST",
      body: JSON.stringify({ question, ...(inputs ? { inputs } : {}), ...(conversation ? { conversation } : {}) }),
    }),
  newChat: (runId) => request(`/runs/${runId}/chat/new`, { method: "POST" }),
  pinMessage: (runId, messageId, pinned) =>
    request(`/runs/${runId}/chat/${messageId}/pin`, { method: "POST", body: JSON.stringify({ pinned }) }),
  // "After each update" routines
  saveRoutine: (runId, steps) => request(`/runs/${runId}/routine`, { method: "PUT", body: JSON.stringify({ steps }) }),
  runRoutine: (runId) => request(`/runs/${runId}/routine/run`, { method: "POST" }),
  routineRuns: (runId) => request(`/runs/${runId}/routine/runs`),
  addFiles: (runId, files) => {
    const form = new FormData();
    for (const f of files) form.append("files", f);
    return multipart(`/runs/${runId}/files/add`, form);
  },
  replaceFile: (runId, fileId, file) => {
    const form = new FormData();
    form.append("file", file);
    return multipart(`/runs/${runId}/files/${fileId}/replace`, form);
  },
  exportUrl: (runId) => `/api/runs/${runId}/export`,
  getRun: (runId) => request(`/runs/${runId}`),
  // Delete moves it to Recently deleted (restorable for 30 days); forever purges it now.
  deleteRun: (runId) => request(`/runs/${runId}`, { method: "DELETE" }),
  restoreDeleted: (runId) => request(`/runs/${runId}/restore_deleted`, { method: "POST" }),
  purgeRun: (runId) => request(`/runs/${runId}?forever=true`, { method: "DELETE" }),
  deleted: () => request("/deleted"),
  renameRun: (runId, name) => request(`/runs/${runId}/name`, { method: "PUT", body: JSON.stringify({ name }) }),
  removeFile: (runId, fileId) => request(`/runs/${runId}/files/${fileId}`, { method: "DELETE" }),
  structure: (runId) => request(`/runs/${runId}/structure`),
  retryRun: (runId) => request(`/runs/${runId}/retry`, { method: "POST" }),
  runLogs: (runId) => request(`/runs/${runId}/logs`),
  egressSites: () => request("/egress/sites"),
  knowledge: () => request("/knowledge"),
  knowledgeSearch: (q) => request(`/knowledge/search?q=${encodeURIComponent(q)}`),
  knowledgeRebuild: () => request("/knowledge/rebuild", { method: "POST" }),
  removeSite: (host) => request(`/egress/sites/${encodeURIComponent(host)}`, { method: "DELETE" }),
  modelCall: (id) => request(`/model_calls/${id}`),
  // Model, monthly budget
  getAgentSettings: (runId) => request(`/runs/${runId}/agent_settings`),
  // Alerts inbox
  alerts: () => request("/alerts"),
  readAlerts: (ids = []) => request("/alerts/read", { method: "POST", body: JSON.stringify({ ids }) }),
  // Version history
  versions: (runId) => request(`/runs/${runId}/versions`),
  restoreVersion: (runId, revision) => request(`/runs/${runId}/versions/${revision}/restore`, { method: "POST" }),
  compareVersions: (runId, question, revisions, inputs = null) =>
    request(`/runs/${runId}/compare`, { method: "POST", body: JSON.stringify(inputs ? { question, revisions, inputs } : { question, revisions }) }),
  // Tests (evals)
  evals: (runId) => request(`/runs/${runId}/evals`),
  addEval: (runId, question, expect, inputs = null) =>
    request(`/runs/${runId}/evals`, { method: "POST", body: JSON.stringify(inputs ? { question, expect, inputs } : { question, expect }) }),
  deleteEval: (runId, evalId) => request(`/runs/${runId}/evals/${evalId}`, { method: "DELETE" }),
  suggestEvals: (runId) => request(`/runs/${runId}/evals/suggest`, { method: "POST" }),
  runEvals: (runId, revision) =>
    request(`/runs/${runId}/evals/run`, { method: "POST", body: JSON.stringify(revision != null ? { revision } : {}) }),
  evalRuns: (runId, limit = 10) => request(`/runs/${runId}/eval_runs?limit=${limit}`),
  // 👍 / 👎 and Improve from feedback
  rate: (runId, body) => request(`/runs/${runId}/ratings`, { method: "POST", body: JSON.stringify(body) }),
  ratings: (runId) => request(`/runs/${runId}/ratings`),
  improve: (runId) => request(`/runs/${runId}/improve`, { method: "POST" }),
  // Live progress of runs in progress, and Stop
  live: (runId, since = "") => request(`/runs/${runId}/live${since ? `?since=${encodeURIComponent(since)}` : ""}`),
  stopRuns: (runId) => request(`/runs/${runId}/stop`, { method: "POST" }),
  outputUrl: (output) => output.url ?? `/api/outputs/${output.id}`,
  // Starter templates
  templates: () => request("/templates"),
  // Accounts
  authStatus: () => request("/auth/status"),
  setup: (body) => request("/auth/setup", { method: "POST", body: JSON.stringify(body) }),
  login: (email, password) => request("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  logout: () => request("/auth/logout", { method: "POST" }),
  changePassword: (current, next) => request("/auth/password", { method: "POST", body: JSON.stringify({ current, new: next }) }),
  users: () => request("/users"),
  addUser: (body) => request("/users", { method: "POST", body: JSON.stringify(body) }),
  updateUser: (id, body) => request(`/users/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteUser: (id) => request(`/users/${id}`, { method: "DELETE" }),
  // Keys (vault): values go in, never come back out
  secrets: () => request("/secrets"),
  saveSecret: (name, value) => request("/secrets", { method: "PUT", body: JSON.stringify({ name, value }) }),
  deleteSecret: (name) => request(`/secrets/${encodeURIComponent(name)}`, { method: "DELETE" }),
  // Destinations (Slack, webhook, email) and per-agent delivery
  destinations: () => request("/destinations"),
  addDestination: (kind, name, config) => request("/destinations", { method: "POST", body: JSON.stringify({ kind, name, config }) }),
  deleteDestination: (id) => request(`/destinations/${id}`, { method: "DELETE" }),
  testDestination: (id) => request(`/destinations/${id}/test`, { method: "POST" }),
  deliver: (runId) => request(`/runs/${runId}/deliver`),
  saveDeliver: (runId, destinations, on) =>
    request(`/runs/${runId}/deliver`, { method: "PUT", body: JSON.stringify({ destinations, on }) }),
  // Publish: share link, API key, webhook trigger
  publish: (runId) => request(`/runs/${runId}/publish`),
  setPublish: (runId, body) => request(`/runs/${runId}/publish`, { method: "PUT", body: JSON.stringify(body) }),
  createApiKey: (runId) => request(`/runs/${runId}/api_key`, { method: "POST" }),
  revokeApiKey: (runId) => request(`/runs/${runId}/api_key`, { method: "DELETE" }),
  // Public share page (works signed out)
  share: (token) => request(`/public/share/${encodeURIComponent(token)}`),
  askShare: (token, body) => request(`/public/share/${encodeURIComponent(token)}/ask`, { method: "POST", body: JSON.stringify(body) }),
  // Live updates: calls onUpdate(run) every time the run changes. Returns a function to stop.
  watchRun: (runId, onUpdate) => {
    const source = new EventSource(`/api/runs/${runId}/events`);
    source.addEventListener("update", (e) => onUpdate(JSON.parse(e.data)));
    return () => source.close();
  },
};
