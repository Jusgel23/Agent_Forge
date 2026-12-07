// The agent page's sticky header: the name (click to rename), status, a muted meta line,
// ONE primary action that follows the agent's state, and a single ⋯ menu for the rest.

import { useEffect, useRef, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  Check, Copy, Download, FileText, LayoutPanelTop, Loader2, MessageCircleQuestion, MessageSquare, MessageSquarePlus, MoreHorizontal,
  Pencil, RotateCcw, ScrollText, Send, Settings2, Share, Trash2, Wand2,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { agentHref, openAgent } from "../router.js";
import { StatusBadge, duration } from "../shared.jsx";
import { BuildChip, money, needsFixing } from "../ui.jsx";
import { currentStep, stepLabel } from "./steps.jsx";
import { DeleteAgentDialog, dataChanged } from "./Danger.jsx";
import SettingsDialog, { ModelChip } from "./AgentSettings.jsx";
import { TestBadge } from "./tests.jsx";
import { useCanEdit } from "../auth.jsx";
import PublishDialog from "./Publish.jsx";
import DeliverDialog from "./Deliver.jsx";

// The title to show for an agent or build: the server's display_name (a generated name, or a
// tidy title made from the request). The fallback tidies the request the same way.
export function displayName(run) {
  if (run.display_name) return run.display_name;
  if (run.name) return run.name;
  const text = (run.description ?? "").trim().replace(/^(an?\s+)?(agent|bot)\s+(that|which|to)\s+/i, "").replace(/^\w/, (c) => c.toUpperCase());
  return text.length > 50 ? `${text.slice(0, 49).trimEnd()}…` : text || "Untitled agent";
}

// Retry a failed or interrupted build; an old interrupted build with nothing saved (409)
// can only be built again from its description and files.
export function useRetry(run) {
  const [busy, setBusy] = useState(false);
  const [nothingSaved, setNothingSaved] = useState(false);
  const retry = async () => {
    setBusy(true);
    try {
      await api.retryRun(run.run_id);
      toast.success("Trying again from where it stopped.");
    } catch (e) {
      if (e.status === 409 && run.status === "interrupted") {
        setNothingSaved(true);
        toast.message("This build is too old to resume. Use “Build it again” to start fresh.");
      } else toast.error(e.message);
    }
    setBusy(false);
  };
  const rebuild = async () => {
    setBusy(true);
    try {
      const { run_id } = await api.startRun(run.description, (run.files ?? []).map((f) => f.file_id));
      openAgent(run_id);
    } catch (e) {
      toast.error(e.message);
      setBusy(false);
    }
  };
  return { retry, rebuild, busy, nothingSaved };
}

// The name, with inline rename: click it (or the pencil), Enter saves, Escape cancels.
function Name({ run, onRenamed }) {
  const canEdit = useCanEdit();
  const name = displayName(run);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(name);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);
  const saving = useRef(false);
  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const start = () => {
    if (!canEdit) return;
    setText(name);
    setEditing(true);
  };
  const save = async () => {
    const next = text.trim();
    if (!next || next === name) return setEditing(false);
    setBusy(true);
    saving.current = true;
    try {
      const res = await api.renameRun(run.run_id, next);
      onRenamed?.(res.name ?? next);
      toast.success(`Renamed to “${res.name ?? next}”`);
      dataChanged();
      setEditing(false);
    } catch (e) {
      toast.error(e.message);
      inputRef.current?.focus();
    }
    saving.current = false;
    setBusy(false);
  };

  if (editing) {
    return (
      <input ref={inputRef} className="build-name-input" value={text} readOnly={busy} maxLength={80} aria-label="Agent name"
             onChange={(e) => setText(e.target.value)} onBlur={() => !saving.current && setEditing(false)}
             onKeyDown={(e) => {
               if (e.key === "Enter") { e.preventDefault(); save(); }
               if (e.key === "Escape") { e.preventDefault(); setEditing(false); }
             }} />
    );
  }
  return (
    <>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          {canEdit
            ? <h1 className="build-name clamp-1 renameable" tabIndex={0} role="button" aria-label={`${name}. Click to rename`}
                  onClick={start} onKeyDown={(e) => (e.key === "Enter" || e.key === "F2") && start()}>{name}</h1>
            : <h1 className="build-name clamp-1" tabIndex={0}>{name}</h1>}
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="tooltip" sideOffset={6} collisionPadding={12}>
            <span className="faint">You asked for:</span> {run.description}<Tooltip.Arrow className="tooltip-arrow" />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
      {canEdit && <button className="icon-btn rename-btn" onClick={start} aria-label="Rename" title="Rename"><Pencil /></button>}
    </>
  );
}

