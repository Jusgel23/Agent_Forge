// "Deliver results": which destinations this agent sends to, and when. Opened from the ⋯ menu
// on the agent app page and the build workspace header. Shows recent deliveries too.

import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, Check, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { kindIcon } from "../pages/Destinations.jsx";
import { timeAgo } from "../shared.jsx";
import { Skeleton } from "../ui.jsx";

const WHEN = [
  { key: "report", label: "Each report-card update (including scheduled)" },
  { key: "routine", label: "Each routine report" },
  { key: "webhook", label: "When triggered by its webhook" },
];
const EVENT_LABEL = { report: "Report update", routine: "Routine report", webhook: "Webhook trigger", test: "Test" };

const toggle = (list, key) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);

export default function DeliverDialog({ open, onOpenChange, runId }) {
  const [destinations, setDestinations] = useState(null);
  const [data, setData] = useState(null);
  const [chosen, setChosen] = useState([]);
  const [on, setOn] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setData(null);
    Promise.all([api.destinations(), api.deliver(runId)])
      .then(([dests, d]) => {
        setDestinations(dests);
        setData(d);
        setChosen(d.deliver?.destinations ?? []);
        setOn(d.deliver?.on ?? []);
      })
      .catch((e) => setError(e.message));
  }, [open, runId]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const known = new Set((destinations ?? []).map((d) => d.id));
      await api.saveDeliver(runId, chosen.filter((id) => known.has(id)), on);
      toast.success(chosen.length && on.length ? "Delivery saved" : "Delivery turned off");
      onOpenChange(false);
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };

  const recent = data?.recent ?? [];
  const loading = open && !data && !error;
  const none = destinations && !destinations.length;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog settings-dialog deliver-dialog">
          <div className="dialog-head">
            <Dialog.Title>Deliver results</Dialog.Title>
            <Dialog.Close asChild><button className="icon-btn" aria-label="Close"><X /></button></Dialog.Close>
          </div>
          <Dialog.Description className="muted small">Send this agent's results to Slack, a webhook or email.</Dialog.Description>

          {loading ? <Skeleton height={140} /> : none ? (
            <div className="deliver-none">
              <p className="small">No destinations yet.</p>
              <a className="link small" href="#/system?tab=destinations" onClick={() => onOpenChange(false)}>Add a destination in Under the hood</a>
            </div>
          ) : data && (
            <>
              <section className="settings-section">
                <h4>Send to</h4>
                <div className="option-list">
                  {destinations.map((d) => {
                    const Icon = kindIcon(d.kind);
                    return (
                      <label key={d.id} className={`option-row ${chosen.includes(d.id) ? "on" : ""}`}>
                        <input type="checkbox" checked={chosen.includes(d.id)} onChange={() => setChosen(toggle(chosen, d.id))} />
                        <Icon className="option-icon" aria-hidden="true" />
                        <span className="option-text">
                          <span className="option-title">{d.name}</span>
                          {d.summary && <span className="option-hint">{d.summary}</span>}
                        </span>
                      </label>
                    );
                  })}
                </div>
                <a className="link-quiet tiny" href="#/system?tab=destinations" onClick={() => onOpenChange(false)}>Manage destinations</a>
              </section>
              <section className="settings-section">
                <h4>When</h4>
                <div className="option-list">
                  {WHEN.map((w) => (
                    <label key={w.key} className={`option-row ${on.includes(w.key) ? "on" : ""}`}>
                      <input type="checkbox" checked={on.includes(w.key)} onChange={() => setOn(toggle(on, w.key))} />
                      <span className="option-text"><span className="option-title">{w.label}</span></span>
                    </label>
                  ))}
                </div>
              </section>
            </>
          )}

          {data && (
            <section className="settings-section">
              <h4>Recent deliveries</h4>
              {recent.length ? (
                <ul className="delivery-list">
                  {recent.map((r, i) => (
                    <li key={i}>
                      {r.status === "sent" ? <Check className="ok-text" aria-label="Sent" /> : <AlertTriangle className="bad-text" aria-label="Failed" />}
                      <span className="clamp-1" title={r.error || undefined}>
                        {EVENT_LABEL[r.event] ?? r.event}{r.destination ? ` → ${r.destination}` : ""}
                        {r.status !== "sent" && <span className="bad-text">{` · failed${r.error ? `: ${r.error}` : ""}`}</span>}
                      </span>
                      <span className="faint tiny">{timeAgo(r.created_at)}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="small muted">Nothing sent yet.</p>}
            </section>
          )}

          {error && <p className="error small">{error}</p>}
          <div className="dialog-actions">
            <Dialog.Close asChild><button>Cancel</button></Dialog.Close>
            {!none && <button className="primary" disabled={busy || !data} onClick={save}>{busy ? "Saving…" : "Save"}</button>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
