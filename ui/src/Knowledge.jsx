// Knowledge graph views: what a build matched before planning, and the whole graph
// (capabilities -> endpoints -> sites, and the approved agents that proved them).

import { useEffect, useState } from "react";
import { Brain, Link2, RefreshCw, Search, Workflow } from "lucide-react";
import { api } from "./api.js";
import { IconChip } from "./ui.jsx";
import { displayName } from "./build/Header.jsx";

// On a build: what the knowledge graph matched before the planner started
export function KnowledgeMatches({ matches, onOpenBuild }) {
  if (matches == null) return null;   // builds from before the graph existed
  return (
    <details className="panel knowledge" open={matches.length > 0}>
      <summary>
        <h3>What we already knew</h3>
        <span className="muted small">
          {" "}· {matches.length ? `${matches.length} match${matches.length === 1 ? "" : "es"} handed to the planner and coder` : "nothing matched yet"}
        </span>
      </summary>
      {matches.length === 0 && (
        <p className="muted small">
          The knowledge graph had nothing relevant. When this build is approved after a successful run,
          what it uses gets added.
        </p>
      )}
      {matches.map((m, i) => <Match key={i} m={m} onOpenBuild={onOpenBuild} />)}
    </details>
  );
}

// What each web address is for, in words; the raw API addresses sit behind a disclosure.
function Endpoints({ list }) {
  if (!list?.length) return null;
  const purposes = [...new Set(list.map((e) => e.purpose).filter(Boolean))];
  return (
    <>
      {purposes.length > 0 && <ul className="kg-purposes small muted">{purposes.map((p) => <li key={p}>{p}</li>)}</ul>}
      <details className="tech-details">
        <summary>{list.length === 1 ? "1 web address" : `${list.length} web addresses`}</summary>
        <div className="tech-details-body">
          {list.map((e) => (
            <div key={e.endpoint} className="small kg-endpoint">
              <Link2 aria-hidden="true" /><span><code>{e.endpoint}</code></span>
            </div>
          ))}
        </div>
      </details>
    </>
  );
}

export function Match({ m, onOpenBuild }) {
  return (
    <div className="kg-match">
      <div className="small">
        <span className="kg-kind">{m.kind}</span> <strong>{m.name}</strong>
        <span className="muted"> · match {Math.round(m.score * 100)}%</span>
      </div>
      {m.description && <div className="small muted">{m.description}</div>}
      <Endpoints list={m.endpoints} />
      {m.agents?.length > 0 && (
        <div className="small muted">
          Proven by:{" "}
          {m.agents.map((a, i) => (
            <span key={a.run_id}>
              {i > 0 && ", "}
              {onOpenBuild ? <button className="link inline" onClick={() => onOpenBuild(a.run_id)} title={a.description}>{displayName(a)}</button> : displayName(a)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// On the Sites page: the whole graph, a search box, and a rebuild button
export function KnowledgeSection({ onOpenBuild }) {
  const [graph, setGraph] = useState(null);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const load = () => api.knowledge().then(setGraph).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  const search = async () => {
    setError(null);
    try {
      setResult(await api.knowledgeSearch(query));
    } catch (e) {
      setError(e.message);
    }
  };
  const rebuild = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.knowledgeRebuild();
      await load();
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };

  return (
    <div className="panel knowledge">
      <div className="panel-head">
        <div className="card-title"><IconChip icon={Brain} tone="teal" size="sm" /><h3>Knowledge graph</h3></div>
        <button className="small-btn edit-only" disabled={busy} onClick={rebuild}
                title="Re-learn from every approved build whose current revision ran successfully">
          <RefreshCw className={busy ? "spin" : ""} />{busy ? "Learning…" : "Rebuild from approved builds"}
        </button>
      </div>
      <p className="muted small">
        What approved, validated agents taught Agent Forge. Every new build checks this first and hands
        any matches to the planner and coder.
        {graph && ` ${graph.counts.capability} capabilities · ${graph.counts.endpoint} endpoints · ${graph.counts.site} sites · ${graph.counts.agent} agents.`}
      </p>

      <div className="row kg-search">
        <Search className="kg-search-icon" aria-hidden="true" />
        <input className="question" value={query} onChange={(e) => setQuery(e.target.value)}
               onKeyDown={(e) => e.key === "Enter" && query.trim() && search()}
               placeholder="Try a request, e.g. “who scored for the Oilers last night”" />
        <button className="primary" disabled={!query.trim()} onClick={search}>Check</button>
      </div>
      {result && (
        result.matches.length
          ? result.matches.map((m, i) => <Match key={i} m={m} onOpenBuild={onOpenBuild} />)
          : <p className="muted small">No match. A build for this would start from scratch.</p>
      )}
      {error && <p className="error">{error}</p>}

      {graph?.capabilities.length > 0 && <div className="kg-grid">
        {graph.capabilities.map((c) => (
          <div key={c.name} className="kg-card">
            <div className="kg-card-head">
              <IconChip icon={Workflow} tone="teal" size="sm" />
              <strong className="clamp-2">{c.name}</strong>
            </div>
            <div className="small muted clamp-3">{c.description}</div>
            <Endpoints list={c.endpoints} />
            {c.agents.length > 0 && (
              <div className="small muted kg-proven">
                Proven by:{" "}
                {c.agents.map((a, i) => (
                  <span key={a.run_id}>
                    {i > 0 && ", "}
                    <button className="link inline" onClick={() => onOpenBuild(a.run_id)} title={a.description}>{displayName(a)}</button>
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>}
    </div>
  );
}
