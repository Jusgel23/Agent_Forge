// Under the hood > Destinations: where agents can send their results (a Slack channel, a
// webhook, or email). Each agent picks its destinations in "Deliver results".
// Viewers see the list but not Add / Send test / Delete.

import { useCallback, useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, Check, Eye, EyeOff, Hash, Loader2, Mail, Plus, Send, Trash2, Webhook } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { DialogShell, useCanEdit } from "../auth.jsx";
import { timeAgo } from "../shared.jsx";
import { Skeleton } from "../ui.jsx";

const cap = (text = "") => text.replace(/^\w/, (c) => c.toUpperCase());

export const KINDS = [
  { key: "slack", label: "Slack", icon: Hash },
  { key: "webhook", label: "Webhook", icon: Webhook },
  { key: "email", label: "Email", icon: Mail },
];
export const kindIcon = (kind) => KINDS.find((k) => k.key === kind)?.icon ?? Send;

const EMPTY_EMAIL = { host: "", port: "587", username: "", password: "", from: "", to: "" };

function AddDestinationDialog({ open, onOpenChange, onAdded }) {
  const [kind, setKind] = useState("slack");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [email, setEmail] = useState(EMPTY_EMAIL);
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (open) { setKind("slack"); setName(""); setUrl(""); setEmail(EMPTY_EMAIL); setShowPassword(false); setError(null); }
  }, [open]);
  const set = (key) => (e) => setEmail((v) => ({ ...v, [key]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    let config;
    if (kind === "email") {
      if (!email.host.trim() || !email.from.trim() || !email.to.trim()) return setError("Fill in the SMTP host, from and to.");
      config = { ...email, host: email.host.trim(), port: Number(email.port) || 587, from: email.from.trim(), to: email.to.trim(), username: email.username.trim() };
    } else {
      if (!/^https:\/\//i.test(url.trim())) return setError("Use the full https:// address.");
      config = { url: url.trim() };
    }
    const label = name.trim() || KINDS.find((k) => k.key === kind).label;
    setBusy(true);
    setError(null);
    try {
      await api.addDestination(kind, label, config);
      toast.success(`Added ${label}`);
      onOpenChange(false);
      onAdded();
    } catch (err) {
      setError(cap(err.message));
    }
    setBusy(false);
  };

  return (
    <DialogShell open={open} onOpenChange={onOpenChange} title="Add destination" className="vault-dialog"
                 description="Somewhere agents can send their results.">
      <form className="account-form" onSubmit={submit} noValidate autoComplete="off">
        <div className="seg seg-text kind-seg" role="radiogroup" aria-label="Kind">
          {KINDS.map(({ key, label, icon: Icon }) => (
            <button key={key} type="button" role="radio" aria-checked={kind === key} className={kind === key ? "on" : ""}
                    onClick={() => { setKind(key); setError(null); }}><Icon />{label}</button>
          ))}
        </div>
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === "slack" ? "#sports" : kind === "email" ? "My inbox" : "My server"} />
        </label>
        {kind === "slack" && (
          <label className="field">
            Incoming webhook URL
            <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://hooks.slack.com/services/…" spellCheck={false} />
            <span className="field-hint">In Slack: Apps → Incoming Webhooks → Add to Slack, pick a channel, then copy the Webhook URL.</span>
          </label>
        )}
        {kind === "webhook" && (
          <label className="field">
            URL
            <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/hook" spellCheck={false} />
            <span className="field-hint">We POST JSON <code>{"{title, text, agent_id, event}"}</code></span>
          </label>
        )}
        {kind === "email" && (
          <>
            <div className="field-grid">
              <label className="field grow">SMTP host<input value={email.host} onChange={set("host")} placeholder="smtp.gmail.com" spellCheck={false} /></label>
              <label className="field port">
                Port<input type="number" value={email.port} onChange={set("port")} />
              </label>
            </div>
            <span className="field-hint field-hint-row">587 uses STARTTLS; 465 uses SSL.</span>
            <div className="field-grid">
              <label className="field grow">Username<input value={email.username} onChange={set("username")} autoComplete="off" spellCheck={false} /></label>
              <label className="field grow">
                Password
                <span className="secret-input">
                  <input type={showPassword ? "text" : "password"} value={email.password} onChange={set("password")} autoComplete="new-password" />
                  <button type="button" className="icon-btn" onClick={() => setShowPassword(!showPassword)}
                          aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword}>{showPassword ? <EyeOff /> : <Eye />}</button>
                </span>
              </label>
            </div>
            <span className="field-hint field-hint-row">Gmail: turn on 2-Step Verification, then create an app password (Google Account → Security → App passwords) and use it here.</span>
            <div className="field-grid">
              <label className="field grow">From<input type="email" value={email.from} onChange={set("from")} placeholder="me@example.com" /></label>
              <label className="field grow">To<input type="email" value={email.to} onChange={set("to")} placeholder="team@example.com" /></label>
            </div>
          </>
        )}
        {error && <p className="error small" role="alert">{error}</p>}
        <div className="dialog-actions">
          <Dialog.Close asChild><button type="button">Cancel</button></Dialog.Close>
          <button className="primary" type="submit" disabled={busy}>{busy ? "Adding…" : "Add destination"}</button>
        </div>
      </form>
    </DialogShell>
  );
}