function Primary({ run, onAnswer, onAskChanges, retry }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const step = currentStep(run.steps);

  if (run.waiting_for === "answers" || run.status === "awaiting_answers") {
    return <button className="primary" onClick={onAnswer}><MessageCircleQuestion />Answer questions</button>;
  }
  if (run.status === "running") {
    return <button className="primary" disabled><Loader2 className="spin" />{step ? `${stepLabel(step.node)}…` : "Building…"}</button>;
  }
  if (needsFixing(run.status)) {
    return retry.nothingSaved
      ? <button className="primary" disabled={retry.busy} onClick={retry.rebuild}><RotateCcw />{retry.busy ? "Starting…" : "Build it again"}</button>
      : <button className="primary" disabled={retry.busy} onClick={retry.retry}><RotateCcw />{retry.busy ? "Retrying…" : "Try again"}</button>;
  }
  if (run.status === "approved") {
    return <button onClick={() => onAskChanges()}><MessageSquare />Ask for changes</button>;
  }
  if (run.waiting_for_feedback) {
    const crashed = run.execution?.state === "done" && run.execution.exit_code !== 0 && run.execution.revision === run.revision;
    const approve = async () => {
      if (crashed && !confirm) return setConfirm(true);
      setBusy(true);
      try {
        await api.sendFeedback(run.run_id, true, "");
        toast.success(`Approved ${displayName(run)}. It's now in My agents.`);
        dataChanged();
      } catch (e) {
        toast.error(e.message);
      }
      setBusy(false);
      setConfirm(false);
    };
    return (
      <>
        <button onClick={() => onAskChanges()} disabled={busy}><MessageSquare />Ask for changes</button>
        <button className={`primary ${confirm ? "warn" : ""}`} disabled={busy} onClick={approve}>
          <Check />{confirm ? "Last try crashed. Approve anyway?" : busy ? "Approving…" : "Approve"}
        </button>
      </>
    );
  }
  return null;
}

