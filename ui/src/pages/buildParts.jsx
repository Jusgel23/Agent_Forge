// Build-shaped pieces used on several pages: the "needs your attention" row, the agent
// tile, the build card for the full list, and the hook that finds the sites each agent uses.

import { useEffect, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { CheckCircle2, ExternalLink, MessageCircleQuestion, MoreHorizontal, RotateCcw, Trash2, XCircle } from "lucide-react";
import { useCanEdit } from "../auth.jsx";
import { DeleteAgentDialog } from "../build/Danger.jsx";
import { api } from "../api.js";
import { openAgent } from "../router.js";
import { displayName } from "../build/Header.jsx";
import { duration, timeAgo, useTick } from "../shared.jsx";
import { BuildChip, STATUS, STEP_LABELS, money, needsFixing } from "../ui.jsx";

export const friendlyStep = (build) => STEP_LABELS[build.step] ?? build.step_label ?? "Getting started";

// The builds that want something from you, plus the ones building right now.
export function attentionGroups(builds = []) {
  return {
    building: builds.filter((b) => b.status === "running"),
    todo: builds.filter((b) => b.status === "awaiting_answers" || b.status === "awaiting_feedback" || needsFixing(b.status)),
  };
}

function testRuns(build) {
  if (!build.runs) return "Not tried yet";
  return `Tried ${build.runs} time${build.runs === 1 ? "" : "s"} in Try it${build.last_exit === 0 ? "" : " · last try failed"}`;
}

// A small ⋯ menu for a card or row: Open, and Delete (moves it to Recently deleted).
export function ItemMenu({ runId, name, isBuild = false, className = "icon-btn row-more", onDeleted }) {
  const canEdit = useCanEdit();
  const [deleting, setDeleting] = useState(false);
  const stop = (e) => e.stopPropagation();
  // Events from the menu and the dialog (portals) still bubble through React to the card, so
  // stop them here: a click inside must not also open the card.
  return (
    <span className="item-menu" onClick={stop} onKeyDown={stop}>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button className={className} aria-label={`More actions for ${name}`} title="More actions">
            <MoreHorizontal />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu" align="end" sideOffset={6}>
            <DropdownMenu.Item className="menu-item" onSelect={() => openAgent(runId)}><ExternalLink />Open</DropdownMenu.Item>
            {canEdit && (
              <>
                <DropdownMenu.Separator className="menu-sep" />
                <DropdownMenu.Item className="menu-item menu-danger" onSelect={() => setDeleting(true)}>
                  <Trash2 />{isBuild ? "Delete build…" : "Delete agent…"}
                </DropdownMenu.Item>
              </>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <DeleteAgentDialog open={deleting} onOpenChange={setDeleting} runId={runId} name={name} isBuild={isBuild} after={onDeleted ?? (() => {})} />
    </span>
  );
}

// One build waiting on you. On the Review page it also has a checkbox (`selected`) and may
// be flagged as a duplicate of another agent with the same name.
export function AttentionRow({ build, selected, onSelect, duplicate = false }) {
  const fixing = needsFixing(build.status);
  const asking = build.status === "awaiting_answers";
  const canEdit = useCanEdit();
  const name = displayName(build);
  const open = () => openAgent(build.run_id);
  return (
    <div className={`attention-row ${fixing ? "fixing" : asking ? "asking" : "review"} ${selected ? "selected" : ""}`}>
      {onSelect && canEdit && (
        <input type="checkbox" className="row-check" checked={!!selected} onChange={(e) => onSelect(e.target.checked)}
               aria-label={`Select ${name}`} />
      )}
      <BuildChip description={build.description} />
      <div className="attention-main">
        <div className="attention-title-line">
          <button className="attention-title clamp-1" onClick={open}>{name}</button>
          {duplicate && <span className="tag-dup" title="Another agent or build has the same name">Duplicate</span>}
        </div>
        {build.description && build.description !== name && <div className="attention-request faint clamp-1" title={build.description}>{build.description}</div>}
        <div className="attention-sentence">
          {fixing ? "This build stopped. Try again?" : asking ? "Has questions for you" : "Ready for you to review"}
          <span className="faint"> · {fixing || asking ? timeAgo(build.step_started_at || build.started_at) : testRuns(build)}</span>
        </div>
      </div>
      <button className="small-btn open-btn" onClick={open}>
        {fixing ? <><RotateCcw />Open</> : asking ? <><MessageCircleQuestion />Answer</> : "Open"}
      </button>
      <ItemMenu runId={build.run_id} name={name} isBuild />
    </div>
  );
}

export function BuildingRow({ build }) {
  useTick(true);
  return (
    <button className="attention-row building" onClick={() => openAgent(build.run_id)}>
      <BuildChip description={build.description} />
      <div className="attention-main">
        <span className="attention-title clamp-1" title={build.description}>{displayName(build)}</span>
        <div className="attention-sentence live tone-violet">
          <span className="dot" />{friendlyStep(build)}…
          {build.step_started_at && <span className="faint"> · {duration(build.step_started_at)}</span>}
        </div>
        <div className="progress indeterminate"><span /></div>
      </div>
    </button>
  );
}

// Full build list card (Under the hood > All builds).
export function BuildCard({ build }) {
  const running = build.status === "running";
  useTick(running);
  const meta = STATUS[build.status] ?? STATUS.interrupted;
  return (
    <button className={`build-card status-${build.status}`} onClick={() => openAgent(build.run_id)}>
      <div className="build-card-top">
        <BuildChip description={build.description} size="sm" />
        <span className="build-card-names">
          <span className="build-desc clamp-1">{displayName(build)}</span>
          <span className="faint tiny clamp-1" title={build.description}>{build.description}</span>
        </span>
      </div>
      <div className={`build-step tone-${meta.tone} ${running ? "live" : ""}`}>
        <span className="dot" />
        <span className="clamp-1">{running ? `${friendlyStep(build)}…` : meta.label}</span>
        {running && build.step_started_at && <span className="faint nowrap">{duration(build.step_started_at)}</span>}
      </div>
      {running && <div className="progress indeterminate"><span /></div>}
      <div className="build-meta tiny">
        <span>{timeAgo(build.started_at)}</span>
        {build.cost_usd > 0 && <span>{money(build.cost_usd)}</span>}
        {build.runs > 0 && (
          <span className={`last-run ${build.last_exit === 0 ? "ok" : "bad"}`}>
            {build.last_exit === 0 ? <CheckCircle2 /> : <XCircle />}{build.runs} test run{build.runs === 1 ? "" : "s"}
          </span>
        )}
      </div>
    </button>
  );
}

// run_id -> { files, mode }. Build lists don't include these, so each agent's details are
// fetched once per page load.
const infoCache = new Map();
export function useRunInfo(runId) {
  const [info, setInfo] = useState(() => infoCache.get(runId) ?? null);
  useEffect(() => {
    if (infoCache.has(runId)) return;
    api.getRun(runId).then((run) => {
      const next = { files: run.files ?? [], mode: run.agent?.mode ?? null };
      infoCache.set(runId, next);
      setInfo(next);
    }).catch(() => {});
  }, [runId]);
  return info;
}
