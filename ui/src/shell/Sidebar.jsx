import { BadgeCheck, Bot, Home, Monitor, Moon, Settings2, Sparkles, Sun } from "lucide-react";
import { setThemePref, useTheme } from "../theme.js";
import Brand from "../Brand.jsx";
import AlertsButton from "./Alerts.jsx";
import { AccountButton, useAuth } from "../auth.jsx";

export const NAV = [
  { page: "home", href: "#/", label: "Home", icon: Home },
  { page: "new", href: "#/new", label: "Build", icon: Sparkles },
  { page: "review", href: "#/review", label: "Review", icon: BadgeCheck, count: (c) => c?.needs_you ?? 0 },
  { page: "agents", href: "#/agents", label: "My agents", icon: Bot, count: (c) => c?.approved, quiet: true },
];

const currentHash = () => {
  const h = window.location.hash;
  return h === "" || h === "#" ? "#/" : h;
};

// A link to where you already are fires no hashchange; hand it to onSamePage instead.
function sameAware(href, onSamePage) {
  return (e) => {
    if (currentHash() !== href) return;
    e.preventDefault();
    onSamePage();
  };
}

function NavItem({ item, active, counts, onSamePage }) {
  const { href, label, icon: Icon, count, quiet } = item;
  const n = count?.(counts) ?? 0;
  return (
    <a href={href} className={`nav-item ${active ? "active" : ""}`} aria-current={active ? "page" : undefined}
       onClick={sameAware(href, onSamePage)}>
      <Icon aria-hidden="true" />
      <span>{label}</span>
      {n > 0 && <span className={`nav-badge ${quiet ? "quiet" : ""}`}>{n}</span>}
    </a>
  );
}

function ThemeToggle() {
  const { pref } = useTheme();
  const options = [["light", Sun, "Light"], ["dark", Moon, "Dark"], ["system", Monitor, "Match system"]];
  return (
    <div className="theme-toggle" role="group" aria-label="Theme">
      {options.map(([key, Icon, label]) => (
        <button key={key} aria-pressed={pref === key} onClick={() => setThemePref(key)} title={label} aria-label={label}><Icon /></button>
      ))}
    </div>
  );
}

export default function Sidebar({ page, counts, builds, degraded, onSamePage }) {
  const { canEdit } = useAuth();
  const nav = canEdit ? NAV : NAV.filter((item) => item.page !== "new");
  return (
    <aside className="sidebar">
      <a className="brand-link" href="#/" aria-label="Agent Forge home" onClick={sameAware("#/", onSamePage)}><Brand /></a>
      <nav className="nav" aria-label="Main">
        {nav.map((item) => (
          <NavItem key={item.page} item={item} active={page === item.page} counts={counts} onSamePage={onSamePage} />
        ))}
      </nav>
      <nav className="nav nav-bottom" aria-label="Technical">
        <a href="#/system" className={`nav-item ${page === "system" ? "active" : ""}`} aria-current={page === "system" ? "page" : undefined}
           onClick={sameAware("#/system", onSamePage)}>
          <Settings2 aria-hidden="true" />
          <span>Under the hood</span>
          {degraded && <span className="status-dot bad" title="A service is down" />}
        </a>
      </nav>
      <div className="sidebar-account"><AccountButton /></div>
      <div className="sidebar-foot">
        <AlertsButton builds={builds} />
        <ThemeToggle />
      </div>
    </aside>
  );
}
