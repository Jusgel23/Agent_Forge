// Layout: run list on the left; on the right either the "new build" form or one run,
// with two tabs: Build (live progress, plan, code, feedback) and Logs.

import { useEffect, useState } from "react";
import { api } from "./api.js";
import RunList from "./RunList.jsx";
import NewBuild from "./NewBuild.jsx";
import RunView from "./RunView.jsx";
import LogsView from "./LogsView.jsx";

export default function App() {
  const [runs, setRuns] = useState([]);
  const [selected, setSelected] = useState(null); // run_id, or null for "new build"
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
        <button className="primary wide" onClick={() => setSelected(null)}>+ New build</button>
        <RunList runs={runs} selected={selected} onSelect={open} />
      </aside>
      <main className="main">
        {selected === null ? (
          <NewBuild onStarted={(runId) => { refreshRuns(); open(runId); }} />
        ) : (
          <>
            <nav className="tabs">
              <button className={tab === "build" ? "active" : ""} onClick={() => setTab("build")}>Build</button>
              <button className={tab === "logs" ? "active" : ""} onClick={() => setTab("logs")}>Logs</button>
            </nav>
            {tab === "build"
              ? <RunView key={selected} runId={selected} onChange={refreshRuns} />
              : <LogsView key={selected} runId={selected} />}
          </>
        )}
      </main>
    </div>
  );
}
