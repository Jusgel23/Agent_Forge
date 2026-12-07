// Chatting with a built agent: the message list (user bubbles, agent answer cards) and the
// composer. Replies take 15-25 s, so the conversation is polled while one is running.

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Copy, Loader2, Pin, PinOff, RotateCcw, Send, Sparkles, Square } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import Answer from "../Answer.jsx";
import { useCanEdit } from "../auth.jsx";
import LiveProgress, { stoppedByYou } from "../live.jsx";
import Outputs from "../Outputs.jsx";
import { cleanInputs, defaultInputs, describeInputs } from "../InputsForm.jsx";
import RunTrace from "../RunTrace.jsx";
import { duration } from "../shared.jsx";
import { money } from "../ui.jsx";
import AddToRoutine from "../build/AddToRoutine.jsx";
import { RateButtons } from "../build/Rating.jsx";
import { AddTestButton } from "../build/tests.jsx";
import { SettingsButton } from "../build/UseTab.jsx";

const GENERIC = ["What can you do?", "Give me a quick summary", "What should I look at first?"];

// The conversation: loads it, polls while a reply is running, and sends questions.
export function useChat(runId) {
  const [conversation, setConversation] = useState(null);
  const [data, setData] = useState(null);
  const convRef = useRef(null);
  convRef.current = conversation;

  const load = async (conv = convRef.current) => {
    try {
      const res = await api.chat(runId, conv);
      if (convRef.current != null && res.conversation !== convRef.current) return;   // a newer conversation started meanwhile
      convRef.current = res.conversation;
      setConversation(res.conversation);
      setData(res);
    } catch (e) {
      setData((d) => d ?? { messages: [], pinned: [], busy: false, error: e.message });
    }
  };

  useEffect(() => { load(null); }, [runId]);

  const running = !!data && (data.busy || data.messages.some((m) => m.status === "running"));
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => load(), 2000);
    return () => clearInterval(timer);
  }, [running, conversation]);

  const send = async (question, inputs) => {
    try {
      const res = await api.sendChat(runId, question, { inputs, conversation: convRef.current });
      convRef.current = res.conversation;
      setConversation(res.conversation);
      await load(res.conversation);
      return true;
    } catch (e) {
      toast.error(e.status === 409 ? "It's still answering your last question." : e.message);
      return false;
    }
  };

  const startNew = async () => {
    try {
      const { conversation: conv } = await api.newChat(runId);
      convRef.current = conv;
      setConversation(conv);
      setData({ conversation: conv, messages: [], pinned: data?.pinned ?? [], busy: false });
      toast.success("New conversation");
    } catch (e) {
      toast.error(e.message);
    }
  };

  const pin = async (message, pinned) => {
    try {
      await api.pinMessage(runId, message.id, pinned);
      toast.success(pinned ? "Pinned" : "Unpinned");
      load();
    } catch (e) {
      toast.error(e.message);
    }
  };

  return { conversation, data, running, send, startNew, pin, reload: load };
}

function UserBubble({ message, schema }) {
  const settings = describeInputs(schema, message.inputs);
  return (
    <div className="chat-row user">
      <div className="user-bubble">
        {message.content}
        {settings && <div className="bubble-settings">with {settings}</div>}
      </div>
    </div>
  );
}

function Thinking({ runId, since }) {
  return <LiveProgress runId={runId} label="Thinking…" since={since} variant="dots" className="thinking-line" />;
}

