// Daily build cost vs Try-it run cost: two 2px lines with a light wash, a crosshair
// that snaps to the nearest day, and one tooltip listing both series.

import { useState } from "react";
import { DollarSign } from "lucide-react";
import { money } from "../ui.jsx";
import { ChartCard, Legend, SERIES, TipRow, Tooltip, dayLabel, niceTicks, trimDays, useWidth } from "./common.jsx";

const HEIGHT = 190;
const PAD = { top: 12, right: 12, bottom: 24, left: 46 };

const linePath = (pts) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");

export default function SpendChart({ daily: allDays }) {
  const { days: daily, range } = trimDays(allDays, (d) => d.build_cost + d.run_cost > 0);
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const totalBuild = daily.reduce((s, d) => s + d.build_cost, 0);
  const totalRun = daily.reduce((s, d) => s + d.run_cost, 0);

  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const base = PAD.top + plotH;
  const { ticks, top } = niceTicks(Math.max(...daily.map((d) => Math.max(d.build_cost, d.run_cost)), 0));
  const x = (i) => PAD.left + (daily.length > 1 ? (i / (daily.length - 1)) * plotW : plotW / 2);
  const y = (v) => base - (v / top) * plotH;
  const labelEvery = Math.max(1, Math.ceil(daily.length / Math.max(1, Math.floor(plotW / 54))));
  const series = [
    { key: "build_cost", label: "Building", color: SERIES.a },
    { key: "run_cost", label: "Try-it runs", color: SERIES.b },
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
  const tickDigits = top < 0.1 ? 3 : 2;

  return (
    <ChartCard title="Spend" icon={DollarSign} tone="teal"
               summary={<><strong>{money(totalBuild + totalRun)}</strong> <span className="muted">estimated · {range}</span></>}
               columns={[
                 { label: "Day", value: (d) => dayLabel(d.day) },
                 { label: "Building", num: true, value: (d) => money(d.build_cost, 4) },
                 { label: "Try-it runs", num: true, value: (d) => money(d.run_cost, 4) },
               ]}
               rows={daily}>
      <Legend items={series.map((s) => ({ label: `${s.label} · ${money(s.key === "build_cost" ? totalBuild : totalRun)}`, color: s.color, shape: "line" }))} />
      <div className="chart" ref={ref} onPointerLeave={() => setHover(null)}>
        {width > 0 && (
          <svg width={width} height={HEIGHT} role="img"
               aria-label={`Spend over ${daily.length} days: ${money(totalBuild)} building, ${money(totalRun)} on runs`}>
            <defs>
              {series.map((s) => (
                <linearGradient key={s.key} id={`wash-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor={s.color} stopOpacity="0.22" />
                  <stop offset="1" stopColor={s.color} stopOpacity="0.02" />
                </linearGradient>
              ))}
            </defs>
            {ticks.map((t) => (
              <g key={t}>
                <line className="grid" x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} />
                <text className="axis" x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end">{money(t, tickDigits)}</text>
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
                  <path d={`${linePath(pts)}L${pts[pts.length - 1][0]},${base}L${pts[0][0]},${base}Z`} fill={`url(#wash-${s.key})`} />
                  <path d={linePath(pts)} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                </g>
              );
            })}
            {hover != null && (
              <g>
                <line className="crosshair" x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={base} />
                {series.map((s) => (
                  <circle key={s.key} cx={x(hover)} cy={y(daily[hover][s.key])} r="4.5" fill={s.color} className="ringed" />
                ))}
              </g>
            )}
            <rect className="hit" x={PAD.left} y={PAD.top} width={plotW} height={plotH} tabIndex={0}
                  aria-label="Spend chart: use left and right arrow keys to read each day"
                  onPointerMove={(e) => pick(e.clientX)} onKeyDown={onKey}
                  onFocus={() => setHover((h) => h ?? daily.length - 1)} onBlur={() => setHover(null)} />
          </svg>
        )}
        {hover != null && (
          <Tooltip x={x(hover)} y={PAD.top + plotH / 2} width={width}>
            <div className="tip-title">{dayLabel(daily[hover].day)}</div>
            {series.map((s) => <TipRow key={s.key} color={s.color} label={s.label} value={money(daily[hover][s.key], 4)} />)}
          </Tooltip>
        )}
      </div>
    </ChartCard>
  );
}
