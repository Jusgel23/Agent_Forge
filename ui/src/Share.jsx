// The public share page (#/share/<token>): one agent, a minimal chat, no app shell and no
// sign-in. Report agents get a big "Get the latest" button plus an optional question.
// "?embed=1" drops the outer padding and the header so it fits an iframe.
// Each question waits for the whole answer (no live progress here).

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowUp, Link2Off, Loader2, RefreshCw } from "lucide-react";
import { api } from "./api.js";
import Answer from "./Answer.jsx";
import Outputs from "./Outputs.jsx";
import { purposeLine } from "./build/plan.js";
import { displayName } from "./build/Header.jsx";
import { duration, useTick } from "./shared.jsx";

function Thinking({ since }) {
  useTick(true);
  return (
    <div className="thinking-line share-thinking" role="status">
      <span className="thinking-dots" aria-hidden="true"><i /><i /><i /></span>
      Thinking… <span className="faint small">{duration(since)}</span>
    </div>
  );
}

function Message({ m }) {
  if (m.role === "user") {
    return <div className="chat-row user"><div className="user-bubble">{m.text}</div></div>;
  }
  if (m.pending) return <div className="chat-row agent"><div className="agent-card"><Thinking since={m.started} /></div></div>;
  if (!m.ok) {
    return (
      <div className="chat-row agent">
        <div className="agent-card failed"><p className="calm-error"><AlertTriangle />It couldn't answer that{m.error ? `: ${m.error}` : "."}</p></div>
      </div>
    );
  }
  return (
    <div className="chat-row agent">
      <div className="agent-card">
        <Answer text={m.answer} className="plain" />
        <Outputs outputs={m.outputs} />
        {m.duration_ms != null && <span className="faint tiny">{(m.duration_ms / 1000).toFixed(1)}s</span>}
      </div>
    </div>
  );
}

function Footer() {
  return <footer className="share-footer">Made with <a href="/" target="_blank" rel="noreferrer">Agent Forge</a></footer>;
}

export default function SharePage({ token, embed }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState("");
  const listRef = useRef(null);
  const busy = messages.some((m) => m.pending);

  useEffect(() => {
    document.documentElement.classList.toggle("share-embed", !!embed);
    return () => document.documentElement.classList.remove("share-embed");
  }, [embed]);
  // The tab shows the agent's name here; put the app's title back on the way out.
  useEffect(() => {
    const before = document.title;
    return () => { document.title = before; };
  }, []);

  useEffect(() => {
    api.share(token)
      .then((i) => { setInfo(i); document.title = displayName({ name: i.name, description: i.description ?? "" }) || "Agent"; })
      .catch((e) => { document.title = "Agent Forge"; setError(e.status === 404 ? "missing" : e.message); });
  }, [token]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [messages]);

  const ask = async (question) => {
    if (busy) return;
    const q = (question ?? "").trim();
    const id = Date.now();
    setMessages((ms) => [...ms, ...(q ? [{ id: `${id}u`, role: "user", text: q }] : []), { id, role: "agent", pending: true, started: new Date().toISOString() }]);
    setDraft("");
    let result;
    try {
      result = await api.askShare(token, q ? { question: q } : {});
    } catch (e) {
      result = { ok: false, error: e.status === 404 ? "this link isn't shared any more" : e.message };
    }
    setMessages((ms) => ms.map((m) => (m.id === id ? { id, role: "agent", ...result } : m)));
  };

  if (error) {
    return (
      <main className={`share-page ${embed ? "embed" : ""}`}>
        <div className="share-missing">
          {error === "missing" ? <Link2Off aria-hidden="true" /> : <AlertTriangle aria-hidden="true" />}
          <h1>{error === "missing" ? "This link isn't shared any more" : "Couldn't open this agent"}</h1>
          <p className="muted">{error === "missing" ? "Its owner may have turned sharing off, or the link is mistyped. Ask them for a new one." : error}</p>
        </div>
        <Footer />
      </main>
    );
  }
  if (!info) return <main className={`share-page ${embed ? "embed" : ""}`} aria-busy="true"><div className="share-card"><span className="skeleton" style={{ height: 240 }} /></div></main>;

  const name = displayName({ name: info.name, description: info.description ?? "" }) || "Agent";
  const purpose = purposeLine(info.scope) || info.description;
  const report = info.mode === "report";

  return (
    <main className={`share-page ${embed ? "embed" : ""}`}>
      <div className="share-card">
        {!embed && (
          <header className="share-head">
            <h1>{name}</h1>
            {purpose && <p className="muted">{purpose}</p>}
          </header>
        )}
        <div className="share-list" ref={listRef} aria-live="polite">
          {!messages.length && (
            <div className="share-empty">
              {embed && <h2>{name}</h2>}
              {report ? (
                <>
                  <p className="muted small">{embed && purpose ? purpose : "Get its latest report."}</p>
                  <button className="primary big" disabled={busy} onClick={() => ask("")}><RefreshCw />Get the latest</button>
                </>
              ) : <p className="muted small">{embed && purpose ? purpose : "Ask it anything."}</p>}
            </div>
          )}
          {messages.map((m) => <Message key={m.id} m={m} />)}
        </div>
        {report && messages.length > 0 && (
          <div className="share-again">
            <button className="small-btn" disabled={busy} onClick={() => ask("")}><RefreshCw />Get the latest</button>
          </div>
        )}
        <form className="composer share-composer" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) ask(draft); }}>
          <textarea rows={1} value={draft} onChange={(e) => setDraft(e.target.value)} disabled={busy}
                    placeholder={busy ? "It's answering…" : report ? "Or ask a question (optional)…" : "Ask something…"}
                    aria-label="Message the agent"
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (draft.trim()) ask(draft); } }} />
          <button className="primary composer-send" type="submit" disabled={busy || !draft.trim()} aria-label="Send">
            {busy ? <Loader2 className="spin" /> : <ArrowUp />}
          </button>
        </form>
      </div>
      <Footer />
    </main>
  );
}
