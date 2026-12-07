// An agent's answer, rendered as Markdown (headings, bold, lists, GFM tables). Raw HTML in
// the answer is dropped, never rendered. Table columns that are mostly numbers are
// right-aligned, header included, so figures line up.

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const NUMBER = /^[+\-−±]?[$€£]?\s?\d[\d,\s]*(\.\d+)?\s?(%|[kKmMbB])?$|^[+\-−±]?\.\d+%?$/;

const textOf = (node) =>
  node.type === "text" ? node.value : (node.children ?? []).map(textOf).join("");

const rowsIn = (node, tag) => (node.children ?? []).filter((c) => c.tagName === tag).flatMap((section) =>
  (section.children ?? []).filter((r) => r.tagName === "tr"));

const cellsOf = (row) => (row.children ?? []).filter((c) => c.tagName === "td" || c.tagName === "th");

// rehype plugin: add class "num" to every cell of a numeric column.
function numericColumns() {
  const walk = (node) => {
    if (node.tagName === "table") {
      const body = rowsIn(node, "tbody");
      const all = [...rowsIn(node, "thead"), ...body];
      const width = Math.max(0, ...all.map((r) => cellsOf(r).length));
      for (let col = 0; col < width; col++) {
        const values = body.map((r) => textOf(cellsOf(r)[col] ?? {}).trim()).filter(Boolean);
        if (!values.length || values.filter((v) => NUMBER.test(v)).length / values.length < 0.6) continue;
        for (const row of all) {
          const cell = cellsOf(row)[col];
          if (cell) cell.properties = { ...cell.properties, className: [...(cell.properties?.className ?? []), "num"] };
        }
      }
    }
    (node.children ?? []).forEach(walk);
  };
  return walk;
}

const COMPONENTS = {
  table: ({ node, ...props }) => <div className="md-table-wrap"><table {...props} /></div>,
  a: ({ node, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
};

// Older runs printed structured answers as JSON. Show those as readable Markdown too:
// the main text field first, then the other fields as lists and small tables.
// (New runs are formatted the same way in the sandbox, in trace_run.py.)
const PRIMARY_KEYS = ["markdown", "report", "answer", "summary", "text", "message", "response", "recap", "content"];
const label = (k) => String(k).replace(/_/g, " ").trim().replace(/^\w/, (c) => c.toUpperCase());
const cell = (v) => (typeof v === "object" && v !== null ? JSON.stringify(v) : String(v)).replace(/\|/g, "\\|").replace(/\n/g, " ");

function toMarkdown(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    if (value.length && value.every((v) => v && typeof v === "object" && !Array.isArray(v))) {
      const cols = [...new Set(value.flatMap((v) => Object.keys(v)))];
      return [`| ${cols.map(label).join(" | ")} |`, `|${"---|".repeat(cols.length)}`,
              ...value.map((v) => `| ${cols.map((c) => cell(v[c] ?? "")).join(" | ")} |`)].join("\n");
    }
    return value.map((v) => `- ${cell(v)}`).join("\n");
  }
  if (!value || typeof value !== "object") return String(value);
  const keys = Object.keys(value);
  let primary = keys.find((k) => typeof value[k] === "string" && PRIMARY_KEYS.some((p) => k.toLowerCase().includes(p)));
  if (!primary) {
    const longest = keys.filter((k) => typeof value[k] === "string").sort((a, b) => value[b].length - value[a].length)[0];
    if (longest && value[longest].length > 200) primary = longest;
  }
  const parts = primary ? [value[primary].trim()] : [];
  const facts = [];
  for (const k of keys) {
    const item = value[k];
    if (k === primary || item == null || item === "" || (typeof item === "object" && !Object.keys(item).length)) continue;
    if (item && typeof item === "object" && !Array.isArray(item) && Object.values(item).every((v) => typeof v !== "object" || v === null)) {
      parts.push(`**${label(k)}**\n\n| | |\n|---|---|\n` + Object.entries(item).map(([a, b]) => `| ${cell(a)} | ${cell(b)} |`).join("\n"));
    } else if (typeof item === "object") {
      parts.push(`**${label(k)}**\n\n${toMarkdown(item)}`);
    } else if (typeof item === "string" && item.length > 120) {
      parts.push(`**${label(k)}**\n\n${item.trim()}`);
    } else {
      facts.push(`- **${label(k)}:** ${item}`);
    }
  }
  if (facts.length) parts.splice(primary ? 1 : 0, 0, facts.join("\n"));
  return parts.join("\n\n");
}

function readable(text) {
  const trimmed = text.trim();
  if (!/^[{[]/.test(trimmed)) return text;
  try {
    const value = JSON.parse(trimmed);
    return typeof value === "object" && value !== null ? toMarkdown(value) : text;
  } catch {
    return text;
  }
}

export default function Answer({ text, className = "" }) {
  if (!text) return null;
  return (
    <div className={`answer md ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[numericColumns]} components={COMPONENTS} skipHtml>
        {readable(text)}
      </ReactMarkdown>
    </div>
  );
}
