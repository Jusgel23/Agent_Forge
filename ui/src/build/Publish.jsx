// "Publish…": ways to use an agent outside Agent Forge. A share link (and embed), an API key
// for /api/v1/agents/<id>/ask, a webhook trigger URL, and the MCP tool. Opened from the ⋯
// menu on the agent app page and the build workspace header (members and admins only).

import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { KeyRound, Link2, RefreshCw, Sparkles, Trash2, Webhook, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { CopyButton } from "../shared.jsx";
import { Skeleton } from "../ui.jsx";

function Snippet({ text, label }) {
  return (
    <div className="snippet">
      <pre aria-label={label}><code>{text}</code></pre>
      <CopyButton text={text} />
    </div>
  );
}

// Technical bits (curl examples, raw formats) stay one click away.
function ShowExample({ label = "Show example", children }) {
  return (
    <details className="tech-details">
      <summary>{label}</summary>
      <div className="tech-details-body">{children}</div>
    </details>
  );
}

function Switch({ checked, onChange, disabled, label }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      <span className="switch-track" />
    </label>
  );
}

function Section({ icon: Icon, title, action, children }) {
  return (
    <section className="publish-section">
      <div className="publish-head">
        <Icon aria-hidden="true" />
        <h4>{title}</h4>
        {action}
      </div>
      {children}
    </section>
  );
}

// A two-step button: the first click asks, the second does it.
function ConfirmButton({ children, confirmText, onConfirm, busy, className = "small-btn", icon }) {
  const [asking, setAsking] = useState(false);
  return (
    <button className={`${className} ${asking ? "danger" : ""}`} disabled={busy} onBlur={() => setAsking(false)}
            onClick={() => (asking ? (setAsking(false), onConfirm()) : setAsking(true))}>
      {icon}{asking ? confirmText : children}
    </button>
  );
}

