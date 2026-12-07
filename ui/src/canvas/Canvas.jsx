// "How it works" as a node canvas (React Flow): view-only, click a node for its details and
// to ask for a change in plain English, and replay the last run step by step.

import { useEffect, useMemo, useRef, useState } from "react";
import { Background, BackgroundVariant, Controls, MiniMap, ReactFlow } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Pause, Play } from "lucide-react";
import { api } from "../api.js";
import { useTheme } from "../theme.js";
import FlowNode from "./FlowNode.jsx";
import NodeSheet from "./NodeSheet.jsx";
import { buildGraph, liveNodeId, replaySteps } from "./buildGraph.js";
import { StopButton, useLive } from "../live.jsx";

const NODE_TYPES = { flow: FlowNode };
const MINIMAP_COLORS = { trigger: "#8e8e93", agent: "#636366", tool: "#aeaeb2", site: "#c7c7cc", file: "#c7c7cc", step: "#8e8e93", output: "#636366" };

// /structure, fetched once per build (older builds are re-checked on first request: 2-5 s).
const cache = new Map();
export function useStructure(runId) {
  const [state, setState] = useState(() => cache.get(runId) ?? { data: null, error: null });
  useEffect(() => {
    if (cache.has(runId)) return;
    api.structure(runId)
      .then((data) => { const s = { data, error: null }; cache.set(runId, s); setState(s); })
      .catch((e) => setState({ data: null, error: e.message }));
  }, [runId]);
  return state;
}

// Fit the whole graph with room around the edge nodes: once the flow is ready, shortly
// after (when nodes have their real sizes), and whenever the canvas changes width.
// This React Flow version takes padding with a unit; 8% a side is about the old 0.15.
const FIT = { padding: "8%" };
function useRefit(ready) {
  const wrapRef = useRef(null);
  const flowRef = useRef(null);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    let frame;
    let lastWidth = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === lastWidth) return;
      lastWidth = el.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => flowRef.current?.fitView(FIT));
    });
    observer.observe(el);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [ready]);
  const onInit = (instance) => {
    flowRef.current = instance;
    instance.fitView(FIT);
    for (const ms of [150, 600]) setTimeout(() => flowRef.current?.fitView(FIT), ms);
  };
  return { wrapRef, onInit };
}

export default function Canvas({ runId, run, height = 440 }) {
  const { data, error } = useStructure(runId);
  const { resolved } = useTheme();
  const [selected, setSelected] = useState(null);
  const [replay, setReplay] = useState({ index: -1, steps: [] });
  const timer = useRef(null);

  const graph = useMemo(() => (data ? buildGraph(data, run) : null), [data, run?.routine_steps?.length, run?.agent?.mode]);
  const refit = useRefit(!!graph);
  const trace = run?.execution?.trace;
  // While the agent runs, the node it's on now is highlighted live (a replay wins).
  const live = useLive(runId, !!runId, 1500);
  const liveId = live.running ? liveNodeId(live.last, data) : null;
  const current = replay.steps[replay.index] ?? (liveId ? { id: liveId, note: live.line, live: true } : null);
  const nodes = useMemo(() => graph?.nodes.map((n) => (current?.id === n.id
    ? { ...n, data: { ...n.data, active: true, note: current.note, live: !!current.live } }
    : n)) ?? [], [graph, current?.id, current?.note, current?.live]);

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (replay.index < 0) return;
    timer.current = setTimeout(() => {
      setReplay((r) => (r.index + 1 < r.steps.length ? { ...r, index: r.index + 1 } : { index: -1, steps: [] }));
    }, 1300);
    return () => clearTimeout(timer.current);
  }, [replay.index]);

  if (error) return <p className="error small">Couldn't load how it works: {error}</p>;
  if (!graph) return <div className="canvas-wrap" style={{ height }}><span className="skeleton" style={{ height: "100%" }} /></div>;

  const playing = replay.index >= 0;
  const startReplay = () => setReplay(playing ? { index: -1, steps: [] } : { index: 0, steps: replaySteps(trace, data) });

  return (
    <div className="canvas-wrap" style={{ height }} ref={refit.wrapRef}>
      <ReactFlow nodes={nodes} edges={graph.edges} nodeTypes={NODE_TYPES} fitView fitViewOptions={FIT} onInit={refit.onInit}
                 forceColorMode={resolved} nodesDraggable={false} nodesConnectable={false} elementsSelectable
                 onNodeClick={(_, node) => setSelected(node)} minZoom={0.3} maxZoom={1.6} proOptions={{ hideAttribution: true }}>
        <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} />
        <MiniMap pannable zoomable nodeColor={(n) => MINIMAP_COLORS[n.data.kind] ?? "#888"} nodeBorderRadius={6}
                 style={{ width: 140, height: 90 }} maskColor={resolved === "light" ? "rgba(240, 242, 248, 0.6)" : "rgba(8, 9, 20, 0.6)"} />
        <Controls showInteractive={false} />
      </ReactFlow>
      {live.running && !playing && (
        <div className="canvas-replay canvas-live" aria-live="polite">
          <span className="live-badge"><span className="live-pulse" />Live</span>
          <span className="small clamp-1">{live.line ?? "Running…"}</span>
          <StopButton runId={runId} />
        </div>
      )}
      {trace?.length > 0 && !(live.running && !playing) && (
        <div className="canvas-replay">
          <button className="small-btn" onClick={startReplay}>{playing ? <Pause /> : <Play />}{playing ? "Stop" : "Replay last run"}</button>
          {playing && <span className="faint tiny">Replay of the last run · {replay.index + 1}/{replay.steps.length}</span>}
        </div>
      )}
      <NodeSheet node={selected} onClose={() => setSelected(null)} run={run} runId={runId} />
    </div>
  );
}
