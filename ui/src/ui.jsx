// Small building blocks shared by every page: cards, icon chips, skeletons,
// status metadata, number formatting, and the per-build icon/color derived from its text.

import {
  BookOpen, Bot, CloudSun, Film, Globe, Newspaper, Search, Thermometer, Trophy, TrendingUp, Tv,
} from "lucide-react";

export const STATUS = {
  running: { label: "Building", tone: "violet" },
  awaiting_answers: { label: "Has questions for you", tone: "magenta" },
  awaiting_feedback: { label: "Ready for review", tone: "amber" },
  approved: { label: "Done", tone: "green" },
  failed: { label: "Needs fixing", tone: "red" },
  interrupted: { label: "Needs fixing", tone: "red" },
};

export const needsFixing = (status) => status === "failed" || status === "interrupted";

// Status groups for filters: "failed" also covers interrupted builds.
export const STATUS_FILTERS = [
  { key: "running", label: "Building", tone: "violet", match: (s) => s === "running" },
  { key: "awaiting_answers", label: "Has questions", tone: "magenta", match: (s) => s === "awaiting_answers" },
  { key: "awaiting_feedback", label: "Ready for review", tone: "amber", match: (s) => s === "awaiting_feedback" },
  { key: "approved", label: "Done", tone: "green", match: (s) => s === "approved" },
  { key: "failed", label: "Needs fixing", tone: "red", match: needsFixing },
];

// Plain-language names for the builder's steps (graph node -> label).
export const STEP_LABELS = {
  clarify: "Checking the request",
  ask_user: "Your answers",
  lookup: "Checking what it already knows",
  reasoner: "Planning",
  retrieve: "Reading the docs",
  coder: "Writing code",
  check: "Testing it safely",
  human_review: "Waiting for you",
  route: "Reading your feedback",
  prompt_specialist: "Improving the instructions",
  tools_specialist: "Improving the tools",
  agent_specialist: "Improving the agent",
  merge: "Putting it together",
  tryit: "Test run",
  tryit_prepare: "Test run",
  tryit_execute: "Test run",
  tryit_record: "Test run",
  register_sites: "Saving its sites",
  learn: "Learning from it",
};

export function hashString(text = "") {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// A fixed set of brand-friendly hues, so generated art never lands on muddy colors.
const HUES = [265, 285, 305, 320, 190, 172, 230, 250];
export const hueFor = (text) => HUES[hashString(text) % HUES.length];

const ICON_RULES = [
  [/weather|umbrella|forecast|rain|precip/i, CloudSun],
  [/temperature|celsius|fahrenheit/i, Thermometer],
  [/nhl|nfl|nba|mlb|score|game|oilers|flames|leads|goal|points|rushing/i, Trophy],
  [/tv|show|series|netflix|watch/i, Tv],
  [/movie|film/i, Film],
  [/wikipedia|summar|article|book/i, BookOpen],
  [/news|headline/i, Newspaper],
  [/stock|price|crypto|market/i, TrendingUp],
  [/search|find|look ?up/i, Search],
  [/http|api|site|web/i, Globe],
];
export function iconFor(description = "") {
  return ICON_RULES.find(([re]) => re.test(description))?.[1] ?? Bot;
}

export function money(v, digits) {
  const n = Number(v) || 0;
  return `$${n.toFixed(digits ?? (n > 0 && n < 0.1 ? 3 : 2))}`;
}

export function compact(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M`;
  if (v >= 1e4) return `${Math.round(v / 1e3)}K`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

export function Card({ title, icon: Icon, tone = "violet", action, className = "", children, ...rest }) {
  return (
    <section className={`card ${className}`} {...rest}>
      {(title || action) && (
        <header className="card-head">
          <div className="card-title">
            {Icon && <IconChip icon={Icon} tone={tone} size="sm" />}
            <h3>{title}</h3>
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function IconChip({ icon: Icon, tone = "violet", hue, size = "md" }) {
  const style = hue != null ? { "--chip-h": hue } : undefined;
  return (
    <span className={`chip chip-${size} ${hue != null ? "chip-hue" : `tone-${tone}`}`} style={style}>
      <Icon aria-hidden="true" />
    </span>
  );
}

export function BuildChip({ description, size = "md" }) {
  return <IconChip icon={iconFor(description)} hue={hueFor(description)} size={size} />;
}

export function StatusPill({ status }) {
  const meta = STATUS[status] ?? { label: status, tone: "gray" };
  return (
    <span className={`pill tone-${meta.tone} ${status === "running" ? "live" : ""}`}>
      <span className="dot" />{meta.label}
    </span>
  );
}

export function Skeleton({ height = 16, width = "100%", radius, className = "" }) {
  return <span className={`skeleton ${className}`} style={{ height, width, borderRadius: radius }} />;
}

export function SkeletonCard({ lines = 3, height }) {
  return (
    <div className="card" style={height ? { minHeight: height } : undefined}>
      <Skeleton height={14} width="40%" />
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} height={12} width={`${90 - i * 15}%`} className="mt" />
      ))}
    </div>
  );
}

// Art header for an agent tile: layered gradients picked from the description's hash.
export function artStyle(text) {
  const h = hashString(text);
  const a = hueFor(text);
  const b = (a + 40 + (h % 80)) % 360;
  const x = 20 + (h % 60);
  const y = 10 + ((h >> 8) % 70);
  return {
    background: [
      `radial-gradient(circle at ${x}% ${y}%, hsl(${b} 90% 65% / 0.85), transparent 45%)`,
      `radial-gradient(circle at ${100 - x}% ${100 - y / 2}%, hsl(${a} 90% 60% / 0.7), transparent 50%)`,
      `linear-gradient(${h % 360}deg, hsl(${a} 60% 18%), hsl(${b} 55% 12%))`,
    ].join(","),
  };
}

export function PageHeader({ eyebrow, title, subtitle, actions }) {
  return (
    <header className="page-head">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function Empty({ icon: Icon, children }) {
  return (
    <div className="empty">
      {Icon && <Icon aria-hidden="true" />}
      <div>{children}</div>
    </div>
  );
}
