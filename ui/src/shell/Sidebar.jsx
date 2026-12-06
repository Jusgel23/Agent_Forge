import { BadgeCheck, Bot, Home, Settings2, Sparkles } from "lucide-react";
import Brand from "../Brand.jsx";

export const NAV = [
  { page: "home", href: "#/", label: "Home", icon: Home },
  { page: "new", href: "#/new", label: "Build", icon: Sparkles },
  { page: "review", href: "#/review", label: "Review", icon: BadgeCheck, count: (c) => (c?.awaiting_feedback ?? 0) + (c?.awaiting_answers ?? 0) },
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

export default function Sidebar({ page, counts, degraded, onSamePage }) {
  return (
    <aside className="sidebar">
      <a className="brand-link" href="#/" aria-label="Agent Forge home" onClick={sameAware("#/", onSamePage)}><Brand /></a>
      <nav className="nav" aria-label="Main">
        {NAV.map((item) => (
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
    </aside>
  );
}
