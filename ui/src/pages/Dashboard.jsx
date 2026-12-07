// Home dashboard pieces: the KPI row and the agents gallery (gradient cards).

import { useState } from "react";
import { Activity, Bot, CheckCircle2, Plus, Search, Zap } from "lucide-react";
import { scheduleLabel } from "../app/schedule.js";
import { displayName } from "../build/Header.jsx";
import { useHiddenRuns } from "../build/Danger.jsx";
import { navigate, openAgent } from "../router.js";
import { shortDate, timeAgo } from "../shared.jsx";
import { Empty, SkeletonCard, iconFor } from "../ui.jsx";
import { ItemMenu, useRunInfo } from "./buildParts.jsx";

function Change({ value, points = false }) {
  if (value == null) return null;
  const up = value >= 0;
  const text = points ? `${up ? "+" : ""}${Math.round(value * 100)} pts` : `${up ? "+" : ""}${Math.round(value * 100)}%`;
  return <span className={`trend ${up ? "up" : "down"}`}>{up ? "▲" : "▼"} {text}</span>;
}

export function KpiRow({ dash }) {
  if (!dash?.kpis) return <div className="kpi-row">{[0, 1, 2, 3].map((i) => <SkeletonCard key={i} lines={2} height={110} />)}</div>;
  const k = dash.kpis;
  const tiles = [
    { label: "Total agents", value: k.agents.value, change: <Change value={k.agents.change} />, icon: Bot, tone: "violet" },
    { label: "Active now", value: k.active.value, sub: `${k.active.scheduled} scheduled`, icon: Zap, tone: "teal" },
    { label: "Runs (30 days)", value: k.runs_30d.value, change: <Change value={k.runs_30d.change} />, icon: Activity, tone: "magenta" },
    { label: "Success rate · last 30 days", value: k.success_rate.value == null ? "–" : `${Math.round(k.success_rate.value * 100)}%`, change: <Change value={k.success_rate.change} points />, icon: CheckCircle2, tone: "green" },
  ];
  return (
    <div className="kpi-row">
      {tiles.map((t) => (
        <div key={t.label} className={`kpi-tile tone-${t.tone}`}>
          <div className="kpi-tile-head"><span className="kpi-tile-label">{t.label}</span><t.icon aria-hidden="true" /></div>
          <div className="kpi-tile-value">{t.value}</div>
          <div className="kpi-tile-foot">{t.change}{t.sub && <span className="faint small">{t.sub}</span>}</div>
        </div>
      ))}
    </div>
  );
}

// Gallery cards share one calm surface; the agent's type adds a soft tint and colours its
// small icon (report: blue, chat: indigo, not known yet: neutral). See .gallery-art in styles.css.
const typeOf = (mode) => (mode === "report" ? "report" : mode ? "chat" : "plain");

function statusOf(agent) {
  if (agent.schedule?.kind && agent.schedule.kind !== "off") return { text: `Scheduled · ${scheduleLabel(agent.schedule).replace("Updates: ", "")}`, tone: "violet" };
  if (agent.last_run_at) return { text: `Last run ${timeAgo(agent.last_run_at)}`, tone: "green" };
  return { text: "Idle", tone: "gray" };
}

function GalleryCard({ agent }) {
  const Icon = iconFor(agent.description);
  const info = useRunInfo(agent.run_id);
  const status = statusOf(agent);
  const mode = agent.mode ?? info?.mode;
  const name = displayName(agent);
  return (
    <article className="gallery-card" role="link" tabIndex={0}
             onClick={() => openAgent(agent.run_id)} onKeyDown={(e) => e.key === "Enter" && openAgent(agent.run_id)}>
      <div className={`gallery-art type-${typeOf(mode)}`}>
        <div className="gallery-art-top">
          <span className="gallery-icon"><Icon aria-hidden="true" /></span>
          <span className="gallery-art-actions">
            {mode && <span className="gallery-mode">{mode === "report" ? "Report" : "Chat"}</span>}
            <ItemMenu runId={agent.run_id} name={name} className="gallery-more" />
          </span>
        </div>
        <h3 className="clamp-2">{name}</h3>
        {agent.description && agent.description !== name && <p className="clamp-2">{agent.description}</p>}
      </div>
      <div className="gallery-meta">
        <div><span className="faint tiny">Created</span><span className="small">{shortDate(agent.created_at)}</span></div>
        <div><span className="faint tiny">Total runs</span><span className="small">{agent.total_runs}</span></div>
        <span className={`pill tone-${status.tone}`}><span className="dot" />{status.text}</span>
      </div>
    </article>
  );
}

// The approved agents from /api/dashboard, joined with builds for their description.
export function galleryAgents(dash) {
  if (!dash) return null;
  const byId = Object.fromEntries((dash.builds ?? []).map((b) => [b.run_id, b]));
  return (dash.agents ?? []).map((a) => ({
    ...a, description: a.description ?? byId[a.run_id]?.description ?? "", name: a.name ?? byId[a.run_id]?.name ?? null,
    display_name: a.display_name ?? byId[a.run_id]?.display_name,
  }));
}

export function AgentGallery({ dash, limit, searchable = false, showCreate = true }) {
  const [query, setQuery] = useState("");
  const hidden = useHiddenRuns();
  const all = galleryAgents(dash)?.filter((a) => !hidden.has(a.run_id)) ?? null;
  if (!all) return <div className="gallery-grid">{[0, 1, 2].map((i) => <SkeletonCard key={i} lines={4} height={230} />)}</div>;
  const q = query.trim().toLowerCase();
  const shown = all.filter((a) => !q || a.description.toLowerCase().includes(q) || displayName(a).toLowerCase().includes(q)).slice(0, limit);
  return (
    <>
      {(searchable && all.length > 3) && (
        <label className="search gallery-search">
          <Search aria-hidden="true" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find an agent…" aria-label="Find an agent" />
        </label>
      )}
      {all.length === 0
        ? <div className="card"><Empty icon={Bot}>No finished agents yet. When you approve a build, it shows up here.</Empty></div>
        : (
          <div className="gallery-grid">
            {shown.map((a) => <GalleryCard key={a.run_id} agent={a} />)}
            {showCreate && (
              <button className="gallery-create edit-only" onClick={() => navigate("/new")}><Plus />Create an agent</button>
            )}
          </div>
        )}
    </>
  );
}
