// The full build list (Under the hood > All builds) and one build's page.

import { useState } from "react";
import { ArrowLeft, Hammer, Search } from "lucide-react";
import RunView from "../RunView.jsx";
import { navigate } from "../router.js";
import { Empty, STATUS_FILTERS, SkeletonCard } from "../ui.jsx";
import { BuildCard } from "./buildParts.jsx";

export function BuildsList({ dash, status }) {
  const [query, setQuery] = useState("");
  const filter = STATUS_FILTERS.find((c) => c.key === status);
  const builds = dash?.builds ?? [];
  const q = query.trim().toLowerCase();
  const shown = builds.filter((b) => (!filter || filter.match(b.status)) && (!q || b.description.toLowerCase().includes(q) || b.run_id.startsWith(q)));
  const setStatus = (key) => navigate(`/system?tab=builds${key ? `&status=${key}` : ""}`);

  return (
    <>
      <div className="toolbar">
        <label className="search">
          <Search aria-hidden="true" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search builds…" aria-label="Search builds" />
        </label>
        <div className="filter-chips" role="group" aria-label="Filter by status">
          <button className={`filter-chip ${!filter ? "on" : ""}`} onClick={() => setStatus(null)}>
            All <span className="faint">{builds.length}</span>
          </button>
          {STATUS_FILTERS.map((c) => (
            <button key={c.key} className={`filter-chip tone-${c.tone} ${filter?.key === c.key ? "on" : ""}`} onClick={() => setStatus(c.key)}>
              <span className="dot" />{c.label} <span className="faint">{builds.filter((b) => c.match(b.status)).length}</span>
            </button>
          ))}
        </div>
      </div>
      {!dash ? (
        <div className="build-grid">{Array.from({ length: 6 }, (_, i) => <SkeletonCard key={i} lines={3} height={140} />)}</div>
      ) : shown.length === 0 ? (
        <div className="card"><Empty icon={Hammer}>{builds.length ? "No builds match." : "No builds yet."}</Empty></div>
      ) : (
        <div className="build-grid">{shown.map((b) => <BuildCard key={b.run_id} build={b} />)}</div>
      )}
    </>
  );
}

// `section`: "try" scrolls to Try it; "logs" opens Details on the logs.
export function BuildDetail({ runId, section, onChange }) {
  const back = () => (window.history.length > 1 ? window.history.back() : navigate("/"));
  return (
    <div className="page detail">
      <div className="detail-bar">
        <button className="back" onClick={back}><ArrowLeft />Back</button>
      </div>
      <RunView key={runId} runId={runId} section={section} onChange={onChange} onOpenBuild={(id) => navigate(`/builds/${id}`)} />
    </div>
  );
}
