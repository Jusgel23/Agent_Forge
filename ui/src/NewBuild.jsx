// Starting a build: the big input box (also used on Home) and the full Build page.

import { useState } from "react";
import { BookOpen, Brain, Code2, FlaskConical, Sparkles, UserCheck } from "lucide-react";
import { api } from "./api.js";
import { IconChip } from "./ui.jsx";

const EXAMPLES = [
  { label: "Weather and umbrella check", text: "An agent that takes a city name and tells me today's weather there, and whether I need an umbrella." },
  { label: "Summarize a Wikipedia article", text: "An agent that summarizes a Wikipedia article in three bullet points." },
  { label: "Next game for my team", text: "An agent that tells me when the Edmonton Oilers play next, against whom, and how their last game went." },
];

const STEPS = [
  { icon: Brain, tone: "teal", title: "Remembers", text: "Starts from what your other agents already learned" },
  { icon: BookOpen, tone: "violet", title: "Plans", text: "Works out what the agent should do" },
  { icon: Code2, tone: "magenta", title: "Writes", text: "Writes the agent for you" },
  { icon: FlaskConical, tone: "blue", title: "Tests", text: "Checks it works, safely" },
  { icon: UserCheck, tone: "green", title: "Asks you", text: "You try it, then approve or ask for changes" },
];

export function BuildBox({ onStarted, autoFocus = false }) {
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const ready = !busy && description.trim().length >= 5;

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
    <div className="build-box">
      <div className="hero-input">
        <textarea rows={3} value={description} autoFocus={autoFocus} onChange={(e) => setDescription(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && ready && start()}
                  placeholder="An agent that…" aria-label="Describe the agent you want" />
        <div className="hero-input-bar">
          <span className="faint tiny">{description.trim().length >= 5 ? "Ctrl+Enter to start" : "Say what it should do, in your own words."}</span>
          <button className="primary big" disabled={!ready} onClick={start}>
            <Sparkles />{busy ? "Starting…" : "Start"}
          </button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="examples">
        <span className="faint tiny">Try:</span>
        {EXAMPLES.map((ex) => (
          <button key={ex.label} className="example" title={ex.text} onClick={() => setDescription(ex.text)}>{ex.label}</button>
        ))}
      </div>
    </div>
  );
}

export default function NewBuild({ onStarted }) {
  return (
    <section className="page new-build">
      <div className="hero-glow" aria-hidden="true" />
      <h1 className="hero-title">Describe it. <span className="gradient-text">Forge it.</span></h1>
      <p className="muted hero-sub">
        Tell Agent Forge what you need. It builds the agent, tests it, then lets you try it before you say it's done.
        The first version usually takes about a minute.
      </p>
      <BuildBox onStarted={onStarted} autoFocus />
      <div className="how">
        {STEPS.map((s, i) => (
          <div key={s.title} className="how-step">
            <IconChip icon={s.icon} tone={s.tone} size="sm" />
            <div>
              <div className="small"><span className="faint">{i + 1}.</span> {s.title}</div>
              <div className="faint tiny">{s.text}</div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
