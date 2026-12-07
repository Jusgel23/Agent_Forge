// Alerts inbox: a bell in the sidebar with an unread dot. Lists things that went wrong
// while you weren't looking (failed schedules and routines, budgets reached). Polls every 30 s.

import { useCallback, useEffect, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { AlertTriangle, Bell, CircleDollarSign, Repeat } from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { displayName } from "../build/Header.jsx";
import { timeAgo } from "../shared.jsx";
import { openAgent } from "../router.js";

const KIND_ICON = { schedule_failed: AlertTriangle, routine_failed: Repeat, budget_reached: CircleDollarSign };

// `agent` is the agent's description (null once the agent is deleted); an object is accepted
// too. The dashboard's builds give the real name when it's known.
function agentName(agent, known) {
  if (known) return known;
  if (!agent) return "A deleted agent";
  if (typeof agent === "string") return displayName({ description: agent });
  if (agent.name) return agent.name;
  return agent.description ? displayName({ description: agent.description }) : "Agent";
}

export function useAlerts() {
  const [data, setData] = useState({ unread: 0, alerts: [] });
  const load = useCallback(() => api.alerts().then(setData).catch(() => {}), []);
  useEffect(() => {
    load();
    const timer = setInterval(load, 30000);
    return () => clearInterval(timer);
  }, [load]);
  const markRead = async (ids = []) => {
    try {
      setData(await api.readAlerts(ids));
    } catch (e) {
      toast.error(e.message);
    }
  };
  return { ...data, load, markRead };
}

export default function AlertsButton({ builds }) {
  const names = Object.fromEntries((builds ?? []).map((b) => [b.run_id, displayName(b)]));
  const { unread, alerts, load, markRead } = useAlerts();
  const [open, setOpen] = useState(false);
  const onOpenChange = (next) => {
    setOpen(next);
    if (next) load();
  };
  const openAlert = (a) => {
    if (!a.read) markRead([a.id]);
    setOpen(false);
    if (a.agent && a.run_id) openAgent(a.run_id);
  };

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button className="icon-btn bell-btn" aria-label={unread ? `Alerts, ${unread} unread` : "Alerts"} title="Alerts">
          <Bell />{unread > 0 && <span className="bell-dot" aria-hidden="true">{unread > 9 ? "9+" : unread}</span>}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="popover alerts-pop" side="top" align="start" sideOffset={8} collisionPadding={12}>
          <div className="alerts-head">
            <span className="pop-title">Alerts</span>
            {unread > 0 && <button className="link inline small" onClick={() => markRead([])}>Mark all as read</button>}
          </div>
          {alerts.length === 0 ? (
            <div className="alerts-empty">
              <Bell aria-hidden="true" />
              <p className="small muted">No alerts. If a scheduled update fails or an agent reaches its budget, you'll see it here.</p>
            </div>
          ) : (
            <ul className="alerts-list">
              {alerts.map((a) => {
                const Icon = KIND_ICON[a.kind] ?? AlertTriangle;
                return (
                  <li key={a.id}>
                    <button className={`alert-row ${a.read ? "" : "unread"}`} onClick={() => openAlert(a)} disabled={!a.agent && a.read}>
                      <Icon className={`alert-icon ${a.kind === "budget_reached" ? "warn" : "bad"}`} aria-hidden="true" />
                      <span className="alert-text">
                        <span className="alert-title">{a.title}</span>
                        {a.body && <span className="alert-body clamp-2">{a.body}</span>}
                        <span className="alert-meta">{agentName(a.agent, names[a.run_id])} · {timeAgo(a.created_at)}</span>
                      </span>
                      {!a.read && <span className="unread-dot" aria-label="unread" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
