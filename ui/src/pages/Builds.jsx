// The full build list (Under the hood > All builds). One build's page is RunView.jsx.

import { useState } from "react";
import { Hammer, Search } from "lucide-react";
import { navigate } from "../router.js";
import { Empty, STATUS_FILTERS, SkeletonCard } from "../ui.jsx";
import { BuildCard } from "./buildParts.jsx";
import { useHiddenRuns } from "../build/Danger.jsx";

export function BuildsList({ dash, status }) {
  const [query, setQuery] = useState("");
  const filter = STATUS_FILTERS.find((c) => c.key === status);
  const hidden = useHiddenRuns();
  const builds = (dash?.builds ?? []).filter((b) => !hidden.has(b.run_id));
  const q = query.trim().toLowerCase();
  const shown = builds.filter((b) => (!filter || filter.match(b.status)) && (!q || b.description.toLowerCase().includes(q) || (b.display_name ?? "").toLowerCase().includes(q) || b.run_id.startsWith(q)));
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