export default function PublishDialog({ open, onOpenChange, runId }) {
  const [state, setState] = useState(null);
  const [newKey, setNewKey] = useState(null);
  const [busy, setBusy] = useState(null);   // which action is running
  const [error, setError] = useState(null);
  const origin = window.location.origin;

  useEffect(() => {
    if (!open) return;
    setNewKey(null);
    setError(null);
    api.publish(runId).then(setState).catch((e) => setError(e.message));
  }, [open, runId]);

  const act = async (key, fn, done) => {
    setBusy(key);
    setError(null);
    try {
      const result = await fn();
      done?.(result);
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(null);
  };
  const setFlag = (key, body, message) => act(key, () => api.setPublish(runId, body), (s) => { setState(s); if (message) toast.success(message); });

  const shareUrl = state?.share_token ? `${origin}/#/share/${state.share_token}` : "";
  const embed = shareUrl ? `<iframe src="${shareUrl}?embed=1" width="420" height="640" style="border:0;border-radius:16px"></iframe>` : "";
  const endpoint = `${origin}/api/v1/agents/${runId}/ask`;
  const curl = `curl -X POST ${endpoint} \\\n  -H "Authorization: Bearer ${newKey?.api_key ?? "<your key>"}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"question":"..."}'`;
  const hookUrl = state?.webhook_token ? `${origin}/api/hooks/${state.webhook_token}` : "";
  const hookCurl = `curl -X POST ${hookUrl} \\\n  -H "Content-Type: application/json" \\\n  -d '{"question":"optional"}'`;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog settings-dialog publish-dialog">
          <div className="dialog-head">
            <Dialog.Title>Publish</Dialog.Title>
            <Dialog.Close asChild><button className="icon-btn" aria-label="Close"><X /></button></Dialog.Close>
          </div>
          <Dialog.Description className="muted small">Use this agent outside Agent Forge: a link, an API, or a webhook.</Dialog.Description>

          {!state ? (error ? <p className="error small">{error}</p> : <Skeleton height={260} />) : (
            <>
              <Section icon={Link2} title="Share link"
                       action={<Switch checked={state.share_enabled} disabled={busy === "share"} label="Share link"
                                       onChange={(v) => setFlag("share", { share: v }, v ? "Share link is on" : "Share link is off")} />}>
                {state.share_enabled && shareUrl ? (
                  <>
                    <div className="link-row">
                      <a className="clamp-1" href={shareUrl} target="_blank" rel="noreferrer">{shareUrl}</a>
                      <CopyButton text={shareUrl} />
                    </div>
                    <ShowExample label="Embed it on a website">
                      <Snippet text={embed} label="Embed code" />
                    </ShowExample>
                  </>
                ) : <p className="small muted">A page where anyone with the link can use this agent, no sign-in needed.</p>}
                <p className="small muted">Anyone with the link can use this agent; runs count toward its budget. It only works where Agent Forge is reachable (this computer until you deploy).</p>
              </Section>

              <Section icon={KeyRound} title="API"
                       action={state.api_key_last4 && !newKey && <span className="key-last4">•••• {state.api_key_last4}</span>}>
                <p className="small muted">Lets your own apps and scripts ask this agent questions with a private key.</p>
                {newKey && (
                  <div className="new-key">
                    <div className="link-row"><code className="clamp-1">{newKey.api_key}</code><CopyButton text={newKey.api_key} /></div>
                    <p className="tiny">Copy it now; it won't be shown again.</p>
                  </div>
                )}
                <div className="publish-actions">
                  {state.api_key_last4 || newKey ? (
                    <>
                      <ConfirmButton busy={busy === "key"} icon={<RefreshCw />} confirmText="Old key stops working. Replace?"
                                     onConfirm={() => act("key", () => api.createApiKey(runId), (k) => { setNewKey(k); setState((s) => ({ ...s, api_key_last4: k.api_key.slice(-4) })); })}>
                        Replace key
                      </ConfirmButton>
                      <ConfirmButton busy={busy === "revoke"} icon={<Trash2 />} confirmText="Revoke? Apps using it stop working"
                                     onConfirm={() => act("revoke", () => api.revokeApiKey(runId), () => { setNewKey(null); setState((s) => ({ ...s, api_key_last4: null })); toast.success("API key revoked"); })}>
                        Revoke
                      </ConfirmButton>
                    </>
                  ) : (
                    <button className="small-btn" disabled={busy === "key"}
                            onClick={() => act("key", () => api.createApiKey(runId), (k) => { setNewKey(k); setState((s) => ({ ...s, api_key_last4: k.api_key.slice(-4) })); })}>
                      <KeyRound />{busy === "key" ? "Creating…" : "Create API key"}
                    </button>
                  )}
                </div>
                <p className="small muted">Each call runs the agent and counts toward its budget.</p>
                <ShowExample>
                  <Snippet text={curl} label="API example" />
                  <p className="small muted">Returns JSON <code>{"{ok, answer, error, outputs, duration_ms, cost_usd, name}"}</code>.</p>
                </ShowExample>
              </Section>

              <Section icon={Webhook} title="Webhook trigger"
                       action={<Switch checked={state.webhook_enabled} disabled={busy === "webhook"} label="Webhook trigger"
                                       onChange={(v) => setFlag("webhook", { webhook: v }, v ? "Webhook trigger is on" : "Webhook trigger is off")} />}>
                {state.webhook_enabled && hookUrl ? (
                  <>
                    <div className="link-row">
                      <code className="clamp-1">{hookUrl}</code>
                      <CopyButton text={hookUrl} />
                    </div>
                    <div className="publish-actions">
                      <ConfirmButton busy={busy === "rotate"} icon={<RefreshCw />} confirmText="Old URL stops working. Rotate?"
                                     onConfirm={() => setFlag("rotate", { rotate_webhook: true }, "New webhook URL ready")}>
                        Rotate URL
                      </ConfirmButton>
                    </div>
                    <ShowExample>
                      <Snippet text={hookCurl} label="Webhook example" />
                    </ShowExample>
                  </>
                ) : <p className="small muted">A secret web address that runs the agent whenever another service calls it.</p>}
                <p className="small muted">The result goes to its destinations (tick “When triggered by its webhook” in Deliver results).</p>
              </Section>

              <Section icon={Sparkles} title="MCP">
                <p className="small muted">Use this agent from Claude Desktop or Claude Code.</p>
                <ShowExample label="Technical details">
                  <p className="small muted">Use the agent-forge MCP server's <code>ask_agent</code> tool with agent id <code className="select-all">{runId}</code>.</p>
                </ShowExample>
              </Section>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
