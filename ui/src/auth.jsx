// Accounts: who's signed in (from /auth/status), the sign-in screen, "Create your account"
// (protects an open Agent Forge), the account menu in the sidebar, and Change password.
// Open mode (no accounts yet): everyone can do everything and there is no user.

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { KeyRound, LogOut, ShieldCheck, Users, X } from "lucide-react";
import { toast } from "sonner";
import { AUTH_REQUIRED, api } from "./api.js";
import { navigate } from "./router.js";

export const ROLES = [
  { key: "admin", label: "Admin", hint: "Everything, including adding and removing people." },
  { key: "member", label: "Member", hint: "Builds, changes and uses agents." },
  { key: "viewer", label: "Viewer", hint: "Uses agents (chat, refresh, rate) but can't build or change them." },
];
export const roleLabel = (role) => ROLES.find((r) => r.key === role)?.label ?? role;

const AuthContext = createContext({ status: null, user: null, canEdit: true, isAdmin: false, reload: () => {} });
export const useAuth = () => useContext(AuthContext);
// Viewers can use agents but not build, change or delete them. Open mode: everyone can.
export const useCanEdit = () => useAuth().canEdit;

export function AuthProvider({ children }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const reload = useCallback(() => api.authStatus()
    .then((s) => { setStatus(s); setError(null); return s; })
    .catch((e) => { setError(e.message); }), []);
  useEffect(() => {
    reload();
    window.addEventListener(AUTH_REQUIRED, reload);
    return () => window.removeEventListener(AUTH_REQUIRED, reload);
  }, [reload]);
  const user = status?.user ?? null;
  const value = {
    status, error, user, reload,
    canEdit: !user || user.role !== "viewer",
    isAdmin: user?.role === "admin",
    openMode: !!status?.setup_needed,
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function initials(user) {
  const source = (user?.name || user?.email || "?").trim();
  const words = source.split(/[\s@._-]+/).filter(Boolean);
  return ((words[0]?.[0] ?? "?") + (words.length > 1 ? words[1][0] : "")).toUpperCase();
}

export function Avatar({ user, size = "md" }) {
  return <span className={`avatar avatar-${size}`} aria-hidden="true">{initials(user)}</span>;
}

function BrandMark() {
  return (
    <svg className="brand-mark auth-mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M17 2.5 L18.6 7 L23 8.6 L18.6 10.2 L17 14.7 L15.4 10.2 L11 8.6 L15.4 7 Z" fill="currentColor" />
      <path d="M4 16.5 H25 C25 19.5 22.5 21 19.5 21 H17.5 L19 25.5 H22.5 V28.5 H9.5 V25.5 H13 L14.5 21 H11.5 C7.5 21 4.5 19.5 4 16.5 Z"
            stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M25 16.5 L29 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

// Full-page sign in.
export function SignIn({ onSignedIn }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(email.trim(), password);
      await onSignedIn();
    } catch (err) {
      setError(err.status === 401 ? "That email and password don't match." : err.message);
      setBusy(false);
    }
  };
  return (
    <main className="auth-page">
      <form className="auth-card" onSubmit={submit} noValidate>
        <BrandMark />
        <h1>Sign in to Agent Forge</h1>
        <p className="muted small">Signing in is required on this Agent Forge.</p>
        <label className="field">
          Email
          <input type="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field">
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <p className="error small auth-error" role="alert">{error}</p>}
        <button className="primary big auth-submit" type="submit" disabled={busy || !email.trim() || !password}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        <p className="faint tiny">Forgot your password? Ask an admin to set a new one.</p>
      </form>
    </main>
  );
}

const MIN_PASSWORD = 10;

function PasswordFields({ password, setPassword, confirm, setConfirm, label = "Password", autoComplete = "new-password" }) {
  return (
    <>
      <label className="field">
        {label}
        <input type="password" autoComplete={autoComplete} value={password} onChange={(e) => setPassword(e.target.value)} />
        <span className="field-hint">10+ characters</span>
      </label>
      <label className="field">
        Confirm {label.toLowerCase()}
        <input type="password" autoComplete={autoComplete} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </label>
    </>
  );
}

const passwordProblem = (password, confirm) => {
  if (password.length < MIN_PASSWORD) return `Use a password of at least ${MIN_PASSWORD} characters.`;
  if (password !== confirm) return "The passwords don't match.";
  return null;
};

function DialogShell({ open, onOpenChange, title, description, children, className = "" }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className={`dialog account-dialog ${className}`}>
          <div className="dialog-head">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close asChild><button className="icon-btn" aria-label="Close"><X /></button></Dialog.Close>
          </div>
          <Dialog.Description className="muted small">{description}</Dialog.Description>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export { DialogShell, PasswordFields, passwordProblem };

// Open mode: create the first account (an admin). Afterwards signing in is required.
export function CreateAccountDialog({ open, onOpenChange }) {
  const { reload } = useAuth();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (open) { setPassword(""); setConfirm(""); setError(null); }
  }, [open]);
  const submit = async (e) => {
    e.preventDefault();
    const problem = !email.includes("@") ? "Enter your email address." : passwordProblem(password, confirm);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      await api.setup({ name: name.trim(), email: email.trim(), password });
      onOpenChange(false);
      toast.success("Your account is ready. You're signed in.");
      await reload();
    } catch (err) {
      setError(err.status === 409 ? "An account already exists. Sign in instead." : err.message.replace(/^\w/, (c) => c.toUpperCase()));
    }
    setBusy(false);
  };
  return (
    <DialogShell open={open} onOpenChange={onOpenChange} title="Create your account"
                 description="Once created, signing in is required. You'll be the admin, and can add other people afterwards.">
      <form className="account-form" onSubmit={submit} noValidate>
        <label className="field">Name<input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
        <label className="field">Email<input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <PasswordFields password={password} setPassword={setPassword} confirm={confirm} setConfirm={setConfirm} />
        {error && <p className="error small" role="alert">{error}</p>}
        <div className="dialog-actions">
          <Dialog.Close asChild><button type="button">Cancel</button></Dialog.Close>
          <button className="primary" type="submit" disabled={busy}>{busy ? "Creating…" : "Create account"}</button>
        </div>
      </form>
    </DialogShell>
  );
}

