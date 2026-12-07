// Tiny hash router: "#/agents/<id>/use" -> { page: "agents", parts: ["<id>", "use"] },
// "#/system?tab=sites" -> query.get("tab") === "sites". The hash survives a refresh.
// Old addresses from earlier versions of the UI are redirected to their new home.

import { useEffect, useState } from "react";

const REDIRECTS = {
  overview: "/",
  home: "/",
  approvals: "/review",
  knowledge: "/system?tab=knowledge",
  sites: "/system?tab=sites",
  activity: "/system?tab=activity",
};

// Old build-page sections -> the agent page's tabs.
const BUILD_TAB_ALIASES = { try: "use", routine: "data", logs: "details" };

function parse(hash) {
  const [path, search = ""] = hash.replace(/^#\/?/, "").split("?");
  // An empty path is Home (page ""). Only an explicit "#/home" redirects; redirecting the
  // empty path to itself would fire no hashchange and leave the old page on screen.
  const [page = "", ...parts] = path.split("/").filter(Boolean);
  return { page, parts, query: new URLSearchParams(search) };
}

// The new address for an old one, or null when the address is current.
function redirectFor({ page, parts, query }) {
  if (REDIRECTS[page]) return REDIRECTS[page];
  // Builds and agents share one page now: #/builds/<id>/<x> -> #/agents/<id>/<tab>.
  if (page === "builds" && parts[0]) {
    const tab = BUILD_TAB_ALIASES[parts[1]] ?? parts[1];
    return `/agents/${parts[0]}${tab ? `/${tab}` : ""}`;
  }
  if (page === "builds" && !parts[0]) {
    const status = query.get("status");
    return `/system?tab=builds${status ? `&status=${status}` : ""}`;
  }
  return null;
}

export function navigate(path) {
  window.location.hash = path.startsWith("/") ? path : `/${path}`;
}

// One page per agent (builds included): #/agents/<id>[/<tab>].
export const agentHref = (runId, tab) => `#/agents/${runId}${tab ? `/${tab}` : ""}`;
export const openAgent = (runId, tab) => navigate(agentHref(runId, tab).slice(1));
export const openBuild = openAgent;

export function useRoute() {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const onChange = () => {
      const next = parse(window.location.hash);
      const target = redirectFor(next);
      if (target) window.location.replace(`#${target}`);
      else setRoute(next);
    };
    onChange();
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
