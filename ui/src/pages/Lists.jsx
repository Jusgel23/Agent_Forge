// Review (everything waiting on you) and My agents (finished agents).

import { useState } from "react";
import { Search } from "lucide-react";
import { PageHeader } from "../ui.jsx";
import { AgentGrid, AttentionList } from "./Home.jsx";

export function ReviewPage({ dash }) {
  return (
    <div className="page narrow">
      <PageHeader title="Review"
                  subtitle="Builds that are ready for you, or that stopped and need another try. Open one to try it, then approve it or ask for changes." />
      <AttentionList dash={dash} />
    </div>
  );
}

export function AgentsPage({ dash }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const all = dash?.builds.filter((b) => b.status === "approved") ?? [];
  const agents = all.filter((b) => !q || b.description.toLowerCase().includes(q));
  return (
    <div className="page">
      <PageHeader title="My agents"
                  subtitle="Agents you've approved. Try one again, or download it to use anywhere."
                  actions={all.length > 3 && (
                    <label className="search">
                      <Search aria-hidden="true" />
                      <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find an agent…" aria-label="Find an agent" />
                    </label>
                  )} />
      <AgentGrid dash={dash} agents={agents} />
      {dash && q && agents.length === 0 && all.length > 0 && <p className="muted">No agents match “{query}”.</p>}
    </div>
  );
}
