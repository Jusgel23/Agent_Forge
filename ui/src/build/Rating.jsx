// 👍 / 👎 under any answer, and "Improve from feedback" once there are 👎 to learn from.
// Ratings for an agent load once and are shared by every answer on the page.

import { useEffect, useState, useSyncExternalStore } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import { ThumbsDown, ThumbsUp, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { openBuild } from "../router.js";

// --- a tiny per-agent store: { byKey: Map("source:id" -> rating), stats } ---
const stores = new Map();
function storeFor(runId) {
  if (!stores.has(runId)) {
    const s = { state: { byKey: new Map(), stats: null, loaded: false }, listeners: new Set(), loading: null };
    s.set = (next) => { s.state = next; s.listeners.forEach((l) => l()); };
    s.load = () => {
      s.loading = api.ratings(runId).then(({ ratings, stats }) => {
        s.set({ byKey: new Map(ratings.map((r) => [`${r.source}:${r.source_id}`, r])), stats, loaded: true });
      }).catch(() => {});
      return s.loading;
    };
    stores.set(runId, s);
  }
  return stores.get(runId);
}

export function useRatings(runId) {
  const store = storeFor(runId);
  const state = useSyncExternalStore((l) => { store.listeners.add(l); return () => store.listeners.delete(l); }, () => store.state);
  useEffect(() => { if (!store.loading) store.load(); }, [runId]);
  return { ...state, reload: store.load };
}

async function saveRating(runId, body) {
  const store = storeFor(runId);
  const key = `${body.source}:${body.source_id}`;
  const prev = store.state;
  const byKey = new Map(prev.byKey);
  if (body.rating === 0) byKey.delete(key);
  else byKey.set(key, { ...(byKey.get(key) ?? {}), ...body });
  store.set({ ...prev, byKey });   // optimistic
  try {
    await api.rate(runId, body);
    store.load();   // fresh stats (down_unused)
    return true;
  } catch (e) {
    store.set(prev);
    toast.error(e.message);
    return false;
  }
}

export function RateButtons({ runId, source, sourceId, question, answer, revision }) {
  const { byKey } = useRatings(runId);
  const current = byKey.get(`${source}:${sourceId}`);
  const rating = current?.rating ?? 0;
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  if (sourceId == null || sourceId === "") return null;
  const base = { source, source_id: String(sourceId), question: question || null, answer: answer || null, revision: revision ?? null };

  const up = () => saveRating(runId, { ...base, rating: rating === 1 ? 0 : 1 });
  const down = async () => {
    if (rating === -1) return saveRating(runId, { ...base, rating: 0 });
    setNote(current?.note ?? "");
    setOpen(true);
    await saveRating(runId, { ...base, rating: -1 });
  };
  const saveNote = async () => {
    if (await saveRating(runId, { ...base, rating: -1, note: note.trim() || null })) {
      toast.success(note.trim() ? "Thanks. Noted what was wrong." : "Marked 👎");
      setOpen(false);
    }
  };

  return (
    <span className="rate-buttons">
      <button className={`quiet-action rate ${rating === 1 ? "on" : ""}`} onClick={up} aria-pressed={rating === 1}
              aria-label="Good answer" title={rating === 1 ? "Remove 👍" : "Good answer"}>
        <ThumbsUp fill={rating === 1 ? "currentColor" : "none"} />
      </button>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Anchor asChild>
          <button className={`quiet-action rate ${rating === -1 ? "on" : ""}`} onClick={down} aria-pressed={rating === -1}
                  aria-label="Bad answer" title={rating === -1 ? "Remove 👎" : "Not a good answer"}>
            <ThumbsDown fill={rating === -1 ? "currentColor" : "none"} />
          </button>
        </Popover.Anchor>
        <Popover.Portal>
          <Popover.Content className="popover rate-pop" align="start" sideOffset={6} collisionPadding={12}>
            <label className="field">
              <span>What was wrong? (optional)</span>
              <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} autoFocus
                        placeholder="e.g. It gave Central time, not Mountain time"
                        onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && saveNote()} />
            </label>
            <div className="dialog-actions">
              <Popover.Close asChild><button className="small-btn">Skip</button></Popover.Close>
              <button className="small-btn primary" onClick={saveNote}>Save</button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </span>
  );
}

// "2 answers marked 👎 · Improve from feedback", shown while there are unused 👎.
export function ImprovePrompt({ runId, run, className = "" }) {
  const { stats } = useRatings(runId);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const n = stats?.down_unused ?? 0;
  if (!n) return null;
  const building = run?.status === "running";
  const improve = async () => {
    setBusy(true);
    try {
      await api.improve(runId);
      toast.success("Sent your 👎 notes. It's building a new version, then runs the tests.");
      setOpen(false);
      storeFor(runId).load();
      openBuild(runId, "how");
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  return (
    <>
      <p className={`calm-banner improve-banner edit-only ${className}`}>
        <ThumbsDown aria-hidden="true" />
        <span>{n === 1 ? "1 answer" : `${n} answers`} marked 👎</span>
        <span className="faint">·</span>
        <button className="link inline" onClick={() => setOpen(true)} disabled={building}
                title={building ? "It's building a new version right now" : undefined}>Improve from feedback</button>
      </p>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog dialog-confirm" onOpenAutoFocus={(e) => { e.preventDefault(); e.currentTarget.querySelector("[data-cancel]")?.focus(); }}>
            <Dialog.Title>Improve from feedback?</Dialog.Title>
            <Dialog.Description className="muted">
              Agent Forge reads the {n === 1 ? "answer" : `${n} answers`} you marked 👎, with your notes, and builds a new version that fixes them.
              Its tests run on the new version, and it waits for your review. Building costs a little, like any change.
            </Dialog.Description>
            <div className="dialog-actions">
              <Dialog.Close asChild><button data-cancel>Cancel</button></Dialog.Close>
              <button className="primary" disabled={busy} onClick={improve}><Wand2 />{busy ? "Sending…" : "Build a new version"}</button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
