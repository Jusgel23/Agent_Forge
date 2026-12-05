import { useState } from "react";
import { api } from "./api.js";

const EXAMPLES = [
  "An agent that takes a city name and tells me today's weather there, and whether I need an umbrella.",
  "An agent that summarizes a Wikipedia article in three bullet points.",
];

export default function NewBuild({ onStarted }) {
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const { run_id } = await api.startRun(description.trim());
      onStarted(run_id);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <section className="new-build">
      <h2>Describe the agent you want</h2>
      <p className="muted">
        Agent Forge plans it, writes it with the current Pydantic AI docs, checks it in the sandbox,
        then waits for your feedback. On CPU the first version takes about 10–15 minutes.
      </p>
      <textarea rows={5} value={description} onChange={(e) => setDescription(e.target.value)}
                placeholder="An agent that..." />
      <div className="row">
        <button className="primary" disabled={busy || description.trim().length < 5} onClick={start}>
          {busy ? "Starting…" : "Start build"}
        </button>
        {error && <span className="error">{error}</span>}
      </div>
      <p className="muted small">Examples:</p>
      {EXAMPLES.map((ex) => (
        <button key={ex} className="link" onClick={() => setDescription(ex)}>{ex}</button>
      ))}
    </section>
  );
}
