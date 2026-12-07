// Under the hood > Keys: API keys agents can use (the vault). Values go in and never come
// back out; the list shows the name, the last 4 characters, and which agents use it.
// Viewers see the list but not Add / Replace / Delete.

import { useCallback, useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Eye, EyeOff, KeyRound, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { DialogShell, useCanEdit } from "../auth.jsx";
import { displayName } from "../build/Header.jsx";
import { timeAgo } from "../shared.jsx";
import { Skeleton } from "../ui.jsx";

const cap = (text = "") => text.replace(/^\w/, (c) => c.toUpperCase());
// What the server will store: UPPER_SNAKE (letters, digits, underscores).
const normalize = (name) => name.toUpperCase().replace(/[\s-]+/g, "_");

// run_id -> display name, for "Used by N agents".
export function useAgentNames() {
  const [names, setNames] = useState({});
  useEffect(() => {
    api.listRuns().then((runs) => setNames(Object.fromEntries(runs.map((r) => [r.run_id, displayName(r)])))).catch(() => {});
  }, []);
  return names;
}

function KeyDialog({ open, onOpenChange, replacing, onSaved }) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (open) { setName(replacing?.name ?? ""); setValue(""); setShow(false); setError(null); }
  }, [open, replacing]);
  const shown = name || "NAME";
  const submit = async (e) => {
    e.preventDefault();
    if (!name.trim()) return setError("Give the key a name, like SPORTS_API_KEY.");
    if (!value) return setError("Paste the key's value.");
    setBusy(true);
    setError(null);
    try {
      const saved = await api.saveSecret(name.trim(), value);
      toast.success(replacing ? `Replaced ${saved.name}` : `Added ${saved.name}`);
      onOpenChange(false);
      onSaved();
    } catch (err) {
      setError(cap(err.message));
    }
    setBusy(false);
  };
  return (
    <DialogShell open={open} onOpenChange={onOpenChange} className="vault-dialog"
                 title={replacing ? `Replace ${replacing.name}` : "Add key"}
                 description={replacing ? "Paste the new value. Agents that use this key get it on their next run." : "Your agents can use this key to reach a service that needs one, like a sports or weather API."}>
      <form className="account-form" onSubmit={submit} noValidate autoComplete="off">
        <label className="field">
          Name
          <input className="mono-input" value={name} disabled={!!replacing} autoFocus={!replacing} spellCheck={false}
                 placeholder="SPORTS_API_KEY" onChange={(e) => setName(normalize(e.target.value))} />
          <span className="field-hint">A short name in capitals, like SPORTS_API_KEY.</span>
        </label>
        <label className="field">
          Value
          <span className="secret-input">
            <input type={show ? "text" : "password"} value={value} autoFocus={!!replacing} autoComplete="new-password"
                   spellCheck={false} onChange={(e) => setValue(e.target.value)} />
            <button type="button" className="icon-btn" onClick={() => setShow(!show)} aria-label={show ? "Hide value" : "Show value"}
                    aria-pressed={show}>{show ? <EyeOff /> : <Eye />}</button>
          </span>
        </label>
        <p className="small muted">Stored encrypted. You won't be able to see it again.</p>
        <details className="tech-details">
          <summary>Technical details</summary>
          <p className="small muted">An agent only gets the keys its code mentions by name. Its code reads this one as <code>os.environ["{shown}"]</code>.</p>
        </details>
        {error && <p className="error small" role="alert">{error}</p>}
        <div className="dialog-actions">
          <Dialog.Close asChild><button type="button">Cancel</button></Dialog.Close>
          <button className="primary" type="submit" disabled={busy}>{busy ? "Saving…" : replacing ? "Replace" : "Add key"}</button>
        </div>
      </form>
    </DialogShell>
  );
}

function DeleteKeyDialog({ secret, names, onOpenChange, onDeleted }) {
  const [busy, setBusy] = useState(false);
  const users = secret?.used_by ?? [];
  const remove = async () => {
    setBusy(true);
    try {
      await api.deleteSecret(secret.name);
      toast.success(`Deleted ${secret.name}`);
      onOpenChange(false);
      onDeleted();
    } catch (err) {
      toast.error(cap(err.message));
    }
    setBusy(false);
  };
  return (
    <Dialog.Root open={!!secret} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog dialog-confirm" onOpenAutoFocus={(e) => { e.preventDefault(); e.currentTarget.querySelector("[data-cancel]")?.focus(); }}>
          <Dialog.Title>Delete {secret?.name}?</Dialog.Title>
          <Dialog.Description className="muted">
            {users.length
              ? `${users.length === 1 ? "1 agent uses" : `${users.length} agents use`} it (${users.map((id) => names[id] ?? "an agent").join(", ")}). They'll fail where they need it until you add it again.`
              : "No agent uses it. This can't be undone."}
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

export default function Keys() {
  const canEdit = useCanEdit();
  const names = useAgentNames();
  const [secrets, setSecrets] = useState(null);
  const [error, setError] = useState(null);
  const [dialog, setDialog] = useState(null);   // null | { replacing: secret | null }
  const [deleting, setDeleting] = useState(null);
  const load = useCallback(() => api.secrets().then((s) => { setSecrets(s); setError(null); }).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  return (
    <section className="people vault">
      <div className="people-head">
        <div>
          <h2>Keys</h2>
          <p className="muted small">API keys and tokens your agents can use. Stored encrypted; values are never shown again.</p>
        </div>
        {canEdit && secrets?.length > 0 && <button className="primary" onClick={() => setDialog({ replacing: null })}><Plus />Add key</button>}
      </div>
      {error && <p className="error small">{error}</p>}
      {!secrets ? (
        !error && <div className="people-list"><Skeleton height={56} /><Skeleton height={56} className="mt" /></div>
      ) : !secrets.length ? (
        <div className="vault-empty">
          <KeyRound aria-hidden="true" />
          <h3>No keys yet</h3>
          <p className="muted small">Lets agents use services that need an API key, like a sports or weather API. Add the key once here; an agent that mentions it by name in its code gets it when it runs.</p>
          {canEdit && <button className="primary" onClick={() => setDialog({ replacing: null })}><Plus />Add key</button>}
        </div>
      ) : (
        <ul className="people-list">
          {secrets.map((s) => {
            const users = s.used_by ?? [];
            return (
              <li key={s.name} className="person-row vault-row">
                <span className="vault-icon" aria-hidden="true"><KeyRound /></span>
                <div className="person-main">
                  <span className="person-name"><code className="key-name">{s.name}</code>{s.last4 && <span className="key-last4">•••• {s.last4}</span>}</span>
                  <span className="muted small clamp-1">
                    Updated {timeAgo(s.updated_at ?? s.created_at)}
                    {" · "}
                    {users.length
                      ? <span className="used-by" title={users.map((id) => names[id] ?? id).join("\n")} tabIndex={0}>Used by {users.length} agent{users.length === 1 ? "" : "s"}</span>
                      : "Not used yet"}
                  </span>
                </div>
                {canEdit && (
                  <>
                    <button className="quiet-action" onClick={() => setDialog({ replacing: s })}>Replace value</button>
                    <button className="icon-btn person-remove" onClick={() => setDeleting(s)} aria-label={`Delete ${s.name}`} title="Delete"><Trash2 /></button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <KeyDialog open={!!dialog} onOpenChange={(o) => !o && setDialog(null)} replacing={dialog?.replacing} onSaved={load} />
      <DeleteKeyDialog secret={deleting} names={names} onOpenChange={(o) => !o && setDeleting(null)} onDeleted={load} />
    </section>
  );
}
