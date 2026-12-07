import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { StatusPill } from "./ui.jsx";

export function StatusBadge({ status }) {
  return <StatusPill status={status} />;
}

// One set of time formats for the whole app: "3:57 PM" today, "Dec 6, 3:57 PM" on other
// days (the year only when it isn't this year), no seconds, and relative times ("2h ago").
const sameDay = (a, b) => a.toDateString() === b.toDateString();

export function shortDate(iso, { year } = {}) {
  if (!iso) return "";
  const d = new Date(iso);
  const showYear = year ?? d.getFullYear() !== new Date().getFullYear();
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(showYear ? { year: "numeric" } : {}) });
}

export function clockTime(iso, { seconds = false } = {}) {
  if (!iso) return "";
  const d = new Date(iso);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}) });
  return sameDay(d, new Date()) ? time : `${shortDate(iso)}, ${time}`;
}

// Always with the date, for tooltips: "Dec 6, 3:57 PM".
export function fullTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return `${shortDate(iso)}, ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
}

export function timeAgo(iso) {
  if (!iso) return "";
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000;
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 7 * 86400) return `${Math.floor(seconds / 86400)}d ago`;
  return shortDate(iso);
}

export function duration(startIso, endIso) {
  const ms = (endIso ? new Date(endIso) : new Date()) - new Date(startIso);
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

// Re-render every second, so "running for 2m 13s" counts up.
export function useTick(active = true) {
  const [, setNow] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
}

export function CopyButton({ text }) {
  const [copied, setCopied] = useState(false);
  return (
    <button className="small-btn" onClick={() => {
      navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }}>{copied ? <Check /> : <Copy />}{copied ? "Copied" : "Copy"}</button>
  );
}
