// Recently deleted (bottom of My agents): agents and builds deleted in the last 30 days.
// Restore brings one back; Delete forever purges it now. Spend records always stay.

import { useCallback, useEffect, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { useCanEdit } from "../auth.jsx";
import { ConfirmDialog, DATA_CHANGED, dataChanged, setHidden } from "../build/Danger.jsx";
import { displayName } from "../build/Header.jsx";
import { shortDate, timeAgo } from "../shared.jsx";
import { BuildChip } from "../ui.jsx";

const day = (iso) => shortDate(iso);

export default function RecentlyDeleted() {
  const canEdit = useCanEdit();
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(null);
  const [purging, setPurging] = useState(null);
  const load = useCallback(() => api.deleted().then(setItems).catch(() => setItems((i) => i ?? [])), []);
  useEffect(() => {
    load();
    window.addEventListener(DATA_CHANGED, load);
    return () => window.removeEventListener(DATA_CHANGED, load);
  }, [load]);

  if (!items?.length) return null;

  const restore = async (item) => {
    setBusy(item.run_id);
    try {
      await api.restoreDeleted(item.run_id);
      setHidden([item.run_id], false);
      toast.success(`Restored ${displayName(item)}`);
      dataChanged();
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(null);
  };
  const purge = async (item) => {
    await api.purgeRun(item.run_id);
    toast.success(`Deleted ${displayName(item)} forever`);
    setItems((list) => list.filter((i) => i.run_id !== item.run_id));
    dataChanged();
  };

  return (
    <section className="home-section deleted-section" aria-label="Recently deleted">
      <div className="section-head">
        <h2>Recently deleted <span className="count-chip">{items.length}</span></h2>
        <span className="faint small">Kept for 30 days, then deleted for good.</span>
      </div>
      <ul className="deleted-list">
        {items.map((item) => (
          <li key={item.run_id} className="deleted-row">
            <BuildChip description={item.description} size="sm" />
            <div className="deleted-main">
              <span className="deleted-name clamp-1">{displayName(item)}</span>
              <span className="faint tiny clamp-1" title={item.description}>
                Deleted {timeAgo(item.deleted_at)} · purged on {day(item.purge_at)}
                {item.description && item.description !== displayName(item) && <> · {item.description}</>}
              </span>
            </div>
            {canEdit && (
              <div className="deleted-actions">
                <button className="small-btn" disabled={busy === item.run_id} onClick={() => restore(item)}>
                  <RotateCcw />{busy === item.run_id ? "Restoring…" : "Restore"}
                </button>
                <button className="small-btn quiet-danger" onClick={() => setPurging(item)}><Trash2 />Delete forever</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <ConfirmDialog open={!!purging} onOpenChange={(open) => !open && setPurging(null)}
                     title={purging ? `Delete “${displayName(purging)}” forever?` : ""}
                     description="This can't be undone. Its chats, reports, routine and files are deleted now. Spend records stay."
                     confirm="Delete forever" onConfirm={() => purge(purging)} />
    </section>
  );
}
