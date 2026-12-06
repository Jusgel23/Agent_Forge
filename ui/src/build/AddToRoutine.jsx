// "Ask this after every update": appends the question behind an answer to the build's
// saved routine questions.

import { useState } from "react";
import { Check, Repeat } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";

const MAX_STEPS = 10;
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

export default function AddToRoutine({ runId, question, steps = [] }) {
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  if (!question?.trim()) return null;
  const already = added || steps.some((s) => same(s, question));

  const add = async () => {
    if (steps.length >= MAX_STEPS) {
      toast.message(`Every update already has ${MAX_STEPS} questions. Remove one in Data & routine to add this.`);
      return;
    }
    setBusy(true);
    try {
      const { steps: saved } = await api.saveRoutine(runId, [...steps, question.trim()]);
      setAdded(true);
      toast.success(`Added to Every update (${saved.length} question${saved.length === 1 ? "" : "s"})`);
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };

  return already
    ? <button className="quiet-action" disabled><Check />In Every update</button>
    : <button className="quiet-action" disabled={busy} onClick={add} title="Answer this again every time you upload new data"><Repeat />Ask this after every update</button>;
}
