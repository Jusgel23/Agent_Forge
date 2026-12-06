// Home: a one-line status, "What do you want to build?", what needs your attention,
// and your finished agents.

import { Bot, CheckCircle2, PartyPopper, Wallet } from "lucide-react";
import { BuildBox } from "../NewBuild.jsx";
import YourCards from "./Cards.jsx";
import { Empty, SkeletonCard, money } from "../ui.jsx";
import { AgentTile, AttentionRow, BuildingRow, attentionGroups, sitesFor, useAgentSites } from "./buildParts.jsx";

export function StatusLine({ dash }) {
  if (!dash) return <div className="status-line"><span className="skeleton" style={{ width: 320, height: 14 }} /></div>;
  const down = dash.health.filter((h) => !h.up).map((h) => h.name);
  return (
    <div className={`status-line ${down.length ? "bad" : ""}`}>
      <span className="status-item" title={dash.health.map((h) => `${h.name}: ${h.up ? "up" : "down"}`).join("\n")}>
        <span className={`status-dot ${down.length ? "bad" : "ok"}`} />
        {down.length === 0
          ? "All systems running"
          : `${down.length} service${down.length === 1 ? "" : "s"} down: ${down.join(", ")}`}
      </span>
      <span className="status-sep" aria-hidden="true">·</span>
      <span className="status-item">
        <Wallet aria-hidden="true" />{money(dash.spend.month, 2)} spent this month of {money(dash.spend.budget_month, 0)}
      </span>
    </div>
  );
}

export function AttentionList({ dash, limit }) {
  if (!dash) return <><SkeletonCard lines={2} /><SkeletonCard lines={2} /></>;
  const { building, todo } = attentionGroups(dash.builds);
  const shown = limit ? todo.slice(0, limit) : todo;
  return (
    <div className="attention-list">
      {building.map((b) => <BuildingRow key={b.run_id} build={b} />)}
      {todo.length === 0 && building.length === 0 && (
        <div className="all-clear"><PartyPopper aria-hidden="true" /><div><strong>You're all caught up</strong><div className="muted small">Nothing needs you right now.</div></div></div>
      )}
      {todo.length === 0 && building.length > 0 && (
        <div className="all-clear small-clear"><CheckCircle2 aria-hidden="true" /><span className="muted small">Nothing else needs you right now.</span></div>
      )}
      {shown.map((b) => <AttentionRow key={b.run_id} build={b} />)}
      {limit && todo.length > limit && <a className="link-quiet small more" href="#/review">See all {todo.length}</a>}
    </div>
  );
}

export function AgentGrid({ dash, agents, limit }) {
  const siteMap = useAgentSites();
  if (!dash) return <div className="tile-grid">{[0, 1, 2].map((i) => <SkeletonCard key={i} lines={4} height={260} />)}</div>;
  if (!agents.length) {
    return <div className="card"><Empty icon={Bot}>No finished agents yet. When you approve a build, it shows up here.</Empty></div>;
  }
  return (
    <div className="tile-grid">
      {agents.slice(0, limit).map((b) => <AgentTile key={b.run_id} build={b} sites={sitesFor(b, siteMap, dash.integrations.registry_sites)} />)}
    </div>
  );
}

export default function Home({ dash, onStarted }) {
  const agents = dash?.builds.filter((b) => b.status === "approved") ?? [];
  return (
    <div className="page home">
      <StatusLine dash={dash} />
      <YourCards />

      <section className="home-hero">
        <div className="hero-glow" aria-hidden="true" />
        <h1 className="hero-title">What do you want to <span className="gradient-text">build?</span></h1>
        <BuildBox onStarted={onStarted} />
      </section>

      <section className="home-section">
        <div className="section-head">
          <h2>Needs your attention</h2>
          <a className="link-quiet small" href="#/review">Open Review</a>
        </div>
        <AttentionList dash={dash} limit={5} />
      </section>

      <section className="home-section">
        <div className="section-head">
          <h2>Your agents</h2>
          {agents.length > 4 && <a className="link-quiet small" href="#/agents">See all {agents.length}</a>}
        </div>
        <AgentGrid dash={dash} agents={agents} limit={4} />
      </section>
    </div>
  );
}