function AgentCard({ message, question, runId, steps, revision, onPin, onRetry, busy }) {
  const canEdit = useCanEdit();
  if (message.status === "running") return <div className="chat-row agent"><div className="agent-card"><Thinking runId={runId} since={message.created_at} /></div></div>;
  if (message.status === "failed") {
    return (
      <div className="chat-row agent">
        <div className="agent-card failed">
          {stoppedByYou(message.error)
            ? <p className="calm-error stopped"><Square />You stopped this answer.</p>
            : <p className="calm-error"><AlertTriangle />It couldn't answer that{message.error ? `: ${message.error}` : "."}</p>}
          {question && <button className="small-btn" disabled={busy} onClick={() => onRetry(question)}><RotateCcw />Try again</button>}
        </div>
      </div>
    );
  }
  const copy = () => {
    navigator.clipboard.writeText(message.content ?? "");
    toast.success("Copied");
  };
  return (
    <div className="chat-row agent" data-message={message.id}>
      <div className="agent-card">
        <Answer text={message.content} className="plain" />
        <Outputs outputs={message.outputs} />
        <div className="quiet-actions">
          <RateButtons runId={runId} source="chat" sourceId={message.id} question={question?.content}
                       answer={message.content} revision={message.revision ?? revision} />
          <button className="quiet-action" onClick={() => onPin(message, !message.pinned)}>
            {message.pinned ? <><PinOff />Unpin</> : <><Pin />Pin</>}
          </button>
          <button className="quiet-action" onClick={copy}><Copy />Copy</button>
          {canEdit && <AddToRoutine runId={runId} question={question?.content} steps={steps} />}
          {canEdit && <AddTestButton runId={runId} question={question?.content} />}
          <span className="quiet-meta">
            {message.duration_ms != null && duration(0, message.duration_ms)}
            {message.cost_usd != null && ` · ${money(message.cost_usd)}`}
          </span>
        </div>
        {message.trace?.length > 0 && <RunTrace trace={message.trace} costUsd={message.cost_usd} label="How it got this answer" defaultOpen={false} />}
      </div>
    </div>
  );
}

export function MessageList({ chat, run, runId, name, suggestions, onSuggest }) {
  const listRef = useRef(null);
  const atBottom = useRef(true);
  const messages = chat.data?.messages ?? [];
  const lastKey = messages.length ? `${messages.length}-${messages[messages.length - 1].status}` : "0";

  // Follow new messages, unless the user has scrolled up to read. A question you just sent
  // always brings you down to it.
  const prevCount = useRef(null);
  useEffect(() => {
    const first = prevCount.current == null;
    const grew = !first && messages.length > prevCount.current;
    prevCount.current = messages.length;
    if (first || grew || atBottom.current) {
      atBottom.current = true;
      listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: first ? "auto" : "smooth" });
    }
  }, [lastKey]);
  const onScroll = () => {
    const el = listRef.current;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  if (!chat.data) return <div className="chat-list"><span className="skeleton" style={{ height: 120 }} /></div>;
  if (!messages.length) {
    return (
      <div className="chat-list empty">
        <div className="chat-empty-state">
          <Sparkles aria-hidden="true" />
          <h3>{name}</h3>
          <p className="muted small">Ask it anything. It remembers the conversation, so you can follow up.</p>
          <div className="suggest-chips">
            {suggestions.map((s) => <button key={s} className="example" onClick={() => onSuggest(s)}>{s}</button>)}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="chat-list" ref={listRef} onScroll={onScroll}>
      {messages.map((m, i) => (m.role === "user"
        ? <UserBubble key={m.id} message={m} schema={run.sandbox?.inputs} />
        : <AgentCard key={m.id} message={m} question={[...messages.slice(0, i)].reverse().find((x) => x.role === "user")}
                     runId={runId} steps={run.routine_steps ?? []} revision={run.revision} busy={chat.running}
                     onPin={chat.pin} onRetry={(q) => chat.send(q, null)} />))}
    </div>
  );
}

export function suggestionsFor(run, examples) {
  const list = [...examples, ...(run.routine_steps ?? [])];
  return (list.length ? list : GENERIC).slice(0, 3);
}

export function Composer({ chat, run, draft, setDraft }) {
  const schema = run.sandbox?.inputs;
  const [inputs, setInputs] = useState(() => defaultInputs(schema));
  const [sending, setSending] = useState(false);
  const busy = chat.running || sending;
  const ref = useRef(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [draft]);

  const send = async () => {
    const q = draft.trim();
    if (!q || busy) return;
    setSending(true);
    // Only settings you changed are sent, so the agent's defaults apply otherwise.
    const defaults = defaultInputs(schema);
    const changed = Object.fromEntries(Object.entries(cleanInputs(schema, inputs)).filter(([k, v]) => String(v) !== String(defaults[k] ?? "")));
    const ok = await chat.send(q, Object.keys(changed).length ? changed : null);
    if (ok) setDraft("");
    setSending(false);
  };

  return (
    <div className="composer">
      <textarea ref={ref} rows={1} value={draft} onChange={(e) => setDraft(e.target.value)} disabled={busy}
                placeholder={busy ? "It's answering…" : "Ask your agent something…"} aria-label="Message your agent"
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
      <SettingsButton schema={schema} values={inputs} onChange={setInputs} disabled={busy} />
      <button className="primary composer-send" disabled={busy || !draft.trim()} onClick={send} aria-label="Send">
        {busy ? <Loader2 className="spin" /> : <Send />}
      </button>
    </div>
  );
}
