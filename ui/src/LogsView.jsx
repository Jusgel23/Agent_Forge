// Everything logged for one run, grouped by table. Model calls expand to show the
// response, and can load the full prompt on demand (prompts are large).

import { clockTime } from "./shared.jsx";
import { Fragment, useEffect, useState } from "react";
import { api } from "./api.js";
import { RefreshCw } from "lucide-react";

export default function LogsView({ runId }) {
  const [logs, setLogs] = useState(null);
  const [error, setError] = useState(null);

  const load = () => api.runLogs(runId).then(setLogs).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [runId]);

  if (error) return <p className="error">{error}</p>;
  if (!logs) return <section className="logs">{[0, 1, 2].map((i) => <div key={i} className="panel"><span className="skeleton" style={{ height: 14, width: "30%" }} /><span className="skeleton mt" style={{ height: 80 }} /></div>)}</section>;

  return (
    <section className="logs">
      <div className="row">
        <span className="muted small mono">Run {runId}</span>
        <button className="small-btn" onClick={load}><RefreshCw />Refresh</button>
      </div>

      <LogTable title="Graph steps" rows={logs.graph_steps}
        columns={[["node", "Node"], ["status", "Status"], ["started_at", "Started", time], ["finished_at", "Finished", time]]}
        detail={(r) => <Json value={{ input: r.input, output: r.output }} />} />

      <LogTable title="Model calls" rows={logs.model_calls}
        columns={[["agent", "Agent"], ["model", "Model"], ["latency_ms", "Time", ms],
                  ["input_tokens", "Tokens in"], ["output_tokens", "Tokens out"],
                  ["cost_usd", "Cost (est.)", (v) => (v == null ? "" : `$${v.toFixed(4)}`)], ["error", "Error"]]}
        detail={(r) => <ModelCallDetail call={r} />} />

      <LogTable title="Tool calls" rows={logs.tool_calls}
        columns={[["agent", "Agent"], ["tool", "Tool"], ["latency_ms", "Time", ms], ["error", "Error"]]}
        detail={(r) => <Json value={{ args: r.args, result: r.result }} />} />

      <LogTable title="Sandbox checks" rows={logs.sandbox_results}
        columns={[["command", "Check"], ["exit_code", "Exit code"], ["duration_ms", "Time", ms]]}
        detail={(r) => <pre className="log-pre">{r.stderr || "(no errors)"}{r.stdout ? `\n--- stdout ---\n${r.stdout}` : ""}</pre>} />

      <LogTable title="Feedback" rows={logs.feedback}
        columns={[["created_at", "When", time], ["approved", "Approved", (v) => (v ? "yes" : "no")], ["feedback", "Feedback"]]} />

      <LogTable title="Errors" rows={logs.errors}
        columns={[["created_at", "When", time], ["source", "Source"], ["error_type", "Type"], ["message", "Message"]]}
        detail={(r) => <pre className="log-pre">{r.traceback}</pre>} />
    </section>
  );
}

const time = (v) => clockTime(v, { seconds: true });
const ms = (v) => (v == null ? "" : v < 1000 ? `${v} ms` : `${(v / 1000).toFixed(1)} s`);

function LogTable({ title, rows, columns, detail }) {
  const [open, setOpen] = useState(null);
  return (
    <div className="panel">
      <div className="card-title"><h3>{title}</h3><span className="count-chip">{rows.length}</span></div>
      {rows.length === 0 ? <p className="muted small">None.</p> : (
        <div className="table-wrap"><table>
          <thead><tr>{columns.map(([key, label]) => <th key={key}>{label}</th>)}</tr></thead>
          <tbody>
            {rows.map((row) => (
              <Fragment key={row.id}>
                <tr className={detail ? "clickable" : ""}
                    onClick={() => detail && setOpen(open === row.id ? null : row.id)}>
                  {columns.map(([key, , fmt]) => (
                    <td key={key}>{fmt ? fmt(row[key]) : String(row[key] ?? "")}</td>
                  ))}
                </tr>
                {open === row.id && (
                  <tr><td colSpan={columns.length}>{detail(row)}</td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}

function ModelCallDetail({ call }) {
  const [full, setFull] = useState(null);
  return (
    <div>
      {call.thinking && (
        <>
          <div className="muted small">Thinking (summary)</div>
          <div className="thought-text">{call.thinking}</div>
        </>
      )}
      <div className="muted small">Response</div>
      <pre className="log-pre">{call.response_text || "(no text)"}</pre>
      {full ? (
        <>
          <div className="muted small">Prompt (messages sent to the model)</div>
          <Json value={full.prompt} />
        </>
      ) : (
        <button className="small-btn" onClick={() => api.modelCall(call.id).then(setFull)}>Load full prompt</button>
      )}
    </div>
  );
}

function Json({ value }) {
  return <pre className="log-pre">{JSON.stringify(value, null, 2)}</pre>;
}
