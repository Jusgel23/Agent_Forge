// Clarifying questions the builder asks before planning, and the answers given so far.

import { useState } from "react";
import { ChevronDown, Loader2, MessageCircleQuestion, Send, SkipForward } from "lucide-react";
import { api } from "./api.js";

export function QuestionsCard({ runId, questions }) {
  const [answers, setAnswers] = useState(() => questions.map(() => ""));
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState(null);
  const answered = answers.some((a) => a.trim());

  const set = (i, value) => setAnswers((list) => list.map((a, j) => (j === i ? value : a)));
  const submit = async (skip) => {
    setBusy(true);
    setError(null);
    try {
      await api.sendAnswers(runId, skip ? questions.map(() => "") : answers.map((a) => a.trim()), skip);
      setSent(true);
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };

  if (sent) return <p className="questions-sent"><Loader2 className="spin" />Thanks — planning now…</p>;

  return (
    <div className="questions">
      <div className="questions-head"><MessageCircleQuestion aria-hidden="true" />Before I build this, a few questions</div>
      {questions.map((q, i) => (
        <div key={i} className="question-block">
          <label className="question-text" htmlFor={`answer-${i}`}>{i + 1}. {q.question}</label>
          {q.why && <div className="question-why">{q.why}</div>}
          {q.options?.length > 0 && (
            <div className="option-chips" role="group" aria-label={`Suggested answers for question ${i + 1}`}>
              {q.options.map((opt) => (
                <button key={opt} type="button" className={`option-chip ${answers[i] === opt ? "on" : ""}`}
                        aria-pressed={answers[i] === opt} onClick={() => set(i, answers[i] === opt ? "" : opt)}>
                  {opt}
                </button>
              ))}
            </div>
          )}
          <input id={`answer-${i}`} className="question" value={answers[i]} onChange={(e) => set(i, e.target.value)}
                 placeholder={q.options?.length ? "Or type your own answer" : "Your answer"} />
        </div>
      ))}
      <div className="row edit-only">
        <button className="primary" disabled={busy || !answered} onClick={() => submit(false)}><Send />Answer and continue</button>
        <button disabled={busy} onClick={() => submit(true)}><SkipForward />Skip, just build it</button>
        {error && <span className="error">{error}</span>}
      </div>
    </div>
  );
}

// "You told it: Q → A", collapsed by default.
export function Clarifications({ items, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  if (!items?.length) return null;
  return (
    <div className="clarifications">
      <button type="button" className="link show-more" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronDown className={open ? "flip" : ""} />You told it {items.length} thing{items.length === 1 ? "" : "s"}
      </button>
      {open && (
        <ul className="clarification-list">
          {items.map((c, i) => (
            <li key={i}><span className="muted">{c.question}</span><span className="arrow" aria-hidden="true">→</span><strong>{c.answer || "(skipped)"}</strong></li>
          ))}
        </ul>
      )}
    </div>
  );
}
