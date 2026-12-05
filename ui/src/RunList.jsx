import { StatusBadge, timeAgo } from "./shared.jsx";

export default function RunList({ runs, selected, onSelect }) {
  if (!runs.length) return <p className="muted small">No builds yet.</p>;
  return (
    <ul className="run-list">
      {runs.map((run) => (
        <li key={run.run_id}
            className={run.run_id === selected ? "selected" : ""}
            onClick={() => onSelect(run.run_id)}>
          <div className="run-desc">{run.description}</div>
          <div className="run-meta">
            <StatusBadge status={run.status} />
            <span className="muted small">{timeAgo(run.started_at)}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}
