// Destructive actions: removing a file from an agent and deleting an agent (or build).
// Deleting moves it to Recently deleted (30 days) with an Undo toast. Confirms focus Cancel.

import { useState, useSyncExternalStore } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { navigate } from "../router.js";

// Lists, cards and badges listen for this and reload.
export const DATA_CHANGED = "forge-data-changed";
export const dataChanged = () => window.dispatchEvent(new Event(DATA_CHANGED));

// Agents deleted in this session: lists hide them at once, before the next refresh. Undo
// takes them out again.
const hidden = new Set();
const listeners = new Set();
const emitHidden = () => listeners.forEach((fn) => fn());
const subscribeHidden = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
let hiddenVersion = 0;
export function useHiddenRuns() {
  useSyncExternalStore(subscribeHidden, () => hiddenVersion);
  return hidden;
}
export const setHidden = (ids, on) => {
  for (const id of ids) on ? hidden.add(id) : hidden.delete(id);
  hiddenVersion += 1;
  emitHidden();
};

// Soft delete with an Undo toast. items: [{ run_id, name }]. Returns the ids deleted.
export async function deleteWithUndo(items) {
  const ids = items.map((i) => i.run_id);
  setHidden(ids, true);
  const results = await Promise.allSettled(ids.map((id) => api.deleteRun(id)));
  const done = items.filter((_, i) => results[i].status === "fulfilled");
  const failed = results.find((r) => r.status === "rejected");
  setHidden(items.filter((_, i) => results[i].status === "rejected").map((i) => i.run_id), false);
  if (failed) toast.error(failed.reason?.message ?? "Couldn't delete");
  if (done.length) {
    const label = done.length === 1 ? done[0].name : `${done.length} agents`;
    const undo = async () => {
      try {
        await Promise.all(done.map((i) => api.restoreDeleted(i.run_id)));
        setHidden(done.map((i) => i.run_id), false);
        toast.success(`Restored ${label}`);
      } catch (e) {
        toast.error(e.message);
      }
      dataChanged();
    };
    toast(`Deleted ${label}`, { duration: 8000, action: { label: "Undo", onClick: undo } });
  }
  dataChanged();
  return done.map((i) => i.run_id);
}

export function DeleteAgentDialog({ open, onOpenChange, runId, name, isBuild = false, after }) {
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    const onPage = window.location.hash.includes(runId);
    const done = await deleteWithUndo([{ run_id: runId, name }]);
    setBusy(false);
    if (!done.length) return;
    onOpenChange(false);
    if (after) after();
    else if (onPage) navigate(isBuild ? "/review" : "/agents");
  };
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog dialog-confirm" onOpenAutoFocus={(e) => { e.preventDefault(); e.currentTarget.querySelector("[data-cancel]")?.focus(); }}>
          <Dialog.Title>Move “{name}” to Recently deleted?</Dialog.Title>
          <Dialog.Description className="muted">
            You can restore it for 30 days.
          </Dialog.Description>
          <div className="dialog-actions">
            <Dialog.Close asChild><button data-cancel>Cancel</button></Dialog.Close>
            <button className="danger-btn" disabled={busy} onClick={remove}><Trash2 />{busy ? "Deleting…" : "Delete"}</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// "Delete forever" and other can't-undo confirms.
export function ConfirmDialog({ open, onOpenChange, title, description, confirm = "Delete", onConfirm }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog dialog-confirm" onOpenAutoFocus={(e) => { e.preventDefault(); e.currentTarget.querySelector("[data-cancel]")?.focus(); }}>
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description className="muted">{description}</Dialog.Description>
          <div className="dialog-actions">
            <Dialog.Close asChild><button data-cancel>Cancel</button></Dialog.Close>
            <button className="danger-btn" disabled={busy} onClick={go}><Trash2 />{busy ? "Deleting…" : confirm}</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// A quiet trash button with a small confirm popover.
export function RemoveFileButton({ runId, file, onRemoved }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      const res = await api.removeFile(runId, file.file_id);
      toast.success(`Removed ${res.removed ?? file.filename}`);
      for (const w of res.warnings ?? []) toast.warning(w, { duration: 12000 });
      setOpen(false);
      onRemoved?.(file, res);
      dataChanged();
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button className="icon-btn file-trash" aria-label={`Remove ${file.filename}`} title="Remove from this agent"><Trash2 /></button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover confirm-pop" align="end" sideOffset={6} collisionPadding={12}
                         onOpenAutoFocus={(e) => { e.preventDefault(); e.currentTarget.querySelector("[data-cancel]")?.focus(); }}>
          <p className="small">Remove <strong>{file.filename}</strong> from this agent? It's deleted for good if no other agent uses it.</p>
          <div className="dialog-actions">
            <Popover.Close asChild><button className="small-btn" data-cancel>Cancel</button></Popover.Close>
            <button className="small-btn danger-btn" disabled={busy} onClick={remove}>{busy ? "Removing…" : "Remove"}</button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
