// Home's "Your cards": the latest report of every agent you chose to show on Home.

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import Answer from "../Answer.jsx";
import { openAgent } from "../router.js";
import { timeAgo } from "../shared.jsx";
import { scheduleLabel } from "../app/schedule.js";
import { displayName } from "../build/Header.jsx";

export function useCards() {
  const [cards, setCards] = useState(null);
  const load = useCallback(() => api.cards().then(setCards).catch(() => setCards((c) => c ?? [])), []);
  useEffect(() => { load(); }, [load]);
  const busy = cards?.some((c) => c.busy || c.latest?.status === "running");
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [busy, load]);
  return { cards, load };
}

function HomeCard({ card, onRefreshed }) {
  const busy = card.busy || card.latest?.status === "running";
  const latest = card.latest;
  const refresh = async (e) => {
    e.stopPropagation();
    try {
      await api.runReport(card.run_id);
      onRefreshed();
    } catch (err) {
      toast.message(err.status === 409 ? "It's already updating." : err.message);
    }
  };
  return (
    <article className={`home-card ${busy ? "refreshing" : ""}`} role="link" tabIndex={0}
             onClick={() => openAgent(card.run_id)} onKeyDown={(e) => e.key === "Enter" && openAgent(card.run_id)}>
      <header className="home-card-head">
        <h3 className="clamp-1" title={card.description}>{displayName(card)}</h3>
        <button className="icon-btn" onClick={refresh} disabled={busy} aria-label={`Refresh ${displayName(card)}`} title="Refresh">
          <RefreshCw className={busy ? "spin" : ""} />
        </button>
      </header>
      <div className="home-card-body">
        {latest?.content
          ? <Answer text={latest.content} className="plain compact" />
          : latest?.status === "failed"
            ? <p className="error small">The last update didn't work.</p>
            : <p className="muted small">{busy ? "Getting the latest…" : "No update yet. Refresh to get one."}</p>}
      </div>
      <footer className="home-card-foot">
        <span>{busy ? "Updating…" : latest ? `Updated ${timeAgo(latest.finished_at || latest.created_at)}` : ""}</span>
        {card.schedule?.kind && card.schedule.kind !== "off" && <span className="mini-chip">{scheduleLabel(card.schedule)}</span>}
      </footer>
    </article>
  );
}

export default function YourCards() {
  const { cards, load } = useCards();
  if (!cards?.length) return null;
  return (
    <section className="home-section">
      <div className="section-head"><h2>Your cards</h2></div>
      <div className="card-grid">{cards.map((c) => <HomeCard key={c.run_id} card={c} onRefreshed={load} />)}</div>
    </section>
  );
}