export function ChangePasswordDialog({ open, onOpenChange }) {
  const { reload } = useAuth();
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (open) { setCurrent(""); setPassword(""); setConfirm(""); setError(null); }
  }, [open]);
  const submit = async (e) => {
    e.preventDefault();
    const problem = !current ? "Enter your current password." : passwordProblem(password, confirm);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      await api.changePassword(current, password);
      onOpenChange(false);
      toast.success("Password changed. Sign in with your new password.");
      await api.logout().catch(() => {});
      await reload();
    } catch (err) {
      setError(err.message.replace(/^\w/, (c) => c.toUpperCase()));
    }
    setBusy(false);
  };
  return (
    <DialogShell open={open} onOpenChange={onOpenChange} title="Change password"
                 description="Afterwards you'll sign in again with the new password.">
      <form className="account-form" onSubmit={submit} noValidate>
        <label className="field">
          Current password
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus />
        </label>
        <PasswordFields password={password} setPassword={setPassword} confirm={confirm} setConfirm={setConfirm} label="New password" />
        {error && <p className="error small" role="alert">{error}</p>}
        <div className="dialog-actions">
          <Dialog.Close asChild><button type="button">Cancel</button></Dialog.Close>
          <button className="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Change password"}</button>
        </div>
      </form>
    </DialogShell>
  );
}

// "Protect Agent Forge with an account" (open mode), as a quiet sidebar item or a button.
export function ProtectButton({ className = "protect-item", children }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={className} onClick={() => setOpen(true)}>
        <ShieldCheck aria-hidden="true" />{children ?? <span>Protect Agent Forge with an account</span>}
      </button>
      <CreateAccountDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

// Sidebar footer: the account button (signed in) or the quiet "Protect…" item (open mode).
export function AccountButton() {
  const { user, isAdmin, openMode, reload } = useAuth();
  const [changing, setChanging] = useState(false);
  if (openMode) return <ProtectButton />;
  if (!user) return null;
  const signOut = async () => {
    try {
      await api.logout();
    } catch {}
    toast.success("Signed out");
    reload();
  };
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button className="account-btn" aria-label={`Account: ${user.name || user.email}`}>
            <Avatar user={user} />
            <span className="account-btn-text">
              <span className="clamp-1">{user.name || user.email}</span>
              <span className="faint tiny">{roleLabel(user.role)}</span>
            </span>
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu account-menu" side="top" align="start" sideOffset={8} collisionPadding={12}>
            <div className="account-menu-head">
              <Avatar user={user} size="lg" />
              <div className="account-menu-who">
                <strong className="clamp-1">{user.name || user.email}</strong>
                {user.name && <span className="muted small clamp-1">{user.email}</span>}
                <span className="role-tag">{roleLabel(user.role)}</span>
              </div>
            </div>
            <DropdownMenu.Separator className="menu-sep" />
            <DropdownMenu.Item className="menu-item" onSelect={() => setChanging(true)}><KeyRound />Change password…</DropdownMenu.Item>
            {isAdmin && <DropdownMenu.Item className="menu-item" onSelect={() => navigate("/system?tab=people")}><Users />People…</DropdownMenu.Item>}
            <DropdownMenu.Separator className="menu-sep" />
            <DropdownMenu.Item className="menu-item" onSelect={signOut}><LogOut />Sign out</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <ChangePasswordDialog open={changing} onOpenChange={setChanging} />
    </>
  );
}
