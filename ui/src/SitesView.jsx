// The sites running agents can reach: the defaults (egress/allowlist) and the egress
// registry (sites validated by approved agents). Every agent can reach both; an agent can
// also reach the sites written in its own code, for its own runs.

import { useEffect, useState } from "react";
import { api } from "./api.js";
import { timeAgo } from "./shared.jsx";
import { KnowledgeSection } from "./Knowledge.jsx";

export default function SitesView({ onOpenBuild }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const load = () => api.egressSites().then(setData).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  const remove = async (host) => {
    setError(null);
    try {
      await api.removeSite(host);
      load();
    } catch (e) {
      setError(e.message);
    }
  };

  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const active = data.registry.filter((s) => !s.removed);
  const removed = data.registry.filter((s) => s.removed);

  return (
    <section className="sites">
      <h2>Sites agents can reach</h2>
      <p className="muted small">
        A running agent can reach the default sites, the egress registry, and the sites written as URLs
        in its own code. Everything else is blocked. A site joins the registry when you approve a build
        whose current code ran successfully and uses it.
      </p>

      <div className="panel">
        <h3>Egress registry <span className="muted small">({active.length})</span></h3>
        {active.length === 0 ? (
          <p className="muted small">None yet. Approve a build that ran successfully and uses a new site.</p>
        ) : (
          <table>
            <thead><tr><th>Site</th><th>Validated by</th><th>Added</th><th></th></tr></thead>
            <tbody>
              {active.map((s) => (
                <tr key={s.host}>
                  <td><code>{s.host}</code>{s.about && <div className="muted small">{s.about}</div>}</td>
                  <td>
                    {s.source_run_id
                      ? <button className="link" onClick={() => onOpenBuild(s.source_run_id)}>{s.description || s.source_run_id}</button>
                      : s.description}
                  </td>
                  <td className="muted small">{timeAgo(s.added_at)}</td>
                  <td><button className="small-btn" onClick={() => remove(s.host)}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <KnowledgeSection onOpenBuild={onOpenBuild} />

      <div className="panel">
        <h3>Default sites <span className="muted small">({data.defaults.length})</span></h3>
        <p className="muted small">From <code>egress/allowlist</code>. The Claude API is always allowed too.</p>
        <p>{data.defaults.map((h) => <code key={h} className="trace-tool">{h}</code>)}</p>
      </div>

      {removed.length > 0 && (
        <div className="panel">
          <h3>Removed <span className="muted small">({removed.length})</span></h3>
          <p className="muted small">Removed by you; not re-added automatically.</p>
          <p>{removed.map((s) => <code key={s.host} className="trace-tool">{s.host}</code>)}</p>
        </div>
      )}
    </section>
  );
}
