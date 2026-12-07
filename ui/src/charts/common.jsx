// Shared pieces for the hand-built SVG charts: width measuring, nice axis ticks,
// a tooltip, a legend, and a card with a Chart/Table toggle (the table is the
// accessible view of every value, so the tooltip never gates information).

import { useLayoutEffect, useRef, useState } from "react";
import { BarChart3, Table2 } from "lucide-react";
import { Card } from "../ui.jsx";

// Series colors, validated (dataviz validator) against the dark card surface.
export const SERIES = { a: "#0a84ff", b: "#a1a1a6" };

export function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

export function niceTicks(max, count = 4) {
  if (!(max > 0)) return { ticks: [0, 1], top: 1 };
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(+v.toFixed(10));
  return { ticks, top };
}

// Drop the empty days before the first one with data (keeping at least `min` days), so a
// chart of a few days' use isn't mostly blank. `range` is the words for the summary line.
export function trimDays(daily, has, min = 7) {
  const first = daily.findIndex(has);
  const start = first < 0 ? Math.max(0, daily.length - min) : Math.min(first, Math.max(0, daily.length - min));
  const days = daily.slice(start);
  const range = start > 0 && days.length ? `since ${dayLabel(days[0].day)}` : `last ${daily.length} days`;
  return { days, range };
}

export const dayLabel = (day) =>
  new Date(`${day}T12:00:00`).toLocaleDateString([], { month: "short", day: "numeric" });

// Column with a 4px rounded data end and a square foot on the baseline.
export function columnPath(x, y, w, h, r = 4) {
  if (h <= 0 || w <= 0) return "";
  const rr = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

// Horizontal bar: square at the left baseline, rounded at the right data end.
export function barPath(x, y, w, h, r = 4) {
  if (w <= 0 || h <= 0) return "";
  const rr = Math.min(r, w, h / 2);
  return `M${x},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h - rr}Q${x + w},${y + h} ${x + w - rr},${y + h}H${x}Z`;
}

export function Tooltip({ x, y, width, children }) {
  if (x == null) return null;
  const flip = x > width - 170;
  return (
    <div className="chart-tip" role="status"
         style={{ left: x, top: y, transform: `translate(${flip ? "calc(-100% - 12px)" : "12px"}, -50%)` }}>
      {children}
    </div>
  );
}

export function TipRow({ color, label, value, line = true }) {
  return (
    <div className="tip-row">
      <span className={line ? "tip-key line" : "tip-key"} style={{ background: color }} />
      <strong>{value}</strong>
      <span className="muted">{label}</span>
    </div>
  );
}

export function Legend({ items }) {
  return (
    <div className="legend">
      {items.map((it) => (
        <span key={it.label} className="legend-item">
          <span className={`legend-key ${it.shape ?? "rect"}`} style={{ background: it.color }} />
          {it.label}
        </span>
      ))}
    </div>
  );
}

export function ChartCard({ title, icon, tone, summary, columns, rows, children }) {
  const [table, setTable] = useState(false);
  return (
    <Card title={title} icon={icon} tone={tone} className="chart-card"
          action={
            <div className="seg" role="group" aria-label={`${title} view`}>
              <button className={!table ? "on" : ""} onClick={() => setTable(false)} aria-pressed={!table} title="Chart"><BarChart3 /></button>
              <button className={table ? "on" : ""} onClick={() => setTable(true)} aria-pressed={table} title="Table"><Table2 /></button>
            </div>
          }>
      {summary && <div className="chart-summary">{summary}</div>}
      {table ? (
        <div className="chart-table">
          <table>
            <thead><tr>{columns.map((c) => <th key={c.label} className={c.num ? "num" : ""}>{c.label}</th>)}</tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>{columns.map((c) => <td key={c.label} className={c.num ? "num" : ""}>{c.value(r)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : children}
    </Card>
  );
}