// The one ⋯ menu: how it's shown (approved agents), settings, publish, deliver, logs,
// download, and delete.
function MoreMenu({ run, chat, onMode, onLogs, retry, onSettings }) {
  const canEdit = useCanEdit();
  const [deleting, setDeleting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [delivering, setDelivering] = useState(false);
  const approved = run.status === "approved";
  const mode = run.agent?.mode;
  const copy = () => {
    navigator.clipboard.writeText(run.code ?? "");
    toast.success("Code copied");
  };
  return (
    <>
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button className="icon-btn more-btn" aria-label="More actions"><MoreHorizontal /></button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align="end" sideOffset={6}>
          {approved && (
            <>
              {mode === "report"
                ? <DropdownMenu.Item className="menu-item edit-only" onSelect={() => onMode("ask")}><MessageSquare />Show as chat</DropdownMenu.Item>
                : <DropdownMenu.Item className="menu-item edit-only" onSelect={() => onMode("report")}><LayoutPanelTop />Show as report card</DropdownMenu.Item>}
              {run.agent?.mode_source === "you" && (
                <DropdownMenu.Item className="menu-item edit-only" onSelect={() => onMode("auto")}><Wand2 />Let the plan decide</DropdownMenu.Item>
              )}
              {mode !== "report" && <DropdownMenu.Item className="menu-item" onSelect={chat.startNew}><MessageSquarePlus />New conversation</DropdownMenu.Item>}
              <DropdownMenu.Separator className="menu-sep" />
            </>
          )}
          {needsFixing(run.status) && (
            <DropdownMenu.Item className="menu-item edit-only" onSelect={retry.nothingSaved ? retry.rebuild : retry.retry}>
              <RotateCcw />{retry.nothingSaved ? "Build it again" : "Try again"}
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item className="menu-item edit-only" onSelect={onSettings}><Settings2 />Settings…</DropdownMenu.Item>
          {canEdit && run.code && (
            <>
              {approved ? (
                <DropdownMenu.Item className="menu-item edit-only" onSelect={() => setPublishing(true)}><Share />Publish…</DropdownMenu.Item>
              ) : (
                <Tooltip.Root>
                  <Tooltip.Trigger asChild>
                    <DropdownMenu.Item className="menu-item edit-only" disabled aria-label="Publish (approve it first)"><Share />Publish…</DropdownMenu.Item>
                  </Tooltip.Trigger>
                  <Tooltip.Portal>
                    <Tooltip.Content className="tooltip" side="left" sideOffset={8}>Approve it first<Tooltip.Arrow className="tooltip-arrow" /></Tooltip.Content>
                  </Tooltip.Portal>
                </Tooltip.Root>
              )}
              <DropdownMenu.Item className="menu-item edit-only" onSelect={() => setDelivering(true)}><Send />Deliver results…</DropdownMenu.Item>
            </>
          )}
          <DropdownMenu.Item className="menu-item" onSelect={onLogs}><ScrollText />View logs</DropdownMenu.Item>
          {run.code && (
            <>
              <DropdownMenu.Separator className="menu-sep" />
              <DropdownMenu.Item className="menu-item" asChild>
                <a href={api.exportUrl(run.run_id)}><Download />Download .zip</a>
              </DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" onSelect={copy}><Copy />Copy code</DropdownMenu.Item>
            </>
          )}
          <DropdownMenu.Separator className="menu-sep edit-only" />
          <DropdownMenu.Item className="menu-item menu-danger edit-only" onSelect={() => setDeleting(true)}>
            <Trash2 />{approved ? "Delete agent…" : "Delete build…"}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    <DeleteAgentDialog open={deleting} onOpenChange={setDeleting} runId={run.run_id} name={displayName(run)} isBuild={!approved} />
    {canEdit && <PublishDialog open={publishing} onOpenChange={setPublishing} runId={run.run_id} />}
    {canEdit && <DeliverDialog open={delivering} onOpenChange={setDelivering} runId={run.run_id} />}
    </>
  );
}

export default function Header({ run, retry, chat, extra, onAnswer, onAskChanges, onLogs, onData, onSettings, onMode, onRenamed, settingsOpen, setSettingsOpen }) {
  const canEdit = useCanEdit();
  const files = run.files ?? [];
  const step = run.status === "running" ? currentStep(run.steps) : null;
  return (
    <header className="build-header">
      <div className="build-header-row">
        <BuildChip description={run.description} />
        <div className="build-header-main">
          <div className="build-title-line">
            <Name run={run} onRenamed={onRenamed} />
            <StatusBadge status={run.status} />
          </div>
          <div className="build-meta-line">
            {files.length > 0 && (
              <button className="meta-file" onClick={onData} title={files.map((f) => f.filename).join(", ")}>
                <FileText />{files.length === 1 ? files[0].filename : `${files.length} files`}
              </button>
            )}
            <span>Version {run.revision}</span>
            <ModelChip model={run.agent?.model} onClick={canEdit ? () => setSettingsOpen(true) : undefined} />
            {run.cost_usd > 0 && (
              <span title={`Estimated. Building ${money(run.build_cost_usd ?? 0, 4)}, runs ${money(run.run_cost_usd ?? 0, 4)}`}>
                {money(run.cost_usd)}
              </span>
            )}
          </div>
        </div>
        <div className="build-actions">
          {run.code && <TestBadge runId={run.run_id} revision={run.revision} href={agentHref(run.run_id, "tests")} />}
          {canEdit && <Primary run={run} retry={retry} onAnswer={onAnswer} onAskChanges={onAskChanges} />}
          {extra}
          <MoreMenu run={run} chat={chat} onMode={onMode} retry={retry} onLogs={onLogs} onSettings={() => setSettingsOpen(true)} />
        </div>
      </div>
      {step && (
        <div className="build-progress" aria-live="polite">
          <span className="small">{stepLabel(step.node)}…<span className="faint"> {duration(step.started_at)}</span></span>
          <div className="progress indeterminate"><span /></div>
        </div>
      )}
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} runId={run.run_id} agent={run.agent} onSaved={onSettings} />
    </header>
  );
}
