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

export default function Answer({ text, className = "" }) {
  if (!text) return null;
  return (
    <div className={`answer md ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[numericColumns]} components={COMPONENTS} skipHtml>
        {text}
      </ReactMarkdown>
    </div>
  );
}
