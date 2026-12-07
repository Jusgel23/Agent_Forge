// Starting a build: the big input box (also used on Home) and the full Build page.

import { useEffect, useRef, useState } from "react";
import { BookOpen, Brain, Code2, Eye, FlaskConical, Lock, Paperclip, Sparkles, UserCheck } from "lucide-react";
import { api } from "./api.js";
import { useCanEdit } from "./auth.jsx";
import { ACCEPT, AttachButton, FileList, PRIVACY_NOTE, useAttachments } from "./Files.jsx";
import Templates from "./Templates.jsx";
import { IconChip, PageHeader } from "./ui.jsx";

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

// "csv,.xlsx" -> "a CSV or XLSX file"
function filesLabel(accepts = "") {
  const kinds = accepts.split(",").map((a) => a.replace(".", "").trim().toUpperCase()).filter(Boolean);
  if (!kinds.length) return "Attach your files";
  return `Attach a ${kinds.length > 1 ? `${kinds.slice(0, -1).join(", ")} or ${kinds[kinds.length - 1]}` : kinds[0]} file`;
}

// Viewers can use agents but not build them.
function ViewerNote() {
  return (
    <div className="build-box viewer-note">
      <p className="calm-banner"><Eye aria-hidden="true" />You can use the agents here, but your role can't build new ones. Ask an admin if you need to.</p>
    </div>
  );
}

export function BuildBox(props) {
  return useCanEdit() ? <BuildBoxInner {...props} /> : <ViewerNote />;
}

function BuildBoxInner({ onStarted, autoFocus = false, compact = false }) {
  const [description, setDescription] = useState("");
  const [template, setTemplate] = useState(null);
  const textRef = useRef(null);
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
    : [];
  // A template fills the box with a broad sentence that has [blanks]; the first blank is
  // selected so you type over it, and Tab jumps to the next one. One that needs files points at Attach.
  const selectBlank = (el, from = 0) => {
    const match = /\[[^\]]*\]/.exec(el.value.slice(from));
    if (!match) return false;
    el.setSelectionRange(from + match.index, from + match.index + match[0].length);
    return true;
  };
  const pick = (t) => {
    setDescription(t.prompt);
    setTemplate(t);
    requestAnimationFrame(() => {
      const el = textRef.current;
      if (!el) return;
      el.focus();
      if (!selectBlank(el)) el.setSelectionRange(t.prompt.length, t.prompt.length);
    });
  };
  const onBlankTab = (e) => {
    if (e.key !== "Tab" || e.shiftKey || !/\[[^\]]*\]/.test(e.currentTarget.value)) return false;
    const el = e.currentTarget;
    if (selectBlank(el, el.selectionEnd) || selectBlank(el, 0)) {
      e.preventDefault();
      return true;
    }
    return false;
  };
  const needFiles = template?.needs_files && !attachments.items.some((it) => it.status !== "error");

  return (
    <div className="build-box">
      <div className={`hero-input ${dragging ? "dragging" : ""}`} {...drag}>
        <textarea ref={textRef} rows={compact ? 2 : 3} value={description} autoFocus={autoFocus}
                  onChange={(e) => { setDescription(e.target.value); if (!e.target.value.trim()) setTemplate(null); }}
                  onKeyDown={(e) => { if (onBlankTab(e)) return; if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && ready) start(); }}
                  placeholder={attachments.items.length ? "What should it do with these files?" : "An agent that…"}
                  aria-label="Describe the agent you want" />
        <FileList items={attachments.items} onRemove={attachments.remove} />
        <div className="hero-input-bar">
          <AttachButton onFiles={attachments.add} disabled={busy} accept={needFiles ? template.accepts || ACCEPT : ACCEPT}
                        highlight={needFiles ? filesLabel(template.accepts) : null} />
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
      <Templates onPick={pick} active={template?.id} collapsed={compact} />
    </div>
  );
}

export default function NewBuild({ onStarted }) {
  return (
    <section className="page new-build">
      <PageHeader title="Describe it. Forge it."
                  subtitle="Tell Agent Forge what you need. It builds the agent, tests it, then lets you try it before you say it's done. The first version usually takes about a minute." />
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
