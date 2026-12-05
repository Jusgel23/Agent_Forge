// Layout: run list on the left; on the right the "new build" form, the Sites page, or one
// run with two tabs: Build (live progress, plan, code, feedback) and Logs.

import { useEffect, useState } from "react";
import { api } from "./api.js";
import RunList from "./RunList.jsx";
import NewBuild from "./NewBuild.jsx";
import RunView from "./RunView.jsx";
import LogsView from "./LogsView.jsx";
import SitesView from "./SitesView.jsx";

const NEW = null;
const SITES = "sites";

export default function App() {
  const [runs, setRuns] = useState([]);
  const [selected, setSelected] = useState(NEW); // a run_id, NEW, or SITES
  const [tab, setTab] = useState("build");

  const refreshRuns = () => api.listRuns().then(setRuns).catch(() => {});

  useEffect(() => {
    refreshRuns();
    const timer = setInterval(refreshRuns, 10000);
    return () => clearInterval(timer);
  }, []);

  const open = (runId) => {
    setSelected(runId);
    setTab("build");
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <h1>Agent Forge</h1>
        <button className="primary wide" onClick={() => setSelected(NEW)}>+ New build</button>
        <button className={`wide nav-link ${selected === SITES ? "active" : ""}`} onClick={() => setSelected(SITES)}>
          Sites agents can reach
        </button>
        <RunList runs={runs} selected={selected} onSelect={open} />
      </aside>
      <main className="main">
        {selected === NEW ? (
          <NewBuild onStarted={(runId) => { refreshRuns(); open(runId); }} />
        ) : selected === SITES ? (
          <SitesView onOpenBuild={open} />
        ) : (
          <>
            <nav className="tabs">
              <button className={tab === "build" ? "active" : ""} onClick={() => setTab("build")}>Build</button>
              <button className={tab === "logs" ? "active" : ""} onClick={() => setTab("logs")}>Logs</button>
            </nav>
            {tab === "build"
              ? <RunView key={selected} runId={selected} onChange={refreshRuns} onOpenBuild={open} />
              : <LogsView key={selected} runId={selected} />}
          </>
        )}
      </main>
    </div>
  );
}
