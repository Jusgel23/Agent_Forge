// Details of one canvas node in a side sheet, with "Change this": plain-English feedback
// aimed at that part of the agent.

import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { MessageSquare, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { FilePreview } from "../Files.jsx";
import { agentHref, openAgent as openBuild } from "../router.js";
import { scheduleLabel } from "../app/schedule.js";
import { humanize } from "./buildGraph.js";

const KIND_TITLES = { trigger: "Trigger", agent: "Claude agent", tool: "Tool", site: "Website", file: "File", step: "Workflow step", output: "Output" };

// How the feedback names the part being changed.
function target(node) {
  const d = node.data.detail ?? {};
  switch (node.data.kind) {
    case "tool": return `In the tool ${d.tool.name} (${d.agent}): `;
    case "agent": return `In the agent ${d.agent.var}: `;
    case "step": return `In the workflow step ${d.step}: `;
    case "site": return `About the website ${d.host}: `;
    case "file": return `About the file ${d.file.filename}: `;
    case "trigger": return "About how it starts: ";
    default: return "About its output: ";
  }
}

function Code({ source }) {
  const [open, setOpen] = useState(false);
  if (!source) return null;
  return (
    <>
      <button className="link inline small" onClick={() => setOpen(!open)}>{open ? "Hide code" : "Show code"}</button>
      {open && <pre className="code sheet-code">{source}</pre>}
    </>
  );
}

function Body({ node, run, runId }) {
  const d = node.data.detail ?? {};
  switch (node.data.kind) {
    case "agent":
      return (
        <>
          <h5>Instructions</h5>
          <pre className="sheet-text">{d.agent.instructions || "(none)"}</pre>
          {d.agent.output?.fields?.length > 0 && (
            <><h5>Structured output · {d.agent.output.name}</h5><div className="chip-row">{d.agent.output.fields.map((f) => <code key={f} className="col-chip">{f}</code>)}</div></>
          )}
          <h5>Tools</h5>
          {d.agent.tools?.length ? <ul className="sheet-list">{d.agent.tools.map((t) => <li key={t.name}><code>{t.name}</code> {t.description}</li>)}</ul> : <p className="muted small">No tools.</p>}
        </>
      );
    case "tool":
      return (
        <>
          <p>{d.tool.description || "No description."}</p>
          <h5>Inputs</h5>
          {d.tool.params?.length ? <div className="chip-row">{d.tool.params.map((p) => <code key={p} className="col-chip">{p}</code>)}</div> : <p className="muted small">None.</p>}
          {d.tool.hosts?.length > 0 && <><h5>Websites</h5><div className="chip-row">{d.tool.hosts.map((h) => <code key={h} className="site-chip">{h}</code>)}</div></>}
          {d.tool.uses_files && <p className="small muted">Reads your attached files.</p>}
          <Code source={d.tool.source} />
        </>
      );
    case "site":
      return (
        <>
          <p><code>{d.host}</code></p>
          <p className="small muted">
            {d.isDefault ? "Always allowed for every agent." : "Allowed because this agent's code uses it. Once approved after a successful run, your other agents can use it too."}
          </p>
        </>
      );
    case "file": {
      const file = (run?.files ?? []).find((f) => f.file_id === d.file.file_id);
      return file?.profile ? <FilePreview profile={file.profile} /> : <p className="muted small">{d.file.filename}</p>;
    }
    case "trigger":
      if (d.routine) return <><p>Runs your saved questions each time you upload a new version of a file.</p><ol className="sheet-list">{d.routine.map((q, i) => <li key={i}>{q}</li>)}</ol></>;
      return (
        <>
          <p>{d.report ? "Runs when you press Refresh." : "Runs when you ask it something in the chat."}</p>
          {d.report && <p className="small">Automatic updates: <strong>{scheduleLabel(d.schedule).replace("Updates: ", "")}</strong>. <a href={agentHref(runId, "use")}>Change it in Use</a></p>}
        </>
      );
    case "step":
      return (
        <>
          {d.info?.agents?.length > 0 && <p className="small">Uses {d.info.agents.map(humanize).join(", ")}.</p>}
          {d.info?.hosts?.length > 0 && <div className="chip-row">{d.info.hosts.map((h) => <code key={h} className="site-chip">{h}</code>)}</div>}
          <Code source={d.info?.source} />
        </>
      );
    default:
      return <p>{d.report ? "The answer appears as a report card on its app page." : "The answer appears in the chat."}</p>;
  }
}

export default function NodeSheet({ node, onClose, run, runId }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(""), [node?.id]);
  const canChange = run?.waiting_for_feedback || run?.status === "approved";

  const send = async () => {
    setBusy(true);
    try {
      await api.sendFeedback(runId, false, target(node) + text.trim());
      toast.success("Asked. It's building a new version.");
      onClose();
      openBuild(runId);
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };

  return (
    <Dialog.Root open={!!node} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="sheet-overlay" />
        <Dialog.Content className="sheet">
          {node && (
            <>
              <div className="sheet-head">
                <div>
                  <span className={`flow-kind kind-${node.data.kind}`}>{KIND_TITLES[node.data.kind]}</span>
                  <Dialog.Title className="sheet-title">{node.data.title}</Dialog.Title>
                </div>
                <Dialog.Close asChild><button className="icon-btn" aria-label="Close"><X /></button></Dialog.Close>
              </div>
              <Dialog.Description className="sr-only">Details of this part of the agent</Dialog.Description>
              <div className="sheet-body"><Body node={node} run={run} runId={runId} /></div>
              <div className="sheet-change edit-only">
                <h5>Change this</h5>
                {canChange ? (
                  <>
                    <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Say what should be different, in plain English" />
                    <button className="primary" disabled={busy || !text.trim()} onClick={send}><MessageSquare />{busy ? "Sending…" : "Ask for this change"}</button>
                  </>
                ) : <p className="muted small">You can ask for changes once this version is ready for review.</p>}
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
