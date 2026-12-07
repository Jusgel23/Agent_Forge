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
import RunView from "./RunView.jsx";
import { AgentsPage, ReviewPage } from "./pages/Lists.jsx";
import SystemPage from "./pages/System.jsx";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Toaster } from "sonner";
import { AuthProvider, SignIn, useAuth } from "./auth.jsx";
import SharePage from "./Share.jsx";

const ASSISTANT_KEY = "forge.assistant.open.v2";
// Toasts sit bottom-right, just above the Ask Forge launcher (styles.css moves them up on
// the agent page, where the launcher sits higher).
const TOAST_OFFSET = { bottom: 84, right: 22 };
const PAGE_TITLES = { home: "Home", new: "Build", review: "Review", agents: "My agents", system: "Under the hood" };

function useDashboard() {
  const [dash, setDash] = useState(null);
  const [error, setError] = useState(null);
  const refresh = useCallback(() => api.dashboard().then((d) => { setDash(d); setError(null); }).catch((e) => setError(e.message)), []);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 10000);
    window.addEventListener("forge-data-changed", refresh);   // after a delete (build/Danger.jsx)
    return () => { clearInterval(timer); window.removeEventListener("forge-data-changed", refresh); };
  }, [refresh]);
  return { dash, error, refresh };
}

function useAssistantOpen() {
  const [open, setOpen] = useState(() => localStorage.getItem(ASSISTANT_KEY) === "1");
  useEffect(() => localStorage.setItem(ASSISTANT_KEY, open ? "1" : "0"), [open]);
  return [open, setOpen];
}

// Accounts gate: open mode (no accounts) and signed-in users get the app; once accounts
// exist, everyone else gets the sign-in screen. Any 401 re-checks (see api.js).
// The public share page (#/share/<token>) skips the gate and the shell entirely.
export default function App() {
  const route = useRoute();
  if (route.page === "share") {
    return (
      <>
        <SharePage key={route.parts[0]} token={route.parts[0] ?? ""} embed={route.query.get("embed") === "1"} />
        <Toaster theme="system" position="bottom-right" offset={TOAST_OFFSET} mobileOffset={TOAST_OFFSET} toastOptions={{ className: "toast" }} />
      </>
    );
  }
  return (
    <AuthProvider>
      <Gate />
      <Toaster theme="system" position="bottom-right" offset={TOAST_OFFSET} mobileOffset={TOAST_OFFSET} toastOptions={{ className: "toast" }} />
    </AuthProvider>
  );
}

function Gate() {
  const { status, error, user, reload } = useAuth();
  if (!status) {
    return error
      ? <main className="auth-page"><div className="notice bad">Couldn't reach Agent Forge: {error} <button className="link inline" onClick={reload}>Try again</button></div></main>
      : <main className="auth-page" aria-busy="true" />;
  }
  if (status.login_required && !user) return <SignIn onSignedIn={reload} />;
  return <Shell key={user?.id ?? "open"} role={user?.role ?? "open"} />;
}

function Shell({ role }) {
  // On <html> too, so menus and dialogs (rendered in portals) can hide edit-only actions.
  useEffect(() => {
    document.documentElement.dataset.role = role;
    return () => { delete document.documentElement.dataset.role; };
  }, [role]);
  const route = useRoute();
  const { page, parts, query } = route;
  const { dash, error, refresh } = useDashboard();
  const [assistantOpen, setAssistantOpen] = useAssistantOpen();
  const mainRef = useRef(null);

  // The browser tab names the page; the agent page sets its own (the agent's name).
  const agentPage = page === "agents" && !!parts[0];
  const titleKey = PAGE_TITLES[page] ? page : "home";
  useEffect(() => {
    document.title = agentPage ? "Agent Forge" : `${PAGE_TITLES[titleKey]} · Agent Forge`;
  }, [agentPage, titleKey]);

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
  if (page === "agents" && parts[0]) {
    // One page per agent; unapproved builds keep Review highlighted.
    content = <div className="page detail"><RunView key={parts[0]} runId={parts[0]} section={parts[1]} onChange={refresh} /></div>;
    const status = dash?.builds?.find((b) => b.run_id === parts[0])?.status;
    navPage = !status || status === "approved" ? "agents" : "review";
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
      <a className="skip-link" href="#main" onClick={(e) => { e.preventDefault(); mainRef.current?.focus(); }}>Skip to content</a>
      <div className="app" data-role={role}>
        <Sidebar page={navPage} counts={dash?.counts} builds={dash?.builds} degraded={dash ? dash.health_ok < dash.health.length : false}
                 onSamePage={samePage} />
        <main className="main" id="main" ref={mainRef} tabIndex={-1}>
          {error && !dash && <div className="notice bad">Couldn't reach Agent Forge: {error}</div>}
          {content}
        </main>
        <AssistantPanel open={assistantOpen} onToggle={() => setAssistantOpen((o) => !o)} builds={dash?.builds} />
      </div>
    </Tooltip.Provider>
  );
}