function DeleteDestinationDialog({ destination, onOpenChange, onDeleted }) {
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      await api.deleteDestination(destination.id);
      toast.success(`Deleted ${destination.name}`);
      onOpenChange(false);
      onDeleted();
    } catch (err) {
      toast.error(cap(err.message));
    }
    setBusy(false);
  };
  return (
    <Dialog.Root open={!!destination} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog dialog-confirm" onOpenAutoFocus={(e) => { e.preventDefault(); e.currentTarget.querySelector("[data-cancel]")?.focus(); }}>
          <Dialog.Title>Delete {destination?.name}?</Dialog.Title>
          <Dialog.Description className="muted">Agents that deliver here will stop sending to it.</Dialog.Description>
          <div className="dialog-actions">
            <Dialog.Close asChild><button data-cancel>Cancel</button></Dialog.Close>
            <button className="danger-btn" disabled={busy} onClick={remove}><Trash2 />{busy ? "Deleting…" : "Delete"}</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function TestResult({ result }) {
  if (!result) return null;
  if (result.busy) return <span className="test-result muted"><Loader2 className="spin" />Sending…</span>;
  return result.status === "sent"
    ? <span className="test-result ok"><Check />Sent</span>
    : <span className="test-result bad" title={result.error}><AlertTriangle />Failed{result.error ? `: ${result.error}` : ""}</span>;
}

export default function Destinations() {
  const canEdit = useCanEdit();
  const [items, setItems] = useState(null);
  const [error, setError] = useState(null);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const [tests, setTests] = useState({});
  const load = useCallback(() => api.destinations().then((d) => { setItems(d); setError(null); }).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const test = async (d) => {
    setTests((t) => ({ ...t, [d.id]: { busy: true } }));
    try {
      const result = await api.testDestination(d.id);
      setTests((t) => ({ ...t, [d.id]: result }));
    } catch (err) {
      setTests((t) => ({ ...t, [d.id]: { status: "failed", error: err.message } }));
    }
  };

  return (
    <section className="people vault">
      <div className="people-head">
        <div>
          <h2>Destinations</h2>
          <p className="muted small">Where agents send their results: a Slack channel, a webhook, or email. Pick them per agent in Deliver results.</p>
        </div>
        {canEdit && items?.length > 0 && <button className="primary" onClick={() => setAdding(true)}><Plus />Add destination</button>}
      </div>
      {error && <p className="error small">{error}</p>}
      {!items ? (
        !error && <div className="people-list"><Skeleton height={56} /><Skeleton height={56} className="mt" /></div>
      ) : !items.length ? (
        <div className="vault-empty">
          <Send aria-hidden="true" />
          <h3>No destinations yet</h3>
          <p className="muted small">Send an agent's reports somewhere you'll see them: post to a Slack channel, call your own webhook, or email them.</p>
          {canEdit && <button className="primary" onClick={() => setAdding(true)}><Plus />Add destination</button>}
        </div>
      ) : (
        <ul className="people-list">
          {items.map((d) => {
            const Icon = kindIcon(d.kind);
            return (
              <li key={d.id} className="person-row vault-row">
                <span className="vault-icon" aria-hidden="true"><Icon /></span>
                <div className="person-main">
                  <span className="person-name">{d.name}</span>
                  <span className="muted small clamp-1">{KINDS.find((k) => k.key === d.kind)?.label ?? d.kind}{d.summary ? ` · ${d.summary}` : ""} · Added {timeAgo(d.created_at)}</span>
                  <TestResult result={tests[d.id]} />
                </div>
                {canEdit && (
                  <>
                    <button className="quiet-action" disabled={tests[d.id]?.busy} onClick={() => test(d)}><Send />Send test</button>
                    <button className="icon-btn person-remove" onClick={() => setDeleting(d)} aria-label={`Delete ${d.name}`} title="Delete"><Trash2 /></button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <AddDestinationDialog open={adding} onOpenChange={setAdding} onAdded={load} />
      <DeleteDestinationDialog destination={deleting} onOpenChange={(o) => !o && setDeleting(null)} onDeleted={load} />
    </section>
  );
}
