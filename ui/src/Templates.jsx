// "Start from a template": starter prompts from GET /api/templates, filterable by category.
// Picking one hands it to the build box, which fills in the prompt.

import { useEffect, useState } from "react";
import {
  BookOpen, CalendarDays, CloudSun, Columns3, Eraser, FileBarChart, FileText, Lightbulb, Merge, Newspaper, Radar, Search,
  ChevronDown, Sheet, Sparkles, Sunrise, Table2, TrendingUp, Trophy, Tv, Workflow,
} from "lucide-react";
import { api } from "./api.js";

const ICONS = {
  table: Table2, sheet: Sheet, "file-text": FileText, calendar: CalendarDays, trophy: Trophy, "cloud-sun": CloudSun,
  "book-open": BookOpen, tv: Tv, workflow: Workflow, newspaper: Newspaper, search: Search, "trending-up": TrendingUp,
  "file-bar-chart": FileBarChart, eraser: Eraser, merge: Merge, columns: Columns3, lightbulb: Lightbulb,
  sunrise: Sunrise, radar: Radar,
};
const CATEGORIES = ["Understand", "Create", "Stay on top", "Decide", "Automate"];

let cached = null;
export function useTemplates() {
  const [list, setList] = useState(cached);
  useEffect(() => {
    if (cached) return;
    api.templates().then((t) => { cached = t; setList(t); }).catch(() => setList([]));
  }, []);
  return list;
}

export default function Templates({ onPick, active, collapsed = false }) {
  const list = useTemplates();
  const [category, setCategory] = useState(null);
  if (list == null) return collapsed ? null : <div className="templates"><span className="skeleton" style={{ height: 84 }} /></div>;
  if (!list.length) return null;
  const present = CATEGORIES.filter((c) => list.some((t) => t.category === c));
  const shown = category ? list.filter((t) => t.category === category) : list;
  const body = (
    <>
      <div className="templates-head">
        <h3>Start from a template</h3>
        <div className="seg seg-text" role="tablist" aria-label="Template category">
          <button role="tab" aria-selected={!category} className={!category ? "on" : ""} onClick={() => setCategory(null)}>All</button>
          {present.map((c) => (
            <button key={c} role="tab" aria-selected={category === c} className={category === c ? "on" : ""} onClick={() => setCategory(c)}>{c}</button>
          ))}
        </div>
      </div>
      <div className="template-grid">
        {shown.map((t) => {
          const Icon = ICONS[t.icon] ?? Sparkles;
          return (
            <button key={t.id} className={`template-card ${active === t.id ? "on" : ""}`} onClick={() => onPick(t)} title={t.prompt}>
              <span className="template-icon"><Icon aria-hidden="true" /></span>
              <span className="template-text">
                <span className="template-title">{t.title}</span>
                <span className="template-blurb">{t.blurb}</span>
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
  // Returning users: one quiet row that opens the full list.
  if (collapsed) {
    return (
      <details className="templates templates-fold">
        <summary><Sparkles aria-hidden="true" /><span>Start from a template</span><span className="faint">{list.length} ideas</span><ChevronDown aria-hidden="true" className="fold-chevron" /></summary>
        {body}
      </details>
    );
  }
  return <section className="templates" aria-label="Start from a template">{body}</section>;
}
