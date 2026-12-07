// Under the hood > People (admins): everyone who can sign in, their role, last sign-in,
// "Set a new password", remove, and "Add person".

import { useCallback, useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, KeyRound, Trash2, UserPlus, Users } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { Avatar, DialogShell, PasswordFields, ROLES, passwordProblem, roleLabel, useAuth } from "../auth.jsx";
import { timeAgo } from "../shared.jsx";
import { Empty, Skeleton } from "../ui.jsx";

const cap = (text = "") => text.replace(/^\w/, (c) => c.toUpperCase());

function RoleSelect({ value, onChange, disabled }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button className="role-select" disabled={disabled} aria-label={`Role: ${roleLabel(value)}`}>
          {roleLabel(value)}<ChevronDown aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu role-menu" align="end" sideOffset={6} collisionPadding={12}>
          {ROLES.map((r) => (
            <DropdownMenu.Item key={r.key} className="menu-item role-item" onSelect={() => r.key !== value && onChange(r.key)}>
              <span className="role-check">{r.key === value && <Check />}</span>
              <span className="role-text"><span>{r.label}</span><span className="muted tiny">{r.hint}</span></span>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function RoleChoices({ value, onChange }) {
  return (
    <div className="option-list" role="radiogroup" aria-label="Role">
      {ROLES.map((r) => (
        <label key={r.key} className={`option-row ${value === r.key ? "on" : ""}`}>
          <input type="radio" name="role" checked={value === r.key} onChange={() => onChange(r.key)} />
          <span className="option-text"><span className="option-title">{r.label}</span><span className="option-hint">{r.hint}</span></span>
        </label>
      ))}
    </div>
  );
}

function AddPersonDialog({ open, onOpenChange, onAdded }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (open) { setName(""); setEmail(""); setRole("member"); setPassword(""); setConfirm(""); setError(null); }
  }, [open]);
  const submit = async (e) => {
    e.preventDefault();
    const problem = !email.includes("@") ? "Enter their email address." : passwordProblem(password, confirm);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      await api.addUser({ name: name.trim(), email: email.trim(), role, password });
      toast.success(`Added ${name.trim() || email.trim()}`);
      onOpenChange(false);
      onAdded();
    } catch (err) {
      setError(cap(err.message));
    }
    setBusy(false);
  };
  return (
    <DialogShell open={open} onOpenChange={onOpenChange} title="Add person" className="people-dialog"
                 description="They sign in with this email and a first password you choose.">
      <form className="account-form" onSubmit={submit} noValidate>
        <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
        <label className="field">Email<input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <div className="field">Role<RoleChoices value={role} onChange={setRole} /></div>
        <PasswordFields password={password} setPassword={setPassword} confirm={confirm} setConfirm={setConfirm} label="First password" />
        <p className="tiny faint">Share the password with them privately (not by email). They can change it after signing in.</p>
        {error && <p className="error small" role="alert">{error}</p>}
        <div className="dialog-actions">
          <Dialog.Close asChild><button type="button">Cancel</button></Dialog.Close>
          <button className="primary" type="submit" disabled={busy}>{busy ? "Adding…" : "Add person"}</button>
        </div>
      </form>
    </DialogShell>
  );
}

function SetPasswordDialog({ person, onOpenChange }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { setPassword(""); setConfirm(""); setError(null); }, [person?.id]);
  const submit = async (e) => {
    e.preventDefault();
    const problem = passwordProblem(password, confirm);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      await api.updateUser(person.id, { password });
      toast.success(`New password set for ${person.name || person.email}`);
      onOpenChange(false);
    } catch (err) {
      setError(cap(err.message));
    }
    setBusy(false);
  };
  return (
    <DialogShell open={!!person} onOpenChange={onOpenChange} title="Set a new password"
                 description={`For ${person?.name || person?.email || ""}. Share it with them privately.`}>
      <form className="account-form" onSubmit={submit} noValidate>
        <PasswordFields password={password} setPassword={setPassword} confirm={confirm} setConfirm={setConfirm} label="New password" />
        {error && <p className="error small" role="alert">{error}</p>}
        <div className="dialog-actions">
          <Dialog.Close asChild><button type="button">Cancel</button></Dialog.Close>
          <button className="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Set password"}</button>
        </div>
      </form>
    </DialogShell>
  );
}

