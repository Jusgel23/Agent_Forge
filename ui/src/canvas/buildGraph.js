// Turns /structure into React Flow nodes and edges: trigger -> (workflow steps) -> Claude
// agents -> tools -> data (sites, files) -> output, laid out left to right with dagre.

import dagre from "@dagrejs/dagre";
import { scheduleLabel } from "../app/schedule.js";

export const NODE_W = 230;
const NODE_H = 78;

export const humanize = (name = "") =>
  name.replace(/_/g, " ").replace(/\s+/g, " ").trim().replace(/^\w/, (c) => c.toUpperCase());
const firstLine = (text = "") => text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";

export const ids = {
  agent: (v) => `agent:${v}`,
  tool: (agent, name) => `tool:${agent}:${name}`,
  site: (host) => `site:${host}`,
  file: (id) => `file:${id}`,
  step: (name) => `step:${name}`,
};

export function buildGraph(data, run) {
  const nodes = [];
  const edges = [];
  const have = new Set();
  const add = (node) => {
    if (have.has(node.id)) return;
    have.add(node.id);
    nodes.push({ type: "flow", position: { x: 0, y: 0 }, ...node });
  };
  const link = (source, target, kind, extra = {}) => {
    if (!have.has(source) || !have.has(target)) return;
    edges.push({ id: `${source}->${target}`, source, target, type: "default", className: `edge-${kind}`, ...extra });
  };

  const agentInfo = data.agent ?? run?.agent ?? {};
  const report = agentInfo.mode === "report";
  const routine = (run?.routine_steps ?? []).length > 0;
  const files = data.files ?? [];
  const agents = data.structure?.agents ?? [];
  const defaults = new Set(data.default_sites ?? []);

  // Triggers
  const trigger = "trigger";
  const schedule = agentInfo.schedule?.kind && agentInfo.schedule.kind !== "off" ? scheduleLabel(agentInfo.schedule) : null;
  add({
    id: trigger,
    data: {
      kind: "trigger", title: report ? "Refresh" : "You ask",
      subtitle: report ? (schedule ? `Schedule: ${schedule.replace("Updates: ", "")}` : "On demand") : "A question in the chat",
      detail: { schedule: agentInfo.schedule, report },
    },
  });
  if (routine) {
    add({ id: "trigger:upload", data: { kind: "trigger", title: "New file uploaded", subtitle: `${run.routine_steps.length} saved question${run.routine_steps.length === 1 ? "" : "s"}`, detail: { routine: run.routine_steps } } });
  }

  // Data: files and sites
  for (const f of files) add({ id: ids.file(f.file_id), data: { kind: "file", title: f.filename, subtitle: `${f.kind.toUpperCase()} file`, detail: { file: f } } });
  const siteNode = (host) => add({ id: ids.site(host), data: { kind: "site", title: host.replace(/^www\./, ""), subtitle: defaults.has(host) ? "Always allowed" : "Website", detail: { host, isDefault: defaults.has(host) } } });

  // Claude agents and their tools
  for (const a of agents) {
    add({
      id: ids.agent(a.var),
      data: {
        kind: "agent", title: humanize(a.var), subtitle: `Claude · ${firstLine(a.instructions)}`,
        badge: a.output?.fields?.length ? a.output.name : null, detail: { agent: a },
      },
    });
    for (const t of a.tools ?? []) {
      const tid = ids.tool(a.var, t.name);
      add({ id: tid, data: { kind: "tool", title: t.name, subtitle: firstLine(t.description) || "Tool", detail: { tool: t, agent: a.var } } });
      link(ids.agent(a.var), tid, "tool");
      for (const h of t.hosts ?? []) { siteNode(h); link(tid, ids.site(h), "data"); }
      if (t.uses_files) for (const f of files) link(tid, ids.file(f.file_id), "data");
    }
  }

  // Output
  const output = "output";
  add({ id: output, data: { kind: "output", title: report ? "Report card" : "Chat answer", subtitle: report ? "Shown on its app page" : "Shown in the chat", detail: { report } } });
  if (routine) add({ id: "output:routine", data: { kind: "output", title: "Routine report", subtitle: "Answers to your saved questions", detail: { routine: run.routine_steps } } });

  if (data.kind === "workflow" && data.graph) {
    const stepInfo = data.structure?.nodes ?? {};
    const mapId = (n) => (n === "__start__" ? trigger : n === "__end__" ? output : ids.step(n));
    for (const n of data.graph.nodes) {
      if (n === "__start__" || n === "__end__") continue;
      const info = stepInfo[n] ?? {};
      add({ id: ids.step(n), data: { kind: "step", title: humanize(n), subtitle: info.agents?.length ? `Uses ${info.agents.map(humanize).join(", ")}` : "Plain function", detail: { step: n, info } } });
    }
    for (const [s, t, conditional] of data.graph.edges) {
      link(mapId(s), mapId(t), "flow", conditional ? { className: "edge-flow conditional", label: "if", animated: false } : {});
    }
    for (const [n, info] of Object.entries(stepInfo)) {
      for (const v of info.agents ?? []) link(ids.step(n), ids.agent(v), "agent");
      for (const h of info.hosts ?? []) { siteNode(h); link(ids.step(n), ids.site(h), "data"); }
      if (info.uses_files) for (const f of files) link(ids.step(n), ids.file(f.file_id), "data");
    }
    if (routine) link("trigger:upload", ids.step(data.graph.edges.find(([s]) => s === "__start__")?.[1] ?? ""), "flow");
  } else {
    for (const a of agents) {
      link(trigger, ids.agent(a.var), "agent");
      if (routine) link("trigger:upload", ids.agent(a.var), "agent");
      link(ids.agent(a.var), output, "output");
      if (routine) link(ids.agent(a.var), "output:routine", "output");
      // Files no tool claims still feed the agent.
      if (!(a.tools ?? []).some((t) => t.uses_files)) for (const f of files) link(ids.file(f.file_id), ids.agent(a.var), "data");
    }
  }
  if (data.kind === "workflow" && routine) {
    const last = data.graph?.edges.filter(([, t]) => t === "__end__").map(([s]) => ids.step(s)) ?? [];
    for (const s of last) link(s, "output:routine", "output");
  }

  return layout(nodes, edges);
}

