// One build as a workspace: a sticky header with the one action that matters now, and four
// tabs (Use it, Data & routine, How it works, Details) synced to the URL. Live updates come
// from the server's event stream.

import { useEffect, useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { api } from "./api.js";
import { useTick } from "./shared.jsx";
import DataTab from "./build/DataTab.jsx";
import DetailsTab from "./build/DetailsTab.jsx";
import FeedbackDialog from "./build/FeedbackDialog.jsx";
import Header, { useRetry } from "./build/Header.jsx";
import HowTab from "./build/HowTab.jsx";
import UseTab from "./build/UseTab.jsx";

const TABS = [
  { key: "use", label: "Use it" },
  { key: "data", label: "Data & routine" },
  { key: "how", label: "How it works" },
  { key: "details", label: "Details" },
];
// Older links: #/builds/<id>/try, /routine, /logs
const ALIASES = { try: "use", routine: "data", logs: "details" };

function defaultTab(run) {
  if (run.waiting_for === "answers") return "how";
  if (run.status === "running" && !run.code) return "how";
  return "use";
}

export default function RunView({ runId, section, onChange, onOpenBuild }) {
  const [run, setRun] = useState(null);
  const [feedback, setFeedback] = useState({ open: false, text: "" });
  const [detailsOpen, setDetailsOpen] = useState(section === "logs" ? ["logs"] : []);

  useEffect(() => {
    let lastStatus = null;
    return api.watchRun(runId, (update) => {
      setRun({ ...update, run_id: runId });
      if (update.status !== lastStatus) {
        lastStatus = update.status;
        onChange(); // refresh badges and lists
      }
    });
  }, [runId]);

  // #/builds/<id>/logs opens the Logs item, also when you're already on this build.
  useEffect(() => {
    if (section === "logs") setDetailsOpen((list) => (list.includes("logs") ? list : [...list, "logs"]));
  }, [section]);

  useTick(run?.status === "running" || run?.execution?.state === "running");
  const retry = useRetry(run ?? { run_id: runId });

  if (!run) return <RunSkeleton />;

  const requested = ALIASES[section] ?? section;
  const tab = TABS.some((t) => t.key === requested) ? requested : defaultTab(run);
  // Replace, not push: switching tabs shouldn't fill the back button's history.
  const go = (key) => window.location.replace(`#/builds/${runId}/${key}`);
  const askChanges = (text = "") => setFeedback({ open: true, text });
  const openLogs = () => {
    setDetailsOpen((list) => (list.includes("logs") ? list : [...list, "logs"]));
    go("details");
  };

  return (
    <section className="workspace">
      {run.status === "approved" && (
        <p className="approved-banner">This agent is approved. <a href={`#/agents/${runId}`}>Open it</a> to chat with it and give it new data; this page is for editing.</p>
      )}
      <Header run={run} retry={retry} onAnswer={() => go("how")} onAskChanges={askChanges} onLogs={openLogs} onData={() => go("data")} />

      <Tabs.Root value={tab} onValueChange={go} className="ws-tabs">
        <Tabs.List className="ws-tab-list" aria-label="Build sections">
          {TABS.map((t) => (
            <Tabs.Trigger key={t.key} value={t.key} className="ws-tab">
              {t.label}
              {t.key === "how" && run.waiting_for === "answers" && <span className="tab-dot" aria-label="needs your answers" />}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="use" className="ws-panel"><UseTab runId={runId} run={run} onAskChanges={askChanges} /></Tabs.Content>
        <Tabs.Content value="data" className="ws-panel"><DataTab runId={runId} run={run} /></Tabs.Content>
        <Tabs.Content value="how" className="ws-panel"><HowTab runId={runId} run={run} onOpenBuild={onOpenBuild} /></Tabs.Content>
        <Tabs.Content value="details" className="ws-panel">
          <DetailsTab runId={runId} run={run} open={detailsOpen} onOpenChange={setDetailsOpen} />
        </Tabs.Content>
      </Tabs.Root>

      <FeedbackDialog open={feedback.open} onOpenChange={(open) => setFeedback((f) => ({ ...f, open }))}
                      runId={runId} initialText={feedback.text} reopen={run.status === "approved"} />
    </section>
  );
}

function RunSkeleton() {
  return (
    <section className="workspace">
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
