// Agent settings: which Claude model it runs on, and a monthly spending limit.
// Opened from the ⋯ menu on the agent app page and the build workspace header.

import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { money } from "../ui.jsx";

export const TIERS = [
  { key: "fast", label: "Fast", model: "Haiku", hint: "Cheapest, great for simple updates", cost: "$" },
  { key: "balanced", label: "Balanced", model: "Sonnet", hint: "Good for analysis of your files", cost: "$$" },
  { key: "best", label: "Best", model: "Opus", hint: "Most capable, highest cost", cost: "$$$$" },
];
export const tierLabel = (tier) => TIERS.find((t) => t.key === tier)?.label ?? null;

// A quiet chip with the model tier ("Fast"), with the full name on hover.
export function ModelChip({ model, onClick }) {
  if (!model?.tier) return null;
  const label = tierLabel(model.tier) ?? model.tier;
  const title = `${model.label ?? label}${model.source === "auto" ? ", picked automatically" : ""}`;
  return onClick
    ? <button className="model-chip" onClick={onClick} title={`${title}. Change in Settings`}>{label}</button>
    : <span className="model-chip" title={title}>{label}</span>;
}

export default function SettingsDialog({ open, onOpenChange, runId, agent, onSaved }) {
  const model = agent?.model;
  const budget = agent?.budget;
  const [choice, setChoice] = useState("auto");
  const [limited, setLimited] = useState(false);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open) return;
    setChoice(model?.source === "you" ? model.tier : "auto");
    setLimited(budget?.budget_usd != null);
    setAmount(budget?.budget_usd != null ? String(budget.budget_usd) : "5");
    setError(null);
  }, [open]);

  const spent = budget?.spent_usd ?? 0;
  const limit = limited ? Number(amount) : null;
  const pct = limit > 0 ? Math.min(100, (spent / limit) * 100) : 0;
  const autoPick = model?.source === "auto" ? model.label : null;

  const save = async () => {
    setError(null);
    if (limited && !(Number(amount) > 0)) return setError("Enter a monthly budget above $0, or choose No limit.");
    setBusy(true);
    try {
      const modelChanged = choice !== (model?.source === "you" ? model.tier : "auto");
      const wasLimited = budget?.budget_usd != null;
      const budgetChanged = limited ? !wasLimited || Number(amount) !== Number(budget.budget_usd) : wasLimited;
      let settings = null;
      if (modelChanged) settings = await api.agentSettings(runId, { model: choice });
      if (budgetChanged) settings = await api.agentSettings(runId, limited ? { budget_usd: Number(amount) } : { clear_budget: true });
      if (settings) {
        onSaved?.(settings);
        toast.success("Settings saved");
      }
      onOpenChange(false);
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog settings-dialog">
          <div className="dialog-head">
            <Dialog.Title>Settings</Dialog.Title>
            <Dialog.Close asChild><button className="icon-btn" aria-label="Close"><X /></button></Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">Choose the model this agent runs on and its monthly budget.</Dialog.Description>

          <section className="settings-section">
            <h4>Model</h4>
            <div className="option-list" role="radiogroup" aria-label="Model">
              <label className={`option-row ${choice === "auto" ? "on" : ""}`}>
                <input type="radio" name="model" checked={choice === "auto"} onChange={() => setChoice("auto")} />
                <span className="option-text">
                  <span className="option-title">Automatic{autoPick ? `: ${autoPick}` : ""}</span>
                  <span className="option-hint">Picks a model from what the agent does</span>
                </span>
              </label>
              {TIERS.map((t) => (
                <label key={t.key} className={`option-row ${choice === t.key ? "on" : ""}`}>
                  <input type="radio" name="model" checked={choice === t.key} onChange={() => setChoice(t.key)} />
                  <span className="option-text">
                    <span className="option-title">{t.label} <span className="faint">({t.model})</span></span>
                    <span className="option-hint">{t.hint}</span>
                  </span>
                  <span className="option-cost" aria-label={`relative cost ${t.cost.length} of 4`}>{t.cost}</span>
                </label>
              ))}
            </div>
          </section>

          <section className="settings-section">
            <h4>Monthly budget</h4>
            <div className="budget-row">
              <div className="seg seg-text" role="radiogroup" aria-label="Monthly budget">
                <button role="radio" aria-checked={!limited} className={!limited ? "on" : ""} onClick={() => setLimited(false)}>No limit</button>
                <button role="radio" aria-checked={limited} className={limited ? "on" : ""} onClick={() => setLimited(true)}>Limit</button>
              </div>
              {limited && (
                <label className="money-input">
                  <span>$</span>
                  <input type="number" min="0.5" step="0.5" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Monthly budget in dollars" autoFocus />
                  <span className="faint small">/ month</span>
                </label>
              )}
            </div>
            <p className="small muted">
              {budget?.month_build_usd != null && budget?.month_run_usd != null
                ? <>This month: building {money(budget.month_build_usd)} · runs {money(budget.month_run_usd)}</>
                : <>Runs this month: {money(spent)}</>}
              {limit > 0 ? ` of ${money(limit)}` : ""}
            </p>
            {limit > 0 && <div className={`budget-bar ${pct >= 100 ? "full" : pct >= 80 ? "near" : ""}`}><span style={{ width: `${pct}%` }} /></div>}
            <p className="tiny faint">When it's reached, runs pause until next month.</p>
          </section>

          {error && <p className="error small">{error}</p>}
          <div className="dialog-actions">
            <Dialog.Close asChild><button>Cancel</button></Dialog.Close>
            <button className="primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