function layout(nodes, edges) {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 26, ranksep: 70, marginx: 10, marginy: 10 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of nodes) g.setNode(n.id, { width: NODE_W, height: NODE_H });
  for (const e of edges) g.setEdge(e.source, e.target);
  dagre.layout(g);
  return {
    nodes: nodes.map((n) => {
      const p = g.node(n.id);
      return { ...n, position: { x: p.x - NODE_W / 2, y: p.y - NODE_H / 2 } };
    }),
    edges,
  };
}

// The order things happened in the last run, as node ids with a short note each.
export function replaySteps(trace = [], data) {
  const agents = data.structure?.agents ?? [];
  const toolNode = (agentVar, toolName) => {
    const owner = agents.find((a) => a.var === agentVar && a.tools?.some((t) => t.name === toolName))
      ?? agents.find((a) => a.tools?.some((t) => t.name === toolName));
    return owner ? ids.tool(owner.var, toolName) : null;
  };
  const snippet = (v) => {
    const text = typeof v === "string" ? v : JSON.stringify(v);
    return text && text.length > 160 ? `${text.slice(0, 160)}…` : text;
  };
  const out = [];
  let lastAgent = null;
  let lastStep = null;
  for (const m of trace) {
    if (m.node && m.node !== lastStep) {
      lastStep = m.node;
      out.push({ id: ids.step(m.node), note: `Step: ${humanize(m.node)}` });
    }
    const agentVar = m.agent ?? agents[0]?.var;
    if (agentVar && agentVar !== lastAgent) {
      lastAgent = agentVar;
      out.push({ id: ids.agent(agentVar), note: `${humanize(agentVar)} is thinking` });
    }
    for (const p of m.parts ?? []) {
      if (p.part_kind === "tool-call") {
        const id = toolNode(agentVar, p.tool_name);
        if (id) out.push({ id, note: `Called with ${snippet(p.args) || "no arguments"}` });
      } else if (p.part_kind === "tool-return") {
        const id = toolNode(agentVar, p.tool_name);
        if (id) out.push({ id, note: `Returned ${snippet(p.content)}` });
      }
    }
  }
  out.push({ id: "output", note: "Answer delivered" });
  return out;
}

// The node a live event belongs to (see live.jsx): the tool for tool calls, otherwise the
// agent (or the workflow step) that is working.
export function liveNodeId(event, data) {
  if (!event) return null;
  const agents = data?.structure?.agents ?? [];
  if (event.type === "tool_start" || event.type === "tool_end") {
    const owner = agents.find((a) => a.var === event.agent && a.tools?.some((t) => t.name === event.tool))
      ?? agents.find((a) => a.tools?.some((t) => t.name === event.tool));
    if (owner) return ids.tool(owner.var, event.tool);
  }
  if (event.type === "writing" && !event.agent && !event.node) return "output";
  const agentVar = event.agent ?? (agents.length === 1 ? agents[0].var : null);
  if (agentVar && agents.some((a) => a.var === agentVar)) return ids.agent(agentVar);
  if (event.node) return ids.step(event.node);
  return agents[0] ? ids.agent(agents[0].var) : null;
}
