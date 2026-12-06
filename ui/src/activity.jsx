// Activity events from /api/dashboard, shown two ways: as short plain sentences (noisy
// internal steps skipped), or as the raw log lines for the technical view.

import {
  AlertTriangle, BadgeCheck, Box, Brain, CheckCircle2, GitCommitHorizontal, Hourglass, MessageSquare,
  MessageCircleQuestion, Play, Share2, Sparkles, Wrench, XCircle,
} from "lucide-react";
import { openBuild } from "./router.js";
import { timeAgo } from "./shared.jsx";
import { IconChip } from "./ui.jsx";

export const ACTIVITY_KIND = {
  run: { icon: Play, tone: "teal", label: "Run" },
  step: { icon: GitCommitHorizontal, tone: "violet", label: "Step" },
  tool: { icon: Wrench, tone: "blue", label: "Tool" },
  sandbox: { icon: Box, tone: "magenta", label: "Sandbox" },
  feedback: { icon: MessageSquare, tone: "green", label: "Feedback" },
  error: { icon: AlertTriangle, tone: "red", label: "Error" },
};

export const kindOf = (kind) => ACTIVITY_KIND[kind] ?? ACTIVITY_KIND.step;

const short = (text = "", n = 60) => (text.length > n ? `${text.slice(0, n).trimEnd()}…` : text);

// A plain sentence for an event, or null for internal noise.
export function describe(item) {
  const s = item.summary ?? "";
  const build = `“${short(item.build)}”`;
  switch (item.kind) {
    case "feedback":
      return s.trim().toUpperCase() === "APPROVED"
        ? { icon: BadgeCheck, tone: "green", text: `You approved ${build}` }
        : { icon: MessageSquare, tone: "violet", text: `You asked for changes to ${build}` };
    case "tool":
      if (/egress_registry/.test(s)) return { icon: Share2, tone: "teal", text: "Saved its sites for other agents", sub: item.build };
      if (/knowledge_graph/.test(s)) return { icon: Brain, tone: "teal", text: `Learned what ${build} uses` };
      return null;
    case "sandbox": {
      const ok = /^exit 0\b/.test(s);
      if (/run main\(\)/.test(s)) return ok
        ? { icon: CheckCircle2, tone: "green", text: "Test run succeeded", sub: item.build }
        : { icon: XCircle, tone: "red", text: "Test run failed", sub: item.build };
      if (/\bask\b/.test(s)) return ok
        ? { icon: CheckCircle2, tone: "green", text: "Answered a test question", sub: item.build }
        : { icon: XCircle, tone: "red", text: "A test question failed", sub: item.build };
      return null;   // automatic code checks
    }
    case "step":
      if (/human_review waiting_for_feedback/.test(s)) return { icon: Hourglass, tone: "amber", text: "Waiting for your review", sub: item.build };
      if (/failed/.test(s)) return { icon: XCircle, tone: "red", text: `A step stopped in ${build}` };
      return null;
    case "run": {
      const status = s.split(":")[0];
      if (status === "running") return { icon: Sparkles, tone: "violet", text: `Started building ${build}` };
      if (status === "awaiting_answers") return { icon: MessageCircleQuestion, tone: "magenta", text: `${build} has questions for you` };
      if (status === "awaiting_feedback") return { icon: Hourglass, tone: "amber", text: `${build} is ready for review` };
      if (status === "approved") return { icon: BadgeCheck, tone: "green", text: `${build} is done` };
      if (status === "failed" || status === "interrupted") return { icon: XCircle, tone: "red", text: `${build} needs fixing` };
      return null;
    }
    case "error":
      return { icon: AlertTriangle, tone: "red", text: `Something went wrong in ${build}` };
    default:
      return null;
  }
}

export function friendlyItems(items) {
  return items.map((item) => ({ item, d: describe(item) })).filter((x) => x.d);
}

// Plain-language feed with icon chips.
export function FriendlyFeed({ items, limit }) {
  const rows = friendlyItems(items).slice(0, limit);
  if (!rows.length) return <p className="muted small">Nothing has happened yet.</p>;
  return (
    <div className="friendly-feed">
      {rows.map(({ item, d }, i) => (
        <button key={`${item.at}-${i}`} className="activity-row" onClick={() => item.run_id && openBuild(item.run_id)}>
          <IconChip icon={d.icon} tone={d.tone} size="sm" />
          <span className="activity-text">
            <span className="clamp-2">{d.text}</span>
            {d.sub && <span className="faint tiny clamp-1">{d.sub}</span>}
          </span>
          <span className="faint tiny nowrap">{timeAgo(item.at)}</span>
        </button>
      ))}
    </div>
  );
}

// The raw log lines on a vertical timeline (technical view).
export function Timeline({ items }) {
  return (
    <ol className="timeline">
      {items.map((item, i) => {
        const k = kindOf(item.kind);
        return (
          <li key={`${item.at}-${i}`} className={`tl-item tone-${k.tone}`}>
            <span className="tl-dot" />
            <button className="tl-body" onClick={() => item.run_id && openBuild(item.run_id)}>
              <span className="tl-top">
                <span className="tl-kind">{k.label}</span>
                <span className="tl-summary clamp-1">{item.summary}</span>
                <span className="faint tiny nowrap">{timeAgo(item.at)}</span>
              </span>
              {item.build && <span className="muted small clamp-1">{item.build}</span>}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
