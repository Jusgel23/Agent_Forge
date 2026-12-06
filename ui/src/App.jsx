// App shell: sidebar on the left, the routed page in the middle, and the floating
// "Ask Forge" assistant. The dashboard payload is fetched here (every 10 s) and shared by
// every page and the sidebar badges.

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import NewBuild from "./NewBuild.jsx";
import { openBuild, useRoute } from "./router.js";
import AssistantPanel from "./shell/AssistantPanel.jsx";
import Sidebar from "./shell/Sidebar.jsx";
import Home from "./pages/Home.jsx";
import { BuildDetail } from "./pages/Builds.jsx";
import { AgentsPage, ReviewPage } from "./pages/Lists.jsx";
import SystemPage from "./pages/System.jsx";
import AgentApp from "./app/AgentApp.jsx";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Toaster } from "sonner";

const ASSISTANT_KEY = "forge.assistant.open.v2";

function useDashboard() {
  const [dash, setDash] = useState(null);
  const [error, setError] = useState(null);
  const refresh = useCallback(() => api.dashboard().then((d) => { setDash(d); setError(null); }).catch((e) => setError(e.message)), []);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 10000);
    return () => clearInterval(timer);
  }, [refresh]);
  return { dash, error, refresh };
}

function useAssistantOpen() {
  const [open, setOpen] = useState(() => localStorage.getItem(ASSISTANT_KEY) === "1");
  useEffect(() => localStorage.setItem(ASSISTANT_KEY, open ? "1" : "0"), [open]);
  return [open, setOpen];
}

export default function App() {
  const route = useRoute();
  const { page, parts, query } = route;
  const { dash, error, refresh } = useDashboard();
  const [assistantOpen, setAssistantOpen] = useAssistantOpen();
  const mainRef = useRef(null);

  // Every route change (a new route object per hash change) starts at the top.
  useEffect(() => { mainRef.current?.scrollTo(0, 0); }, [route]);

  // Clicking the link for the page you're already on: no hash change happens, so show a
  // response instead: back to the top and fresh data.
  const samePage = () => {
    mainRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    refresh();
  };

  const started = (id) => { refresh(); openBuild(id); };

  let content;
  let navPage = page;
  if (page === "builds" && parts[0]) {
    content = <BuildDetail runId={parts[0]} section={parts[1]} onChange={refresh} />;
    navPage = null;
  } else if (page === "agents" && parts[0]) {
    content = <AgentApp key={parts[0]} runId={parts[0]} />;
    navPage = "agents";
  } else if (page === "new") content = <NewBuild onStarted={started} />;
  else if (page === "review") content = <ReviewPage dash={dash} />;
  else if (page === "agents") content = <AgentsPage dash={dash} />;
  else if (page === "system") content = <SystemPage dash={dash} query={query} />;
  else {
    content = <Home dash={dash} onStarted={started} />;
    navPage = "home";
  }

  return (
    <Tooltip.Provider delayDuration={300}>
      <div className="app">
        <Sidebar page={navPage} counts={dash?.counts} degraded={dash ? dash.health_ok < dash.health.length : false}
                 onSamePage={samePage} />
        <main className="main" ref={mainRef}>
          {error && !dash && <div className="notice bad">Couldn't reach Agent Forge: {error}</div>}
          {content}
        </main>
        <AssistantPanel open={assistantOpen} onToggle={() => setAssistantOpen((o) => !o)} builds={dash?.builds} />
        <Toaster theme="dark" position="bottom-center" toastOptions={{ className: "toast" }} />
      </div>
    </Tooltip.Provider>
  );
}
