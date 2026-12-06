// Build-shaped pieces used on several pages: the "needs your attention" row, the agent
// tile, the build card for the full list, and the hook that finds the sites each agent uses.

import { useEffect, useState } from "react";
import { CheckCircle2, Download, MessageCircleQuestion, MessageSquare, RotateCcw, Upload, XCircle } from "lucide-react";
import { api } from "../api.js";
import { openAgent, openBuild } from "../router.js";
import { duration, timeAgo, useTick } from "../shared.jsx";
import { BuildChip, STATUS, STEP_LABELS, artStyle, iconFor, money, needsFixing } from "../ui.jsx";

export const friendlyStep = (build) => STEP_LABELS[build.step] ?? build.step_label ?? "Getting started";

// The builds that want something from you, plus the ones building right now.
export function attentionGroups(builds = []) {
  return {
    building: builds.filter((b) => b.status === "running"),
    todo: builds.filter((b) => b.status === "awaiting_answers" || b.status === "awaiting_feedback" || needsFixing(b.status)),
  };
}

function testRuns(build) {
  if (!build.runs) return "Not tried yet";
  return `Tried ${build.runs} time${build.runs === 1 ? "" : "s"}${build.last_exit === 0 ? "" : " · last try failed"}`;
}

export function AttentionRow({ build }) {
  const fixing = needsFixing(build.status);
  const asking = build.status === "awaiting_answers";
  return (
    <div className={`attention-row ${fixing ? "fixing" : asking ? "asking" : "review"}`}>
      <BuildChip description={build.description} />
      <div className="attention-main">
        <button className="attention-title clamp-1" onClick={() => openBuild(build.run_id)} title={build.description}>
          {build.description}
        </button>
        <div className="attention-sentence">
          {fixing ? "This build stopped. Try again?" : asking ? "Has questions for you" : "Ready for you to review"}
          <span className="faint"> · {fixing || asking ? timeAgo(build.step_started_at || build.started_at) : testRuns(build)}</span>
        </div>
      </div>
      <button className="primary review-btn" onClick={() => openBuild(build.run_id)}>
        {fixing ? <><RotateCcw />Retry</> : asking ? <><MessageCircleQuestion />Answer</> : "Review"}
      </button>
    </div>
  );
}

export function BuildingRow({ build }) {
  useTick(true);
  return (
    <button className="attention-row building" onClick={() => openBuild(build.run_id)}>
      <BuildChip description={build.description} />
      <div className="attention-main">
        <span className="attention-title clamp-1">{build.description}</span>
        <div className="attention-sentence live tone-violet">
          <span className="dot" />{friendlyStep(build)}…
          {build.step_started_at && <span className="faint"> · {duration(build.step_started_at)}</span>}
        </div>
        <div className="progress indeterminate"><span /></div>
      </div>
    </button>
  );
}

// Full build list card (Under the hood > All builds).
export function BuildCard({ build }) {
  const running = build.status === "running";
  useTick(running);
  const meta = STATUS[build.status] ?? STATUS.interrupted;
  return (
    <button className={`build-card status-${build.status}`} onClick={() => openBuild(build.run_id)}>
      <div className="build-card-top">
        <BuildChip description={build.description} size="sm" />
        <span className="build-desc clamp-2">{build.description}</span>
      </div>
      <div className={`build-step tone-${meta.tone} ${running ? "live" : ""}`}>
        <span className="dot" />
        <span className="clamp-1">{running ? `${friendlyStep(build)}…` : meta.label}</span>
        {running && build.step_started_at && <span className="faint nowrap">{duration(build.step_started_at)}</span>}
      </div>
      {running && <div className="progress indeterminate"><span /></div>}
      <div className="build-meta tiny">
        <span>{timeAgo(build.started_at)}</span>
        {build.cost_usd > 0 && <span>{money(build.cost_usd)}</span>}
        {build.runs > 0 && (
          <span className={`last-run ${build.last_exit === 0 ? "ok" : "bad"}`}>
            {build.last_exit === 0 ? <CheckCircle2 /> : <XCircle />}{build.runs} test run{build.runs === 1 ? "" : "s"}
          </span>
        )}
      </div>
    </button>
  );
}

// run_id -> hosts, from what approved agents proved they use.
let sitesCache = null;
export function useAgentSites() {
  const [map, setMap] = useState(sitesCache ?? {});
  useEffect(() => {
    if (sitesCache) return;
    api.knowledge().then((graph) => {
      const next = {};
      for (const cap of graph.capabilities ?? []) {
        const hosts = cap.endpoints.flatMap((e) => e.sites ?? []);
        for (const a of cap.agents ?? []) next[a.run_id] = [...new Set([...(next[a.run_id] ?? []), ...hosts])];
      }
      sitesCache = next;
      setMap(next);
    }).catch(() => {});
  }, []);
  return map;
}

export function sitesFor(build, siteMap, registry = []) {
  const fromRegistry = registry.filter((s) => s.description === build.description).map((s) => s.host);
  return [...new Set([...(siteMap[build.run_id] ?? []), ...fromRegistry])];
}

// run_id -> { files, mode }. Build lists don't include these, so each agent's details are
// fetched once per page load.
const infoCache = new Map();
function useRunInfo(runId) {
  const [info, setInfo] = useState(() => infoCache.get(runId) ?? null);
  useEffect(() => {
    if (infoCache.has(runId)) return;
    api.getRun(runId).then((run) => {
      const next = { files: run.files ?? [], mode: run.agent?.mode ?? null };
      infoCache.set(runId, next);
      setInfo(next);
    }).catch(() => {});
  }, [runId]);
  return info;
}

export function AgentTile({ build, sites = [] }) {
  const Icon = iconFor(build.description);
  const info = useRunInfo(build.run_id);
  const files = info?.files;
  return (
    <article className="agent-tile">
      <div className="agent-art" style={artStyle(build.description)}>
        <span className="agent-art-icon"><Icon aria-hidden="true" /></span>
        {info?.mode && <span className="mode-tag">{info.mode === "report" ? "Report" : "Chat"}</span>}
        {build.runs > 0 && <span className="agent-art-runs">Used {build.runs}×</span>}
      </div>
      <div className="agent-body">
        <button className="agent-title clamp-2" onClick={() => openAgent(build.run_id)} title={build.description}>
          {build.description}
        </button>
        {sites.length > 0 && (
          <div className="agent-sites" title="Websites this agent gets its information from">
            <span className="faint tiny">Uses</span>
            {sites.slice(0, 2).map((h) => <code key={h} className="site-chip">{h}</code>)}
            {sites.length > 2 && <span className="faint tiny">+{sites.length - 2}</span>}
          </div>
        )}
        <div className="faint tiny">Finished {timeAgo(build.finished_at || build.started_at)}</div>
        <div className="agent-actions">
          <button className="primary" onClick={() => openAgent(build.run_id)}><MessageSquare />Open</button>
          <a className="btn" href={api.exportUrl(build.run_id)} title="Download the agent as a zip file"><Download />Download</a>
        </div>
        {files?.length > 0 && (
          <button className="link update-link" onClick={() => openAgent(build.run_id)}
                  title={`Works with ${files.map((f) => f.filename).join(", ")}`}>
            <Upload />Upload new version of its data
          </button>
        )}
      </div>
    </article>
  );
}
