// "How it works": the questions (when it has some), the plan, the workflow shape, what you
// told it, what it already knew, and the sites it can reach.

import { useState } from "react";
import { Bot, ChevronDown, GitBranch } from "lucide-react";
import Answer from "../Answer.jsx";
import { Match } from "../Knowledge.jsx";
import { Clarifications, QuestionsCard } from "../Questions.jsx";
import WorkflowGraph, { workflowSteps } from "../WorkflowGraph.jsx";

// "Purpose: …" becomes the lead sentence; the rest is the full plan.
function splitPlan(scope = "") {
  const lines = scope.trim().split("\n");
  const i = lines.findIndex((l) => /^\W*purpose\W*:/i.test(l.replace(/\*\*/g, "")));
  if (i < 0) return { lead: null, rest: scope.trim() };
  const lead = lines[i].replace(/\*\*/g, "").replace(/^\W*purpose\W*:\s*/i, "").trim();
  return { lead, rest: [...lines.slice(0, i), ...lines.slice(i + 1)].join("\n").trim() };
}

function Section({ title, children }) {
  return (
    <section className="how-section">
      <h4>{title}</h4>
      {children}
    </section>
  );
}

function Shape({ sandbox }) {
  if (!sandbox?.kind) return null;
  if (sandbox.kind !== "workflow") return <div className="shape-label"><Bot aria-hidden="true" />Single agent</div>;
  const n = workflowSteps(sandbox.graph).length;
  return (
    <div className="shape">
      <div className="shape-label"><GitBranch aria-hidden="true" />Workflow · {n} step{n === 1 ? "" : "s"}</div>
      <WorkflowGraph graph={sandbox.graph} />
    </div>
  );
}

function Plan({ scope, building }) {
  const [open, setOpen] = useState(false);
  if (!scope) return <p className="muted small">{building ? "It's still planning." : "No plan was saved for this build."}</p>;
  const { lead, rest } = splitPlan(scope);
  return (
    <>
      {lead && <p className="plan-lead">{lead}</p>}
      {rest && (lead ? (
        <>
          <button className="link show-more" onClick={() => setOpen(!open)} aria-expanded={open}>
            <ChevronDown className={open ? "flip" : ""} />{open ? "Hide full plan" : "Full plan"}
          </button>
          {open && <Answer text={rest} className="plain" />}
        </>
      ) : <Answer text={rest} className="plain" />)}
    </>
  );
}

function Sites({ reachable, outcome }) {
  const fromCode = reachable?.from_code ?? [];
  return (
    <>
      {fromCode.length
        ? <div className="site-chips">{fromCode.map((h) => <code key={h} className="site-chip" title={reachable.from_code_registered?.includes(h) ? "Shared with your other agents" : "Allowed for this agent"}>{h}</code>)}</div>
        : <p className="muted small">It doesn't use any websites of its own.</p>}
      <p className="faint small">
        Everything else is blocked.
        {reachable?.defaults?.length > 0 && ` Always allowed: ${reachable.defaults.join(", ")}.`}
        {reachable?.registered?.length > 0 && ` Plus ${reachable.registered.length} site${reachable.registered.length === 1 ? "" : "s"} your approved agents proved.`}
      </p>
      {outcome?.added?.length > 0 && <p className="small">Your other agents can now use: {outcome.added.join(", ")}.</p>}
      {outcome && !outcome.added?.length && outcome.reason && <p className="faint small">Nothing new to share: {outcome.reason}</p>}
    </>
  );
}

export default function HowTab({ runId, run, onOpenBuild }) {
  const asking = run.waiting_for === "answers" && run.questions?.length > 0;
  return (
    <div className="how-tab">
      {asking && <QuestionsCard key={runId} runId={runId} questions={run.questions} />}
      <Section title="What it does">
        <Plan scope={run.scope} building={run.status === "running"} />
      </Section>
      {run.sandbox?.kind && <Section title="Shape"><Shape sandbox={run.sandbox} /></Section>}
      {run.clarifications?.length > 0 && <Section title="What you told it"><Clarifications items={run.clarifications} defaultOpen /></Section>}
      {run.known_matches != null && (
        <Section title="What it already knew">
          {run.known_matches.length
            ? run.known_matches.map((m, i) => <Match key={i} m={m} onOpenBuild={onOpenBuild} />)
            : <p className="muted small">Nothing relevant yet. Once it's approved after a successful run, what it uses is remembered for future builds.</p>}
        </Section>
      )}
      {(run.reachable_sites || run.registry_outcome) && (
        <Section title="Websites it can reach"><Sites reachable={run.reachable_sites} outcome={run.registry_outcome} /></Section>
      )}
    </div>
  );
}
