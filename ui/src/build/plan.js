// Reading the planner's markdown plan: its "Purpose" line and its "Example questions".

const clean = (line) => line.replace(/\*\*/g, "").replace(/`/g, "").trim();

// "Purpose: …" becomes the lead; the rest is the full plan.
export function splitPlan(scope = "") {
  const lines = scope.trim().split("\n");
  const i = lines.findIndex((l) => /^\W*purpose\W*:/i.test(clean(l)));
  if (i < 0) return { lead: null, rest: scope.trim() };
  const lead = clean(lines[i]).replace(/^\W*purpose\W*:\s*/i, "").trim();
  return { lead, rest: [...lines.slice(0, i), ...lines.slice(i + 1)].join("\n").trim() };
}

// First sentence of the purpose, for a one-line subtitle.
export function purposeLine(scope) {
  const { lead } = splitPlan(scope ?? "");
  if (!lead) return null;
  const first = lead.match(/^.*?[.!?](\s|$)/)?.[0] ?? lead;
  return first.trim();
}

// The list items (or quoted phrases) after an "Example questions" heading.
export function exampleQuestions(scope = "") {
  const lines = (scope ?? "").split("\n");
  const start = lines.findIndex((l) => /example questions?/i.test(l));
  if (start < 0) return [];
  const out = [];
  const inline = clean(lines[start]).split(/:/).slice(1).join(":");
  for (const q of inline.match(/"[^"]+"|“[^”]+”/g) ?? []) out.push(q.slice(1, -1));
  for (const raw of lines.slice(start + 1)) {
    const line = clean(raw);
    if (!line) { if (out.length) break; continue; }
    const item = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (!item) break;
    out.push(item[1].replace(/^["“]|["”]$/g, "").trim());
  }
  return out.filter(Boolean);
}