function RemoveDialog({ person, onOpenChange, onRemoved }) {
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      await api.deleteUser(person.id);
      toast.success(`Removed ${person.name || person.email}`);
      onOpenChange(false);
      onRemoved();
    } catch (err) {
      toast.error(cap(err.message));
    }
    setBusy(false);
  };
  return (
    <Dialog.Root open={!!person} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog dialog-confirm" onOpenAutoFocus={(e) => { e.preventDefault(); e.currentTarget.querySelector("[data-cancel]")?.focus(); }}>
          <Dialog.Title>Remove {person?.name || person?.email}?</Dialog.Title>
          <Dialog.Description className="muted">They won't be able to sign in any more. Their agents stay.</Dialog.Description>
          <div className="dialog-actions">
            <Dialog.Close asChild><button data-cancel>Cancel</button></Dialog.Close>
            <button className="danger-btn" disabled={busy} onClick={remove}><Trash2 />{busy ? "Removing…" : "Remove"}</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default function People() {
  const { user: me, isAdmin } = useAuth();
  const [people, setPeople] = useState(null);
  const [error, setError] = useState(null);
  const [adding, setAdding] = useState(false);
  const [resetting, setResetting] = useState(null);
  const [removing, setRemoving] = useState(null);
  const load = useCallback(() => api.users().then((u) => { setPeople(u); setError(null); }).catch((e) => setError(e.message)), []);
  useEffect(() => { if (isAdmin) load(); }, [isAdmin, load]);

  if (!isAdmin) {
    return <div className="card"><Empty icon={Users}>Only admins can manage people.</Empty></div>;
  }
  const setRole = async (person, role) => {
    try {
      await api.updateUser(person.id, { role });
      toast.success(`${person.name || person.email} is now ${roleLabel(role) === "Admin" ? "an" : "a"} ${roleLabel(role).toLowerCase()}`);
      load();
    } catch (err) {
      toast.error(cap(err.message));
    }
  };

  return (
    <section className="people">
      <div className="people-head">
        <div>
          <h2>People</h2>
          <p className="muted small">Everyone who can sign in to Agent Forge, and what they can do.</p>
        </div>
        <button className="primary" onClick={() => setAdding(true)}><UserPlus />Add person</button>
      </div>
      {error && <p className="error small">{error}</p>}
      {!people ? (
        <div className="people-list"><Skeleton height={56} /><Skeleton height={56} className="mt" /></div>
      ) : (
        <ul className="people-list">
          {people.map((p) => {
            const isMe = p.id === me?.id;
            return (
              <li key={p.id} className="person-row">
                <Avatar user={p} />
                <div className="person-main">
                  <span className="person-name">{p.name || p.email}{isMe && <span className="role-tag">You</span>}</span>
                  <span className="muted small clamp-1">{p.name ? p.email : ""}{p.name ? " · " : ""}{p.last_login ? `Last signed in ${timeAgo(p.last_login)}` : "Hasn't signed in yet"}</span>
                </div>
                <RoleSelect value={p.role} onChange={(role) => setRole(p, role)} />
                <button className="quiet-action" onClick={() => setResetting(p)}><KeyRound />Set a new password</button>
                <button className="icon-btn person-remove" onClick={() => setRemoving(p)} disabled={isMe}
                        aria-label={`Remove ${p.name || p.email}`} title={isMe ? "You can't remove your own account" : "Remove"}><Trash2 /></button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="role-legend">
        {ROLES.map((r) => <p key={r.key} className="small"><strong>{r.label}</strong> <span className="muted">{r.hint}</span></p>)}
      </div>
      <AddPersonDialog open={adding} onOpenChange={setAdding} onAdded={load} />
      <SetPasswordDialog person={resetting} onOpenChange={(o) => !o && setResetting(null)} />
      <RemoveDialog person={removing} onOpenChange={(o) => !o && setRemoving(null)} onRemoved={load} />
    </section>
  );
}
