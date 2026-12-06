// A workflow's shape as a left-to-right flow: Start, each step as a chip, Finish.
// Layered layout: a node's column is its longest distance from Start; nodes sharing a
// column stack vertically. Edges that skip columns arc below the row; loops arc above.
// Conditional edges are dashed.

import { hueFor } from "./ui.jsx";

const START = "__start__";
const END = "__end__";
const CHIP_W = 150;
const CHIP_H = 42;
const COL_GAP = 46;
const ROW_GAP = 18;
const ARC = 30;   // room for arcs above and below the chips
const TERMINAL_W = 92;
const widthOf = (n) => (n === START || n === END ? TERMINAL_W : CHIP_W);

export const humanizeNode = (name) =>
  name === START ? "Start" : name === END ? "Finish"
    : name.replace(/_/g, " ").replace(/\s+/g, " ").trim().replace(/^\w/, (c) => c.toUpperCase());

export const nodeHue = (name) => hueFor(name);

export const workflowSteps = (graph) => (graph?.nodes ?? []).filter((n) => n !== START && n !== END);

function layout(graph) {
  const nodes = graph.nodes;
  const layer = Object.fromEntries(nodes.map((n) => [n, n === START ? 0 : 1]));
  // Longest-path layering, capped so a loop can't push columns forever.
  for (let pass = 0; pass < nodes.length; pass++) {
    let changed = false;
    for (const [s, t] of graph.edges) {
      if (t === START || t === END || layer[s] == null || layer[t] == null) continue;
      if (layer[s] + 1 > layer[t] && layer[s] + 1 < nodes.length) {
        layer[t] = layer[s] + 1;
        changed = true;
      }
    }
    if (!changed) break;
  }
  const inner = nodes.filter((n) => n !== START && n !== END);
  const last = Math.max(0, ...inner.map((n) => layer[n]));
  if (END in layer) layer[END] = last + 1;

  const columns = [];
  for (const n of nodes) (columns[layer[n]] ??= []).push(n);
  const rows = Math.max(1, ...columns.map((c) => c?.length ?? 0));
  const height = rows * CHIP_H + (rows - 1) * ROW_GAP;
  const pos = {};
  columns.forEach((col, x) => {
    if (!col) return;
    const colH = col.length * CHIP_H + (col.length - 1) * ROW_GAP;
    col.forEach((n, i) => {
      const w = widthOf(n);
      pos[n] = { x: x * (CHIP_W + COL_GAP) + (CHIP_W - w) / 2, w, y: ARC + (height - colH) / 2 + i * (CHIP_H + ROW_GAP), layer: x };
    });
  });
  return { pos, width: columns.length * CHIP_W + (columns.length - 1) * COL_GAP, height: height + 2 * ARC };
}

function edgePath(a, b) {
  const y1 = a.y + CHIP_H / 2;
  const y2 = b.y + CHIP_H / 2;
  if (b.layer <= a.layer) {   // loop back: arc above
    const x1 = a.x + a.w / 2;
    const x2 = b.x + b.w / 2;
    return `M${x1},${a.y} C${x1},${a.y - ARC} ${x2},${b.y - ARC} ${x2},${b.y - 4}`;
  }
  const x1 = a.x + a.w;
  const x2 = b.x - 4;
  if (b.layer - a.layer > 1 && Math.abs(y1 - y2) < 1) {   // skips columns on the same row: arc below
    const low = Math.max(a.y, b.y) + CHIP_H + ARC - 6;
    const sx = a.x + a.w / 2;
    const ex = b.x + b.w / 2;
    return `M${sx},${a.y + CHIP_H} C${sx},${low} ${ex},${low} ${ex},${b.y + CHIP_H + 4}`;
  }
  const mid = (x1 + x2) / 2;
  return `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`;
}

export default function WorkflowGraph({ graph }) {
  if (!graph?.nodes?.length) return null;
  const { pos, width, height } = layout(graph);
  const label = `Workflow: ${graph.nodes.map(humanizeNode).join(", ")}`;
  return (
    <div className="wf-scroll">
      <div className="wf" style={{ width, height }} role="img" aria-label={label}>
        <svg width={width} height={height} className="wf-edges" aria-hidden="true">
          <defs>
            <marker id="wf-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" fill="rgba(196, 181, 253, 0.75)" />
            </marker>
          </defs>
          {graph.edges.map(([s, t, conditional], i) => pos[s] && pos[t] && (
            <path key={i} d={edgePath(pos[s], pos[t])} fill="none" markerEnd="url(#wf-arrow)"
                  className={conditional ? "wf-edge conditional" : "wf-edge"} />
          ))}
        </svg>
        {graph.nodes.map((n) => {
          const p = pos[n];
          if (!p) return null;
          const terminal = n === START || n === END;
          return (
            <div key={n} className={`wf-node ${terminal ? "terminal" : ""}`} title={terminal ? undefined : n}
                 style={{ left: p.x, top: p.y, width: p.w, height: CHIP_H, "--chip-h": nodeHue(n) }}>
              {!terminal && <span className="wf-dot" />}
              <span className="clamp-2">{humanizeNode(n)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
