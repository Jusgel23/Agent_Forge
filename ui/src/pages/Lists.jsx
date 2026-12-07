// Review (everything waiting on you, grouped by what it needs) and My agents (finished
// agents, with Recently deleted at the bottom).

import { useState } from "react";
import { CheckCircle2, PartyPopper, Trash2, X } from "lucide-react";
import { useCanEdit } from "../auth.jsx";
import { deleteWithUndo, useHiddenRuns } from "../build/Danger.jsx";
import { displayName } from "../build/Header.jsx";
import { PageHeader, SkeletonCard, needsFixing } from "../ui.jsx";
import { AgentGallery } from "./Dashboard.jsx";
import { AttentionRow, BuildingRow, attentionGroups } from "./buildParts.jsx";
import RecentlyDeleted from "./Deleted.jsx";

const GROUPS = [
  { key: "asking", title: "Has questions for you", match: (b) => b.status === "awaiting_answers" },
  { key: "review", title: "Ready for review", match: (b) => b.status === "awaiting_feedback" },
  { key: "stopped", title: "Stopped", match: (b) => needsFixing(b.status) },
];

function ReviewList({ dash }) {
  const canEdit = useCanEdit();
  const hidden = useHiddenRuns();
  const [selected, setSelected] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  if (!dash) return <><SkeletonCard lines={2} /><SkeletonCard lines={2} /></>;

  const builds = dash.builds.filter((b) => !hidden.has(b.run_id));
  const { building, todo } = attentionGroups(builds);
  // Same name as another agent or build: likely made twice.
  const nameCount = {};
  for (const b of builds) nameCount[displayName(b)] = (nameCount[displayName(b)] ?? 0) + 1;
  const chosen = todo.filter((b) => selected.has(b.run_id));
  const toggle = (id, on) => setSelected((s) => {
    const next = new Set(s);
    on ? next.add(id) : next.delete(id);
    return next;
  });
  const toggleGroup = (rows, on) => setSelected((s) => {
    const next = new Set(s);
    for (const b of rows) on ? next.add(b.run_id) : next.delete(b.run_id);
    return next;
  });
  const removeChosen = async () => {
    setBusy(true);
    await deleteWithUndo(chosen.map((b) => ({ run_id: b.run_id, name: displayName(b) })));
    setSelected(new Set());
    setBusy(false);
  };

  return (
    <div className="attention-list review-list">
      {building.map((b) => <BuildingRow key={b.run_id} build={b} />)}
      {todo.length === 0 && building.length === 0 && (
        <div className="all-clear"><PartyPopper aria-hidden="true" /><div><strong>You're all caught up</strong><div className="muted small">Nothing needs you right now.</div></div></div>
      )}
      {todo.length === 0 && building.length > 0 && (
        <div className="all-clear small-clear"><CheckCircle2 aria-hidden="true" /><span className="muted small">Nothing else needs you right now.</span></div>
      )}
      {canEdit && chosen.length > 0 && (
        <div className="bulk-bar" role="toolbar" aria-label="Selected builds">
          <span className="small"><strong>{chosen.length}</strong> selected</span>
          <button className="small-btn danger-btn" disabled={busy} onClick={removeChosen}><Trash2 />{busy ? "Deleting…" : "Delete"}</button>
          <button className="small-btn" onClick={() => setSelected(new Set())}><X />Clear</button>
        </div>
      )}
      {GROUPS.map((g) => {
        const rows = todo.filter(g.match);
        if (!rows.length) return null;
        const all = rows.every((b) => selected.has(b.run_id));
        return (
          <section key={g.key} className="review-group" aria-label={g.title}>
            <div className="review-group-head">
              {canEdit && (
                <input type="checkbox" className="row-check" checked={all} aria-label={`Select all in ${g.title}`}
                       ref={(el) => { if (el) el.indeterminate = !all && rows.some((b) => selected.has(b.run_id)); }}
                       onChange={(e) => toggleGroup(rows, e.target.checked)} />
              )}
              <h2>{g.title}</h2>
              <span className="count-chip">{rows.length}</span>
            </div>
            {rows.map((b) => (
              <AttentionRow key={b.run_id} build={b} selected={selected.has(b.run_id)} onSelect={(on) => toggle(b.run_id, on)}
                            duplicate={nameCount[displayName(b)] > 1} />
            ))}
          </section>
        );
      })}
    </div>
  );
}

export function ReviewPage({ dash }) {
  return (
    <div className="page narrow">
      <PageHeader title="Review"
                  subtitle="Builds with questions for you, builds ready to review, and builds that stopped and need another try." />
      <ReviewList dash={dash} />
    </div>
  );
}

export function AgentsPage({ dash }) {
  return (
    <div className="page">
      <PageHeader title="My agents" subtitle="Your approved agents. Open one to use it, test it, or change it." />
      <AgentGallery dash={dash} searchable />
      <RecentlyDeleted />
    </div>
  );
}
