// "Ask for changes": a small dialog with the feedback box. Sending starts a new version.

import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { MessageSquare, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";

export default function FeedbackDialog({ open, onOpenChange, runId, initialText = "", reopen = false }) {
  const [text, setText] = useState(initialText);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (open) {
      setText(initialText);
      setError(null);
    }
  }, [open, initialText]);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.sendFeedback(runId, false, text.trim());
      toast.success("Sent. It's building a new version.");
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
        <Dialog.Content className="dialog">
          <div className="dialog-head">
            <Dialog.Title>Ask for changes</Dialog.Title>
            <Dialog.Close asChild><button className="icon-btn" aria-label="Close"><X /></button></Dialog.Close>
          </div>
          <Dialog.Description className="muted small">
            {reopen ? "This agent is done, but you can still change it. " : ""}
            Say what should change and Agent Forge builds a new version. Specific works best (“also give the wind speed”).
          </Dialog.Description>
          <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="What should change?" autoFocus
                    onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && text.trim() && !busy && send()} />
          {error && <p className="error small">{error}</p>}
          <div className="dialog-actions">
            <Dialog.Close asChild><button>Cancel</button></Dialog.Close>
            <button className="primary" disabled={busy || !text.trim()} onClick={send}>
              <MessageSquare />{busy ? "Sending…" : "Send"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
