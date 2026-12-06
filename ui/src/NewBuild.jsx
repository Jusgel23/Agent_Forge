// Starting a build: the big input box (also used on Home) and the full Build page.

import { useEffect, useRef, useState } from "react";
import { BookOpen, Brain, Code2, FlaskConical, Lock, Paperclip, Sparkles, UserCheck } from "lucide-react";
import { api } from "./api.js";
import { AttachButton, FileList, PRIVACY_NOTE, useAttachments } from "./Files.jsx";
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

const FILE_EXAMPLES = {
  table: { label: "Answer questions about this spreadsheet", text: "An agent that answers questions about the attached spreadsheet: totals, trends, top items and comparisons, with the numbers it used." },
  pdf: { label: "Summarize and search this PDF", text: "An agent that summarizes the attached PDF and answers questions about it by finding the relevant passages." },
};

const hasFiles = (e) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

export function BuildBox({ onStarted, autoFocus = false }) {
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const attachments = useAttachments();
  const ready = !busy && !attachments.uploading && description.trim().length >= 5;

  // A file dropped just outside the box would otherwise make the browser open it.
  useEffect(() => {
    const stop = (e) => hasFiles(e) && e.preventDefault();
    window.addEventListener("dragover", stop);
    window.addEventListener("drop", stop);
    return () => {
      window.removeEventListener("dragover", stop);
      window.removeEventListener("drop", stop);
    };
  }, []);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const { run_id } = await api.startRun(description.trim(), attachments.ready.map((f) => f.file_id));
      onStarted(run_id);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  const drag = {
    onDragEnter: (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current++; setDragging(true); },
    onDragOver: (e) => { if (hasFiles(e)) e.preventDefault(); },
    onDragLeave: () => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); },
    onDrop: (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      attachments.add(e.dataTransfer.files);
    },
  };

  const kinds = new Set(attachments.ready.map((f) => f.kind));
  const examples = attachments.items.length
    ? [kinds.has("csv") || kinds.has("xlsx") ? FILE_EXAMPLES.table : null, kinds.has("pdf") ? FILE_EXAMPLES.pdf : null].filter(Boolean)
    : EXAMPLES;

  return (
    <div className="build-box">
      <div className={`hero-input ${dragging ? "dragging" : ""}`} {...drag}>
        <textarea rows={3} value={description} autoFocus={autoFocus} onChange={(e) => setDescription(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && ready && start()}
                  placeholder={attachments.items.length ? "What should it do with these files?" : "An agent that…"}
                  aria-label="Describe the agent you want" />
        <FileList items={attachments.items} onRemove={attachments.remove} />
        <div className="hero-input-bar">
          <AttachButton onFiles={attachments.add} disabled={busy} />
          <span className="faint tiny hint">
            {attachments.uploading ? "Uploading…" : description.trim().length >= 5 ? "Ctrl+Enter to start" : "Say what it should do, in your own words."}
          </span>
          <button className="primary big" disabled={!ready} onClick={start}>
            <Sparkles />{busy ? "Starting…" : "Start"}
          </button>
        </div>
        {dragging && <div className="drop-overlay"><Paperclip />Drop PDF, CSV or XLSX files to attach</div>}
      </div>
      {error && <p className="error">{error}</p>}
      {examples.length > 0 && (
        <div className="examples">
          <span className="faint tiny">Try:</span>
          {examples.map((ex) => (
            <button key={ex.label} className="example" title={ex.text} onClick={() => setDescription(ex.text)}>{ex.label}</button>
          ))}
        </div>
      )}
      <p className="privacy-note"><Lock aria-hidden="true" />{PRIVACY_NOTE}</p>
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
