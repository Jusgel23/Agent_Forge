// One card on the canvas: a coloured icon square per type, a title and a subtitle.

import { Handle, Position } from "@xyflow/react";
import { Bot, FileText, Flag, Globe, MessageSquareText, Play, Workflow, Wrench } from "lucide-react";

const ICONS = { trigger: Play, agent: Bot, tool: Wrench, site: Globe, file: FileText, step: Workflow, output: MessageSquareText, end: Flag };
const LABELS = { trigger: "Trigger", agent: "Claude agent", tool: "Tool", site: "Website", file: "File", step: "Step", output: "Output" };

export default function FlowNode({ data }) {
  const Icon = ICONS[data.kind] ?? Workflow;
  return (
    <div className={`flow-node kind-${data.kind} ${data.active ? "active" : ""}`}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <span className="flow-icon"><Icon aria-hidden="true" /></span>
      <div className="flow-text">
        <span className="flow-kind">{LABELS[data.kind]}</span>
        <span className="flow-title">{data.title}</span>
        {data.subtitle && <span className="flow-sub">{data.subtitle}</span>}
      </div>
      {data.badge && <span className="flow-badge" title="Structured output">{data.badge}</span>}
      {data.active && data.note && <div className="flow-note">{data.live && <span className="live-badge"><span className="live-pulse" />Live</span>}{data.note}</div>}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}
