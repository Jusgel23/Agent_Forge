// Daily input vs output tokens as paired columns, one shared y-axis.

import { useState } from "react";
import { Coins } from "lucide-react";
import { compact } from "../ui.jsx";
import { ChartCard, Legend, SERIES, TipRow, Tooltip, columnPath, dayLabel, niceTicks, trimDays, useWidth } from "./common.jsx";

const HEIGHT = 190;
const PAD = { top: 10, right: 6, bottom: 24, left: 40 };

export default function TokenChart({ daily: allDays }) {
  const { days: daily, range } = trimDays(allDays, (d) => d.input_tokens + d.output_tokens > 0);
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const totalIn = daily.reduce((s, d) => s + d.input_tokens, 0);
  const totalOut = daily.reduce((s, d) => s + d.output_tokens, 0);

  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const { ticks, top } = niceTicks(Math.max(...daily.map((d) => Math.max(d.input_tokens, d.output_tokens)), 0));
  const band = daily.length ? plotW / daily.length : 0;
  const barW = Math.max(2, Math.min(12, (band * 0.7 - 2) / 2));
  const y = (v) => PAD.top + plotH - (v / top) * plotH;
  const labelEvery = Math.max(1, Math.ceil(daily.length / Math.max(1, Math.floor(plotW / 54))));

  return (
    <ChartCard title="Token usage" icon={Coins} tone="violet"
               summary={<><strong>{compact(totalIn + totalOut)}</strong> <span className="muted">tokens · {range}</span></>}
               columns={[
                 { label: "Day", value: (d) => dayLabel(d.day) },
                 { label: "Input", num: true, value: (d) => d.input_tokens.toLocaleString() },
                 { label: "Output", num: true, value: (d) => d.output_tokens.toLocaleString() },
               ]}
               rows={daily}>
      <Legend items={[{ label: `Input · ${compact(totalIn)}`, color: SERIES.a }, { label: `Output · ${compact(totalOut)}`, color: SERIES.b }]} />
      <div className="chart" ref={ref} onPointerLeave={() => setHover(null)}>
        {width > 0 && (
          <svg width={width} height={HEIGHT} role="img"
               aria-label={`Token usage over ${daily.length} days: ${totalIn} input and ${totalOut} output tokens`}>
            {ticks.map((t) => (
              <g key={t}>
                <line className="grid" x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} />
                <text className="axis" x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end">{compact(t)}</text>
              </g>
            ))}
            {daily.map((d, i) => {
              const cx = PAD.left + band * i + band / 2;
              return (
                <g key={d.day}>
                  {hover === i && <rect className="band-hover" x={cx - band / 2} y={PAD.top} width={band} height={plotH} rx="6" />}
                  <path d={columnPath(cx - barW - 1, y(d.input_tokens), barW, PAD.top + plotH - y(d.input_tokens))} fill={SERIES.a} />
                  <path d={columnPath(cx + 1, y(d.output_tokens), barW, PAD.top + plotH - y(d.output_tokens))} fill={SERIES.b} />
                  {i % labelEvery === 0 && (
                    <text className="axis" x={cx} y={HEIGHT - 6} textAnchor="middle">{dayLabel(d.day)}</text>
                  )}
                  <rect className="hit" x={cx - band / 2} y={PAD.top} width={band} height={plotH} tabIndex={0}
                        aria-label={`${dayLabel(d.day)}: ${d.input_tokens} input, ${d.output_tokens} output tokens`}
                        onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} />
                </g>
              );
            })}
            <line className="baseline" x1={PAD.left} x2={width - PAD.right} y1={PAD.top + plotH} y2={PAD.top + plotH} />
          </svg>
        )}
        {hover != null && (
          <Tooltip x={PAD.left + band * hover + band / 2} y={PAD.top + plotH / 2} width={width}>
            <div className="tip-title">{dayLabel(daily[hover].day)}</div>
            <TipRow color={SERIES.a} label="input" value={daily[hover].input_tokens.toLocaleString()} />
            <TipRow color={SERIES.b} label="output" value={daily[hover].output_tokens.toLocaleString()} />
          </Tooltip>
        )}
      </div>
    </ChartCard>
  );
}
