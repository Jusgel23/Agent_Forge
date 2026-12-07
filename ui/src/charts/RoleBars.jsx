// Cost per builder role as horizontal bars (one series), value at each bar's tip.

import { useState } from "react";
import { Users } from "lucide-react";
import { money } from "../ui.jsx";
import { ChartCard, SERIES, TipRow, Tooltip, barPath, useWidth } from "./common.jsx";

const ROW = 30;
const LABEL_W = 118;
const VALUE_W = 58;

export const roleName = (agent) =>
  ({ reasoner: "Planner", knowledge_match: "Knowledge match" }[agent] ??
    agent.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()));

export default function RoleBars({ roles, title = "Cost by role" }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const sorted = [...roles].sort((a, b) => b.cost_usd - a.cost_usd);
  const max = Math.max(...sorted.map((r) => r.cost_usd), 0) || 1;
  const trackW = Math.max(0, width - LABEL_W - VALUE_W);
  const height = sorted.length * ROW;

  return (
    <ChartCard title={title} icon={Users} tone="magenta"
               summary={<><strong>{money(sorted.reduce((s, r) => s + r.cost_usd, 0))}</strong> <span className="muted">across {sorted.length} roles</span></>}
               columns={[
                 { label: "Role", value: (r) => roleName(r.agent) },
                 { label: "Calls", num: true, value: (r) => r.calls },
                 { label: "Tokens out", num: true, value: (r) => r.output_tokens.toLocaleString() },
                 { label: "Cost", num: true, value: (r) => money(r.cost_usd, 4) },
               ]}
               rows={sorted}>
      <div className="chart" ref={ref} onPointerLeave={() => setHover(null)}>
        {sorted.length === 0 && <p className="muted small">No model calls yet.</p>}
        {width > 0 && sorted.length > 0 && (
          <svg width={width} height={height} role="img" aria-label="Estimated cost by builder role">
            {sorted.map((r, i) => {
              const cy = i * ROW + ROW / 2;
              const w = (r.cost_usd / max) * trackW;
              return (
                <g key={r.agent} className={hover === i ? "row-hover" : ""}>
                  <text className="axis label" x={0} y={cy} dy="0.32em">{roleName(r.agent)}</text>
                  <rect className="track" x={LABEL_W} y={cy - 5} width={trackW} height={10} rx="5" />
                  <path d={barPath(LABEL_W, cy - 5, w, 10)} fill={SERIES.a} />
                  <text className="value" x={LABEL_W + w + 8} y={cy} dy="0.32em">{money(r.cost_usd)}</text>
                  <rect className="hit" x={0} y={i * ROW} width={width} height={ROW} tabIndex={0}
                        aria-label={`${roleName(r.agent)}: ${money(r.cost_usd, 4)}, ${r.calls} calls`}
                        onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} />
                </g>
              );
            })}
          </svg>
        )}
        {hover != null && sorted[hover] && (
          <Tooltip x={LABEL_W + (sorted[hover].cost_usd / max) * trackW} y={hover * ROW + ROW / 2} width={width}>
            <div className="tip-title">{roleName(sorted[hover].agent)}</div>
            <TipRow color={SERIES.a} label="estimated cost" value={money(sorted[hover].cost_usd, 4)} />
            <div className="tip-row muted">{sorted[hover].calls} calls · {sorted[hover].output_tokens.toLocaleString()} tokens out</div>
          </Tooltip>
        )}
      </div>
    </ChartCard>
  );
}
