// "Ask Forge": a floating button bottom-right that opens the assistant chat. Replies stream
// in as plain text; "[<build id>]" in a reply becomes a small chip that opens that build.
// The conversation is kept in sessionStorage; open/closed is remembered in localStorage.

import { clockTime } from "../shared.jsx";
import { Fragment, useEffect, useRef, useState } from "react";
import { Bot, ExternalLink, RotateCcw, Send, X } from "lucide-react";
import { api } from "../api.js";
import { openAgent as openBuild } from "../router.js";
import { displayName } from "../build/Header.jsx";

const STORAGE_KEY = "forge.assistant.messages";
const SUGGESTIONS = [
  "What needs my attention?",
  "How much have I spent this month?",
  "Which of my agents do I use most?",
];
const BUILD_REF = /\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/gi;

function loadMessages() {
  try {
    return (JSON.parse(sessionStorage.getItem(STORAGE_KEY)) ?? []).filter((m) => m.content || !m.streaming);
  } catch {
    return [];
  }
}


// Plain text with line breaks kept (CSS pre-wrap); build references become chips.
function ReplyText({ text, builds }) {
  const parts = text.split(BUILD_REF);
  return parts.map((part, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>;
    const id = part.toLowerCase();
    const build = builds?.find((b) => b.run_id === id);
    return (
      <button key={i} className="build-ref" onClick={() => openBuild(id)} title={build ? displayName(build) : "Open"}>
        <ExternalLink aria-hidden="true" />open
      </button>
    );
  });
}

export default function AssistantPanel({ open, onToggle, builds }) {
  const [messages, setMessages] = useState(loadMessages);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const scrollRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages.filter((m) => !m.streaming)));
  }, [messages]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, status, open]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKey = (e) => e.key === "Escape" && onToggle();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // Updates the reply being written (always the last message).
  const patchLast = (fn) => setMessages((m) => [...m.slice(0, -1), fn(m[m.length - 1])]);

  const send = async (text) => {
    const content = text.trim();
    if (!content || busy) return;
    const next = [...messages, { role: "user", content, at: new Date().toISOString() }];
    // Failed replies stay on screen but are not sent back to the model.
    const history = next.filter((m) => !m.error && m.content).map(({ role, content: c }) => ({ role, content: c }));
    setMessages([...next, { role: "assistant", content: "", streaming: true, at: new Date().toISOString() }]);
    setDraft("");
    setBusy(true);
    setStatus("");
    let received = "";
    try {
      await api.assistantStream(history, {
        onDelta: (chunk) => {
          received += chunk;
          patchLast((m) => ({ ...m, content: m.content + chunk }));
        },
        onStatus: setStatus,
      });
      patchLast((m) => ({ ...m, streaming: false, at: new Date().toISOString() }));
    } catch (e) {
      if (!received) {
        // The stream never got going: fall back to the plain request.
        try {
          const { reply } = await api.assistant(history);
          patchLast((m) => ({ ...m, content: reply, streaming: false, at: new Date().toISOString() }));
        } catch (e2) {
          patchLast((m) => ({ ...m, content: `Sorry, I couldn't answer that: ${e2.message}`, error: true, streaming: false }));
        }
      } else {
        patchLast((m) => ({ ...m, content: `${m.content}\n\n(The reply was cut off: ${e.message})`, streaming: false }));
      }
    }
    setBusy(false);
    setStatus("");
  };

  if (!open) {
    return (
      <button className="ask-fab" onClick={onToggle} aria-label="Ask Forge">
        <Bot aria-hidden="true" /><span>Ask Forge</span><span className="status-dot ok" />
      </button>
    );
  }

  return (
    <aside className="assistant-pop card" aria-label="Forge Assistant">
      <header className="chat-head">
        <span className="chat-avatar"><Bot aria-hidden="true" /></span>
        <div className="chat-title">
          <strong>Forge Assistant</strong>
          <span className="tiny online"><span className="status-dot ok" />Online</span>
        </div>
        {messages.length > 0 && (
          <button className="icon-btn" onClick={() => setMessages([])} disabled={busy} title="Start over" aria-label="Clear conversation">
            <RotateCcw />
          </button>
        )}
        <button className="icon-btn" onClick={onToggle} title="Close" aria-label="Close assistant"><X /></button>
      </header>

      <div className="chat-scroll" ref={scrollRef} aria-live="polite">
        {messages.length === 0 && (
          <div className="chat-empty">
            <div className="bubble assistant">
              Hi! I can see your builds, agents and spending. Ask me what needs your attention, why a build stopped,
              or what to build next.
            </div>
            <div className="suggestions">
              {SUGGESTIONS.map((s) => <button key={s} className="suggestion" onClick={() => send(s)}>{s}</button>)}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            {m.streaming && !m.content ? (
              <div className="bubble assistant typing" aria-label="Forge is typing"><i /><i /><i /></div>
            ) : (
              <div className={`bubble ${m.role} ${m.error ? "error" : ""}`}>
                {m.role === "assistant" ? <ReplyText text={m.content} builds={builds} /> : m.content}
                {m.streaming && <span className="caret" aria-hidden="true" />}
              </div>
            )}
            {m.streaming
              ? status && <span className="tiny muted chat-status">{status}</span>
              : <span className="tiny faint">{clockTime(m.at)}</span>}
          </div>
        ))}
      </div>

      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(draft); }}>
        <input ref={inputRef} value={draft} onChange={(e) => setDraft(e.target.value)}
               placeholder="Ask anything..." aria-label="Message the assistant" />
        <button type="submit" className="send" disabled={busy || !draft.trim()} aria-label="Send"><Send /></button>
      </form>
    </aside>
  );
}
