// Home: a one-line status, "What do you want to build?", what needs your attention,
// and your finished agents.

import { CheckCircle2, PartyPopper, Wallet } from "lucide-react";
import { BuildBox } from "../NewBuild.jsx";
import YourCards from "./Cards.jsx";
import { AgentGallery, KpiRow } from "./Dashboard.jsx";
import RunsChart from "../charts/RunsChart.jsx";
import { PageHeader, SkeletonCard, money } from "../ui.jsx";
import { AttentionRow, BuildingRow, attentionGroups } from "./buildParts.jsx";
import { useHiddenRuns } from "../build/Danger.jsx";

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
  const hidden = useHiddenRuns();
  if (!dash) return <><SkeletonCard lines={2} /><SkeletonCard lines={2} /></>;
  const { building, todo } = attentionGroups(dash.builds.filter((b) => !hidden.has(b.run_id)));
  // The same number as the sidebar's Review badge (minus anything deleted a moment ago).
  const justDeleted = attentionGroups(dash.builds.filter((b) => hidden.has(b.run_id))).todo.length;
  const total = Math.max(0, (dash.counts?.needs_you ?? todo.length) - justDeleted);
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
      {limit && todo.length > limit && <a className="link-quiet small more" href="#/review">See all {total}</a>}
    </div>
  );
}

// Returning users (3+ agents) get a compact build box with the templates folded away, then
// what needs them, their agents, and the numbers. New users keep the templates up front.
export default function Home({ dash, onStarted }) {
  const hidden = useHiddenRuns();
  const count = (dash?.agents ?? []).filter((a) => !hidden.has(a.run_id)).length;
  const returning = count >= 3;

  const attention = (
    <section className="home-section" key="attention">
      <div className="section-head">
        <h2>Needs your attention</h2>
        <a className="link-quiet small" href="#/review">Open Review</a>
      </div>
      <AttentionList dash={dash} limit={5} />
    </section>
  );
  const agents = (
    <section className="home-section" key="agents">
      <div className="section-head">
        <h2>Your agents</h2>
        {count > (returning ? 8 : 6) && <a className="link-quiet small" href="#/agents">See all {count}</a>}
      </div>
      <AgentGallery dash={dash} limit={returning ? 8 : 6} />
    </section>
  );
  const numbers = (
    <section className="home-section" key="numbers">
      {returning && <div className="section-head"><h2>Activity</h2></div>}
      <KpiRow dash={dash} />
      {dash?.runs_daily && <RunsChart daily={dash.runs_daily} />}
    </section>
  );
  const cards = <YourCards key="cards" />;

  return (
    <div className="page home">
      <PageHeader eyebrow={<StatusLine dash={dash} />} title="What do you want to build?" />
      <section className="home-hero" aria-label="Build an agent">
        <BuildBox onStarted={onStarted} compact={returning} />
      </section>
      {returning ? [attention, cards, agents, numbers] : [numbers, cards, attention, agents]}
    </div>
  );
}
