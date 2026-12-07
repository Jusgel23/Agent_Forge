// One page per agent, from first build to daily use (#/agents/<id>/<tab>): a sticky header
// with the one action that matters now, and tabs synced to the URL. Use (chat or report card
// once approved, "Try it" before), Tests, Data & routine, How it works, Versions, Details.
// Live updates come from the server's event stream.

import { useEffect, useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { PanelRight } from "lucide-react";
import { toast } from "sonner";
import { api } from "./api.js";
import { agentHref, navigate } from "./router.js";
import { useTick } from "./shared.jsx";
import AgentUse, { useRail } from "./app/AgentApp.jsx";
import { useChat } from "./app/Chat.jsx";
import DataTab from "./build/DataTab.jsx";
import DetailsTab from "./build/DetailsTab.jsx";
import FeedbackDialog from "./build/FeedbackDialog.jsx";
import Header, { displayName, useRetry } from "./build/Header.jsx";
import HowTab from "./build/HowTab.jsx";
import TestsTab from "./build/TestsTab.jsx";
import UseTab from "./build/UseTab.jsx";
import VersionsTab from "./build/VersionsTab.jsx";

const TABS = ["use", "tests", "data", "how", "versions", "details"];
const LABELS = { use: "Use", tests: "Tests", data: "Data & routine", how: "How it works", versions: "Versions", details: "Details" };
// Older section names
const ALIASES = { try: "use", routine: "data", logs: "details" };

function defaultTab(run) {
  if (run.waiting_for === "answers" || run.status === "awaiting_answers") return "how";
  if (run.status === "running" && !run.code) return "how";
  return "use";
}

export default function RunView({ runId, section, onChange }) {
  const [run, setRun] = useState(null);
  const [feedback, setFeedback] = useState({ open: false, text: "" });
  const [detailsOpen, setDetailsOpen] = useState(section === "logs" ? ["logs"] : []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const chat = useChat(runId);
  const rail = useRail(run, chat);

  useEffect(() => {
    let lastStatus = null;
    return api.watchRun(runId, (update) => {
      setRun((prev) => ({ ...update, run_id: runId, ...(prev?.renamed && !update.name ? { name: prev.name, display_name: prev.display_name, renamed: true } : {}) }));
      if (update.status !== lastStatus) {
        lastStatus = update.status;
        onChange(); // refresh badges and lists
      }
    });
  }, [runId]);

  // The browser tab shows the agent's name.
  const title = run ? displayName(run) : null;
  useEffect(() => {
    if (!title) return;
    const before = document.title;
    document.title = `${title} · Agent Forge`;
    return () => { document.title = before; };
  }, [title]);

  // #/agents/<id>/logs opens the Logs item, also when you're already on this agent.
  useEffect(() => {
    if (section === "logs") setDetailsOpen((list) => (list.includes("logs") ? list : [...list, "logs"]));
  }, [section]);

  useTick(run?.status === "running" || run?.execution?.state === "running");
  const retry = useRetry(run ?? { run_id: runId });

  if (!run) return <RunSkeleton />;

  const approved = run.status === "approved";
  const requested = ALIASES[section] ?? section;
  const tab = TABS.includes(requested) ? requested : defaultTab(run);
  // Replace, not push: switching tabs shouldn't fill the back button's history.
  const go = (key) => window.location.replace(agentHref(runId, key));
  const askChanges = (text = "") => setFeedback({ open: true, text });
  const openLogs = () => {
    setDetailsOpen((list) => (list.includes("logs") ? list : [...list, "logs"]));
    go("details");
  };
  const applySettings = (agent) => setRun((r) => ({ ...r, agent: { ...r.agent, ...agent } }));
  const renamed = (name) => setRun((r) => ({ ...r, name, display_name: name, renamed: true }));
  const setMode = async (mode) => {
    try {
      applySettings(await api.agentSettings(runId, { mode }));
      toast.success(mode === "report" ? "Showing as a report card" : mode === "ask" ? "Showing as a chat" : "The plan decides how it's shown");
    } catch (e) {
      toast.error(e.message);
    }
  };
  const useApp = approved && tab === "use";
  const railToggle = useApp && rail.hasPanel && (
    <button className={`icon-btn rail-toggle ${rail.show ? "on" : ""}`} onClick={() => rail.setRail(!rail.rail)}
            aria-pressed={rail.show} aria-label={rail.show ? "Hide side panel" : "Show side panel"} title="Data, every update, pinned"><PanelRight /></button>
  );

  return (
    <section className={`workspace agent-page ${useApp ? "using" : ""}`}>
      <Header run={run} retry={retry} chat={chat} extra={railToggle} onAnswer={() => go("how")} onAskChanges={askChanges} onLogs={openLogs}
              onData={() => go("data")} onSettings={applySettings} onMode={setMode} onRenamed={renamed}
              settingsOpen={settingsOpen} setSettingsOpen={setSettingsOpen} />

      <Tabs.Root value={tab} onValueChange={go} className="ws-tabs">
        <Tabs.List className="ws-tab-list" aria-label="Agent sections">
          {TABS.map((key) => (
            <Tabs.Trigger key={key} value={key} className="ws-tab">
              {key === "use" && !approved ? "Try it" : LABELS[key]}
              {key === "how" && run.waiting_for === "answers" && <span className="tab-dot" aria-label="needs your answers" />}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="use" className="ws-panel">
          {approved
            ? <AgentUse runId={runId} run={run} chat={chat} rail={rail} onSettings={applySettings} onOpenSettings={() => setSettingsOpen(true)} />
            : <UseTab runId={runId} run={run} onAskChanges={askChanges} />}
        </Tabs.Content>
        <Tabs.Content value="tests" className="ws-panel"><TestsTab runId={runId} run={run} /></Tabs.Content>
        <Tabs.Content value="data" className="ws-panel"><DataTab runId={runId} run={run} /></Tabs.Content>
        <Tabs.Content value="how" className="ws-panel"><HowTab runId={runId} run={run} onOpenBuild={(id) => navigate(`/agents/${id}`)} /></Tabs.Content>
        <Tabs.Content value="versions" className="ws-panel"><VersionsTab runId={runId} run={run} /></Tabs.Content>
        <Tabs.Content value="details" className="ws-panel">
          <DetailsTab runId={runId} run={run} open={detailsOpen} onOpenChange={setDetailsOpen} />
        </Tabs.Content>
      </Tabs.Root>

      <FeedbackDialog open={feedback.open} onOpenChange={(open) => setFeedback((f) => ({ ...f, open }))}
                      runId={runId} initialText={feedback.text} reopen={approved} />
    </section>
  );
}

function RunSkeleton() {
  return (
    <section className="workspace agent-page">
      <div className="build-header">
        <div className="build-header-row">
          <span className="skeleton" style={{ width: 36, height: 36, borderRadius: 10 }} />
          <div className="build-header-main">
            <span className="skeleton" style={{ width: "45%", height: 20 }} />
            <span className="skeleton mt" style={{ width: "25%", height: 12 }} />
          </div>
        </div>
      </div>
      <div className="ws-panel"><span className="skeleton" style={{ height: 220 }} /></div>
    </section>
  );
}
