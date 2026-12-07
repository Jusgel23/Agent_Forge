// The sites running agents can reach: the defaults (egress/allowlist) and the egress
// registry (sites validated by approved agents). Every agent can reach both; an agent can
// also reach the sites written in its own code, for its own runs.

import { useEffect, useState } from "react";
import { api } from "./api.js";
import { timeAgo } from "./shared.jsx";
import { Ban, Globe, ListChecks, ShieldCheck, Trash2 } from "lucide-react";
import { IconChip, SkeletonCard } from "./ui.jsx";
import { displayName } from "./build/Header.jsx";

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

  const intro = (
    <p className="muted small tab-intro">
      A running agent can visit the sites that are always allowed, the sites your approved agents use, and the sites written in its own code.
      Everything else is blocked. A site is added here when you approve an agent that ran successfully and uses it.
    </p>
  );
  if (error && !data) return <>{intro}<p className="error">{error}</p></>;
  if (!data) return <>{intro}<SkeletonCard lines={5} /><SkeletonCard lines={2} /></>;
  const active = data.registry.filter((s) => !s.removed);
  const removed = data.registry.filter((s) => s.removed);

  return (
    <section className="sites">
      {intro}
      {error && <p className="error">{error}</p>}

      <div className="panel">
        <div className="card-title"><IconChip icon={ShieldCheck} tone="teal" size="sm" /><h3>Websites agents can visit</h3><span className="count-chip tone-teal">{active.length}</span></div>
        {active.length === 0 ? (
          <p className="muted small">None yet. Approve a build that ran successfully and uses a new site.</p>
        ) : (
          <table>
            <thead><tr><th>Site</th><th>Added by</th><th>Added</th><th></th></tr></thead>
            <tbody>
              {active.map((s) => (
                <tr key={s.host}>
                  <td><span className="host-cell"><Globe aria-hidden="true" /><code>{s.host}</code></span>{s.about && <div className="muted small">{s.about}</div>}</td>
                  <td>
                    {s.source_run_id
                      ? <button className="link" onClick={() => onOpenBuild(s.source_run_id)} title={s.description}>{s.description || s.display_name ? displayName(s) : s.source_run_id}</button>
                      : s.description}
                  </td>
                  <td className="muted small">{timeAgo(s.added_at)}</td>
                  <td><button className="small-btn danger edit-only" onClick={() => remove(s.host)}><Trash2 />Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel">
        <div className="card-title"><IconChip icon={ListChecks} tone="violet" size="sm" /><h3>Always allowed</h3><span className="count-chip tone-violet">{data.defaults.length}</span></div>
        <p className="muted small">Allowed for every agent, along with the Claude API.</p>
        <p>{data.defaults.map((h) => <code key={h} className="trace-tool">{h}</code>)}</p>
      </div>

      {removed.length > 0 && (
        <div className="panel">
          <div className="card-title"><IconChip icon={Ban} tone="red" size="sm" /><h3>Removed</h3><span className="count-chip tone-red">{removed.length}</span></div>
          <p className="muted small">Removed by you; not re-added automatically.</p>
          <p>{removed.map((s) => <code key={s.host} className="trace-tool">{s.host}</code>)}</p>
        </div>
      )}
    </section>
  );
}
