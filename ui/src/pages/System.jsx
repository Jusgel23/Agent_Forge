// "Under the hood": the technical views, one tab each.

import { useState } from "react";
import {
  Activity, BarChart3, Bot, Brain, Cpu, Database, Globe, Hammer, KeyRound, Link2, Send, Server, ShieldCheck, Sparkles, Target, Users, Wallet,
  Workflow, XCircle, CheckCircle2,
} from "lucide-react";
import { ProtectButton, roleLabel, useAuth } from "../auth.jsx";
import People from "./People.jsx";
import Keys from "./Keys.jsx";
import Destinations from "./Destinations.jsx";
import { FriendlyFeed, Timeline } from "../activity.jsx";
import RoleBars from "../charts/RoleBars.jsx";
import SpendChart from "../charts/SpendChart.jsx";
import TokenChart from "../charts/TokenChart.jsx";
import { KnowledgeSection } from "../Knowledge.jsx";
import { navigate, openBuild } from "../router.js";
import { CopyButton } from "../shared.jsx";
import SitesView from "../SitesView.jsx";
import { Card, IconChip, PageHeader, Skeleton, SkeletonCard, money } from "../ui.jsx";
import { BuildsList } from "./Builds.jsx";

const TABS = [
  { key: "insights", label: "Insights", icon: BarChart3 },
  { key: "activity", label: "Activity", icon: Activity },
  { key: "knowledge", label: "Knowledge", icon: Brain },
  { key: "sites", label: "Sites", icon: Globe },
  { key: "keys", label: "Keys", icon: KeyRound },
  { key: "destinations", label: "Destinations", icon: Send },
  { key: "builds", label: "All builds", icon: Hammer },
  { key: "system", label: "System", icon: Server },
  { key: "people", label: "People", icon: Users, admin: true },
];

export default function SystemPage({ dash, query }) {
  const { isAdmin } = useAuth();
  const tabs = TABS.filter((t) => !t.admin || isAdmin);
  const tab = tabs.some((t) => t.key === query.get("tab")) ? query.get("tab") : "insights";
  return (
    <div className="page">
      <PageHeader title="Under the hood"
                  subtitle="Costs, history, what your agents have learned, the websites they can use, and the services behind it." />
      <nav className="tabs wide-tabs" aria-label="Under the hood sections">
        {tabs.map(({ key, label, icon: Icon }) => (
          <button key={key} className={tab === key ? "active" : ""} aria-current={tab === key ? "page" : undefined}
                  onClick={() => navigate(`/system?tab=${key}`)}>
            <Icon />{label}
          </button>
        ))}
      </nav>
      {tab === "insights" && <Insights dash={dash} />}
      {tab === "activity" && <ActivityTab dash={dash} />}
      {tab === "knowledge" && <KnowledgeTab dash={dash} />}
      {tab === "sites" && <SitesView onOpenBuild={openBuild} />}
      {tab === "keys" && <Keys />}
      {tab === "destinations" && <Destinations />}
      {tab === "builds" && <BuildsList dash={dash} status={query.get("status")} />}
      {tab === "system" && <SystemTab dash={dash} />}
      {tab === "people" && <People />}
    </div>
  );
}

