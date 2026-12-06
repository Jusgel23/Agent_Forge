// The build page's sticky header: name and status, a muted meta line, ONE primary action
// that follows the build's state, and a ⋯ menu for the rest.

import { useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Tooltip from "@radix-ui/react-tooltip";
import { AppWindow, Check, Copy, Download, FileText, Loader2, MessageCircleQuestion, MessageSquare, MoreHorizontal, RotateCcw, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { openBuild } from "../router.js";
import { StatusBadge, duration } from "../shared.jsx";
import { BuildChip, money, needsFixing } from "../ui.jsx";
import { currentStep, stepLabel } from "./steps.jsx";

// "an agent that tells me the weather…" -> "Tells me the weather…" (50 chars)
export function displayName(run) {
  if (run.name) return run.name;
  const text = run.description.trim().replace(/^(an?\s+)?(agent|bot)\s+(that|which|to)\s+/i, "").replace(/^\w/, (c) => c.toUpperCase());
  return text.length > 50 ? `${text.slice(0, 49).trimEnd()}…` : text;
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
      openBuild(run_id);
    } catch (e) {
      toast.error(e.message);
      setBusy(false);
    }
  };
  return { retry, rebuild, busy, nothingSaved };
}

function Name({ run }) {
  const name = displayName(run);
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild><h2 className="build-name clamp-1" tabIndex={0}>{name}</h2></Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="tooltip" sideOffset={6} collisionPadding={12}>{run.description}<Tooltip.Arrow className="tooltip-arrow" /></Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function Primary({ run, onAnswer, onAskChanges, retry }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const step = currentStep(run.steps);

  if (run.waiting_for === "answers") {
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
    return (
      <>
        <a className="btn" href={`#/agents/${run.run_id}`}><AppWindow />Open agent</a>
        <button className="primary" onClick={() => onAskChanges()}><MessageSquare />Ask for changes</button>
      </>
    );
  }
  if (run.waiting_for_feedback) {
    const crashed = run.execution?.state === "done" && run.execution.exit_code !== 0 && run.execution.revision === run.revision;
    const approve = async () => {
      if (crashed && !confirm) return setConfirm(true);
      setBusy(true);
      try {
        await api.sendFeedback(run.run_id, true, "");
        toast.success("Approved. It's now in My agents.");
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

function MoreMenu({ run, onLogs, retry }) {
  const copy = () => {
    navigator.clipboard.writeText(run.code);
    toast.success("Code copied");
  };
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button className="icon-btn more-btn" aria-label="More actions"><MoreHorizontal /></button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align="end" sideOffset={6}>
          {run.code && (
            <>
              <DropdownMenu.Item className="menu-item" asChild>
                <a href={api.exportUrl(run.run_id)}><Download />Download .zip</a>
              </DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" onSelect={copy}><Copy />Copy code</DropdownMenu.Item>
            </>
          )}
          {needsFixing(run.status) && (
            <DropdownMenu.Item className="menu-item" onSelect={retry.nothingSaved ? retry.rebuild : retry.retry}>
              <RotateCcw />{retry.nothingSaved ? "Build it again" : "Try again"}
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item className="menu-item" onSelect={onLogs}><ScrollText />View logs</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export default function Header({ run, retry, onAnswer, onAskChanges, onLogs, onData }) {
  const files = run.files ?? [];
  const step = run.status === "running" ? currentStep(run.steps) : null;
  return (
    <header className="build-header">
      <div className="build-header-row">
        <BuildChip description={run.description} />
        <div className="build-header-main">
          <div className="build-title-line">
            <Name run={run} />
            <StatusBadge status={run.status} />
          </div>
          <div className="build-meta-line">
            {files.length > 0 && (
              <button className="meta-file" onClick={onData} title={files.map((f) => f.filename).join(", ")}>
                <FileText />{files.length === 1 ? files[0].filename : `${files.length} files`}
              </button>
            )}
            <span>version {run.revision}</span>
            {run.cost_usd > 0 && (
              <span title={`Estimated. Building ${money(run.build_cost_usd ?? 0, 4)}, test runs ${money(run.run_cost_usd ?? 0, 4)}`}>
                {money(run.cost_usd)}
              </span>
            )}
          </div>
        </div>
        <div className="build-actions">
          <Primary run={run} retry={retry} onAnswer={onAnswer} onAskChanges={onAskChanges} />
          <MoreMenu run={run} retry={retry} onLogs={onLogs} />
        </div>
      </div>
      {step && (
        <div className="build-progress" aria-live="polite">
          <span className="small">{stepLabel(step.node)}…<span className="faint"> {duration(step.started_at)}</span></span>
          <div className="progress indeterminate"><span /></div>
        </div>
      )}
    </header>
  );
}
