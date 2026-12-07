// Agent runs per day over 30 days: all runs and the ones that worked, one shared y-axis,
// crosshair tooltip.

import { useState } from "react";
import { Activity } from "lucide-react";
import { ChartCard, Legend, SERIES, TipRow, Tooltip, dayLabel, niceTicks, trimDays, useWidth } from "./common.jsx";

const HEIGHT = 200;
const PAD = { top: 12, right: 12, bottom: 24, left: 34 };
const linePath = (pts) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");

export default function RunsChart({ daily: allDays }) {
  const { days: daily, range } = trimDays(allDays, (d) => d.runs > 0);
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const total = daily.reduce((s, d) => s + d.runs, 0);
  const ok = daily.reduce((s, d) => s + d.ok, 0);
  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const base = PAD.top + plotH;
  const { ticks, top } = niceTicks(Math.max(...daily.map((d) => d.runs), 0));
  const x = (i) => PAD.left + (daily.length > 1 ? (i / (daily.length - 1)) * plotW : plotW / 2);
  const y = (v) => base - (v / top) * plotH;
  const labelEvery = Math.max(1, Math.ceil(daily.length / Math.max(1, Math.floor(plotW / 60))));
  const series = [
    { key: "runs", label: "Runs", color: SERIES.a },
    { key: "ok", label: "Worked", color: SERIES.b },
  ];
  const pick = (clientX) => {
    const rect = ref.current.getBoundingClientRect();
    const rel = (clientX - rect.left - PAD.left) / (plotW || 1);
    setHover(Math.max(0, Math.min(daily.length - 1, Math.round(rel * (daily.length - 1)))));
  };
  const onKey = (e) => {
    if (e.key === "ArrowRight") setHover((h) => Math.min(daily.length - 1, (h ?? -1) + 1));
    if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? daily.length) - 1));
  };

  return (
    <ChartCard title="Runs" icon={Activity} tone="violet"
               summary={<><strong>{total}</strong> <span className="muted">runs · {range} · {total ? Math.round((ok / total) * 100) : 0}% worked</span></>}
               columns={[
                 { label: "Day", value: (d) => dayLabel(d.day) },
                 { label: "Runs", num: true, value: (d) => d.runs },
                 { label: "Worked", num: true, value: (d) => d.ok },
               ]}
               rows={daily}>
      <Legend items={series.map((s) => ({ label: s.label, color: s.color, shape: "line" }))} />
      <div className="chart" ref={ref} onPointerLeave={() => setHover(null)}>
        {width > 0 && (
          <svg width={width} height={HEIGHT} role="img" aria-label={`${total} runs, ${range}, ${ok} worked`}>
            <defs>
              {series.map((s) => (
                <linearGradient key={s.key} id={`runs-wash-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor={s.color} stopOpacity="0.22" />
                  <stop offset="1" stopColor={s.color} stopOpacity="0.02" />
                </linearGradient>
              ))}
            </defs>
            {ticks.map((t) => (
              <g key={t}>
                <line className="grid" x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} />
                <text className="axis" x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end">{t}</text>
              </g>
            ))}
            {daily.map((d, i) => i % labelEvery === 0 && (
              <text key={d.day} className="axis" x={x(i)} y={HEIGHT - 6} textAnchor="middle">{dayLabel(d.day)}</text>
            ))}
            <line className="baseline" x1={PAD.left} x2={width - PAD.right} y1={base} y2={base} />
            {series.map((s) => {
              const pts = daily.map((d, i) => [x(i), y(d[s.key])]);
              if (!pts.length) return null;
              return (
                <g key={s.key}>
                  <path d={`${linePath(pts)}L${pts[pts.length - 1][0]},${base}L${pts[0][0]},${base}Z`} fill={`url(#runs-wash-${s.key})`} />
                  <path d={linePath(pts)} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                </g>
              );
            })}
            {hover != null && (
              <g>
                <line className="crosshair" x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={base} />
                {series.map((s) => <circle key={s.key} cx={x(hover)} cy={y(daily[hover][s.key])} r="4.5" fill={s.color} className="ringed" />)}
              </g>
            )}
            <rect className="hit" x={PAD.left} y={PAD.top} width={plotW} height={plotH} tabIndex={0}
                  aria-label="Runs chart: use left and right arrow keys to read each day"
                  onPointerMove={(e) => pick(e.clientX)} onKeyDown={onKey}
                  onFocus={() => setHover((h) => h ?? daily.length - 1)} onBlur={() => setHover(null)} />
          </svg>
        )}
        {hover != null && (
          <Tooltip x={x(hover)} y={PAD.top + plotH / 2} width={width}>
            <div className="tip-title">{dayLabel(daily[hover].day)}</div>
            {series.map((s) => <TipRow key={s.key} color={s.color} label={s.label.toLowerCase()} value={daily[hover][s.key]} />)}
          </Tooltip>
        )}
      </div>
    </ChartCard>
  );
}