function StatGrid({ stats }) {
  return (
    <div className="stat-grid">
      {stats.map((s) => (
        <div key={s.label} className="card stat" title={s.title}>
          <IconChip icon={s.icon} tone={s.tone} />
          <div>
            <div className="stat-value">{s.value ?? <Skeleton width={48} height={22} />}</div>
            <div className="muted small">{s.label}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

function Insights({ dash }) {
  const rate = dash?.runs.success_rate;
  return (
    <>
      <StatGrid stats={[
        { label: dash ? `This month (building ${money(dash.spend.month_build ?? 0, 2)} · running ${money(dash.spend.month_run ?? 0, 2)})` : "This month",
          value: dash && money(dash.spend.month, 2), icon: Wallet, tone: "magenta", title: dash && `Budget ${money(dash.spend.budget_month, 2)}` },
        { label: "Spent today", value: dash && money(dash.spend.today, 2), icon: Wallet, tone: "violet" },
        { label: "Runs that worked · last 30 days", value: dash && (rate == null ? "–" : `${Math.round(rate * 100)}%`), icon: Target, tone: "teal", title: dash && `${dash.runs.ok} of ${dash.runs.total} runs` },
        { label: "Builds", value: dash?.counts.total, icon: Hammer, tone: "blue" },
        { label: "Finished agents", value: dash?.counts.approved, icon: Bot, tone: "green" },
      ]} />
      {dash ? (
        <div className="chart-grid">
          <TokenChart daily={dash.daily} />
          <SpendChart daily={dash.daily} />
          <RoleBars roles={dash.cost_by_role} title="Building cost by role (this month)" />
        </div>
      ) : <div className="chart-grid"><SkeletonCard lines={6} /><SkeletonCard lines={6} /></div>}
    </>
  );
}

function ActivityTab({ dash }) {
  const [technical, setTechnical] = useState(false);
  return (
    <Card title={technical ? "Activity log" : "What happened"} icon={Activity} tone="teal"
          action={
            <label className="switch">
              <input type="checkbox" checked={technical} onChange={(e) => setTechnical(e.target.checked)} />
              <span className="switch-track" /><span className="small muted">Show technical details</span>
            </label>
          }>
      {!dash ? <Skeleton height={200} /> : technical ? <Timeline items={dash.activity} /> : <FriendlyFeed items={dash.activity} />}
    </Card>
  );
}

function KnowledgeTab({ dash }) {
  const k = dash?.integrations.knowledge;
  const docs = Object.values(dash?.integrations.docs_chunks ?? {}).reduce((s, v) => s + v, 0);
  return (
    <>
      <StatGrid stats={[
        { label: "Capabilities", value: k?.capability, icon: Workflow, tone: "teal" },
        { label: "Endpoints", value: k?.endpoint, icon: Link2, tone: "violet" },
        { label: "Sites", value: k?.site, icon: Globe, tone: "blue" },
        { label: "Proven agents", value: k?.agent, icon: Bot, tone: "magenta" },
        { label: "Docs chunks", value: dash ? docs.toLocaleString() : undefined, icon: Database, tone: "amber",
          title: Object.entries(dash?.integrations.docs_chunks ?? {}).map(([n, v]) => `${n}: ${v}`).join(", ") },
      ]} />
      <KnowledgeSection onOpenBuild={openBuild} />
    </>
  );
}

// Accounts: open mode offers to protect Agent Forge; signed in shows who you are.
function AccountsCard() {
  const { openMode, user, isAdmin } = useAuth();
  return (
    <Card title="Accounts" icon={ShieldCheck} tone="gray" className="accounts-card">
      {openMode ? (
        <div className="accounts-open">
          <p className="muted small">Anyone who can open this page can use and change everything. Create an account to require signing in; you'll be the admin and can add other people.</p>
          <ProtectButton className="small-btn protect-btn" />
        </div>
      ) : user ? (
        <div className="accounts-open">
          <p className="muted small">Signing in is required. You're signed in as <strong>{user.name || user.email}</strong> ({roleLabel(user.role).toLowerCase()}).</p>
          {isAdmin && <a className="small-btn btn" href="#/system?tab=people"><Users />Manage people</a>}
        </div>
      ) : null}
    </Card>
  );
}

function SystemTab({ dash }) {
  if (!dash) return <div className="split"><SkeletonCard lines={6} /><SkeletonCard lines={6} /></div>;
  const i = dash.integrations;
  const docs = Object.entries(i.docs_chunks ?? {});
  return (
    <div className="split system-split">
      <div className="split-col">
      <AccountsCard />
      <Card title="Services" icon={Server} tone="green"
            action={<span className={`count-chip tone-${dash.health_ok === dash.health.length ? "green" : "amber"}`}>{dash.health_ok}/{dash.health.length} up</span>}>
        <div className="service-list">
          {dash.health.map((h) => (
            <div key={h.name} className={`service ${h.up ? "up" : "down"}`}>
              {h.up ? <CheckCircle2 aria-hidden="true" /> : <XCircle aria-hidden="true" />}
              <span>{h.name}</span>
              <span className="faint small">{h.up ? "Running" : "Down"}</span>
            </div>
          ))}
        </div>
      </Card>
      </div>
      <Card title="Integrations" icon={Sparkles} tone="blue" className="integrations">
        <IntRow icon={Cpu} tone="violet" title="Models">
          builder <code>{i.models?.builder}</code> · agents <code>{i.models?.agents}</code>
        </IntRow>
        <IntRow icon={Sparkles} tone="magenta" title="MCP server" action={i.mcp_url && <CopyButton text={i.mcp_url} />}>
          <code>{i.mcp_url}</code>
        </IntRow>
        <IntRow icon={Globe} tone="teal" title={`Websites agents can visit · ${i.registry_sites?.length ?? 0} site${i.registry_sites?.length === 1 ? "" : "s"}`}>
          <span className="int-chips">
            {(i.registry_sites ?? []).slice(0, 6).map((s) => <span key={s.host} className="site-chip" title={s.description}>{s.host}</span>)}
            {!i.registry_sites?.length && "none yet"}
          </span>
        </IntRow>
        <IntRow icon={Brain} tone="green" title="Knowledge graph">
          {i.knowledge?.capability ?? 0} capabilities · {i.knowledge?.endpoint ?? 0} endpoints · {i.knowledge?.site ?? 0} sites · {i.knowledge?.agent ?? 0} agents
        </IntRow>
        <IntRow icon={Database} tone="amber" title="Docs index">
          {docs.map(([k, v]) => `${k} ${v.toLocaleString()}`).join(" · ") || "empty"} chunks
          {i.embeddings && <div className="clamp-1" title={i.embeddings}>{i.embeddings}</div>}
        </IntRow>
      </Card>
    </div>
  );
}

function IntRow({ icon, tone, title, action, children }) {
  return (
    <div className="int-row">
      <IconChip icon={icon} tone={tone} size="sm" />
      <div className="int-main">
        <div className="small">{title}</div>
        <div className="faint tiny">{children}</div>
      </div>
      {action}
    </div>
  );
}
