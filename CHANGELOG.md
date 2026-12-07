# Changelog

## 2026-12-07 — 1df171d
**What changed:** Added per-agent models and budgets, alerts, versions with restore, tests, ratings, live runs with Stop, charts and file outputs, a key vault, delivery to Slack/webhook/email, publishing (share link, API key, webhook, MCP), big-document search, accounts and roles, a workflow canvas, light/dark themes, general templates, and safe deletes; then fixed the issues from a hands-on UX review (one agent page, one name per agent, spend that survives deletion, consistent numbers, and a visual polish pass).
**Why:** The user asked to go beyond industry standard and then to fix everything a reviewer agent found while clicking through the app.
**Files:** `api/app/evals.py`, `api/app/integrations.py`, `api/app/deletion.py`, `ui/src/RunView.jsx`, `ui/src/canvas/Canvas.jsx` and 90 more

## 2026-12-06 — a266d76
**What changed:** Approved agents got their own app page: a chat with follow-ups and pinned answers for ask-anything agents, or a live report card with Refresh, history, schedules and Home cards for single-purpose agents; questions can be added to the routine in one click, and every agent now declines off-topic requests.
**Why:** The user wanted building and using an agent separated, with a chat for data agents and a simpler card for narrowly scoped ones (an Oilers agent had answered a pasta question).
**Files:** `api/app/chats.py`, `api/app/reports.py`, `ui/src/app/AgentApp.jsx`, `ui/src/app/Chat.jsx`, `ui/src/app/ReportView.jsx` and more

## 2026-12-06 — 37a5950
**What changed:** Builds can work on uploaded PDF/CSV/XLSX files (add more files or new versions later), ask follow-up questions when a request is vague, expose run settings as a form, and run saved routines after each data update; answers render as formatted tables and text, and the build page became a simpler workspace with tabs.
**Why:** The user wanted agents built around their own spreadsheets (e.g. a golf scorecard updated after each round), more interactive builds, and a cleaner, simpler UI.
**Files:** `api/app/files.py`, `api/app/clarifier.py`, `api/app/routines.py`, `api/app/workflow.py`, `ui/src/RunView.jsx` and 44 more

## 2026-12-05 — ea4db75
**What changed:** New, simpler dashboard UI (Home, Review, My agents, Under the hood; guided build page; workflow diagrams; streaming Ask Forge assistant), a dashboard API and Forge Assistant backend, and LangGraph for every workflow: approval follow-ups, Try it runs and docs ingest are graphs, and Agent Forge can now generate LangGraph workflows whose steps are Pydantic AI agents.
**Why:** The user wanted an Archon-style dashboard that's simple to use, assistant replies that stream as plain text, and all workflows built on LangGraph.
**Files:** `ui/src/RunView.jsx`, `ui/src/pages/Home.jsx`, `api/app/assistant.py`, `api/app/dashboard.py`, `api/app/workflow.py` and 40 more

## 2026-12-05 — e3722b4
**What changed:** Added a knowledge graph of the sites, endpoints and capabilities that approved, validated agents used; every new build first looks up matching knowledge and hands it to the planner and coder, and the UI shows what matched.
**Why:** So new workflows reuse proven data sources (e.g. an Oilers agent reusing the NHL endpoints the Flames agent proved) instead of rediscovering them.
**Files:** `api/app/knowledge.py`, `db/init/08_knowledge_graph.sql`, `api/app/workflow.py`, `ui/src/Knowledge.jsx`, `api/app/main.py` and 9 more

## 2026-12-05 — f2734bf
**What changed:** Added the egress registry: when you approve a build whose current revision ran successfully, the sites its code uses are registered, every agent can reach them, and the planner is told about them; a new Sites page lists and removes them.
**Why:** Once a site is proven safe and working in an approved workflow, other agents should be able to use it without rediscovering it.
**Files:** `api/app/registry.py`, `db/init/07_egress_registry.sql`, `api/app/workflow.py`, `ui/src/SitesView.jsx`, `api/app/allowlist.py` and 8 more

## 2026-12-05 — 99bda65
**What changed:** Built agents can now reach any host written as a URL in their own code, allowed per run by a new token-checking egress proxy, and the planner is free to pick any keyless public API; the Try it panel shows which sites a run can reach.
**Why:** A Calgary Flames agent couldn't get live scores because the allowlist only had four sites; the user wanted the tool to work out and allow the sites an agent needs.
**Files:** `egress/proxy.py`, `api/app/allowlist.py`, `api/app/executor.py`, `sandbox/server.py`, `docker-compose.yml` and 9 more

## 2026-12-05 — 037271d
**What changed:** Every Run / Ask now records a trace of what the built agent did (thinking, tool calls and results, retries, answer, tokens), shown as a timeline in the UI and returned by the MCP run_agent tool; run costs count toward the build total.
**Why:** To see how a built agent behaves when it runs, not just its final output, and to debug crashes step by step.
**Files:** `sandbox/trace_run.py`, `ui/src/RunTrace.jsx`, `api/app/executor.py`, `api/app/logs.py`, `db/init/06_run_trace.sql` and 8 more

## 2026-12-05 — a888c1f
**What changed:** The UI now shows Claude's summarized thinking for every model call, estimated cost per call and per build, a zip export of the agent, and lets you ask a built agent your own question instead of running its main().
**Why:** To see how Agent Forge reasons, what builds cost on the paid API, use agents outside Agent Forge, and test edge cases.
**Files:** `ui/src/Thinking.jsx`, `ui/src/RunView.jsx`, `api/app/models.py`, `api/app/export.py`, `sandbox/ask.py` and 12 more

## 2026-12-05 — a35c59f
**What changed:** Docs-search embeddings now run inside the api container (fastembed), and Ollama is removed completely: services, volume, image and GPU overlay. The docs now include the Pydantic AI Anthropic model page instead of the Ollama one.
**Why:** With every agent on Claude, Ollama only served a small embedding model but cost about 9 GB of disk and two containers.
**Files:** `api/app/embeddings.py`, `api/app/ingest.py`, `db/init/04_embed_model.sql`, `docker-compose.yml`, `api/Dockerfile` and 6 more

## 2026-12-05 — 594f674
**What changed:** Added the MCP server so Claude Code and Claude Desktop can build, review, run and approve agents through Agent Forge, and fixed the web UI returning "Bad Gateway" after the api container was recreated.
**Why:** Step 5b of the brief (coding tools can call Agent Forge), plus a bug found when the user tried to create an agent.
**Files:** `mcp/server.py`, `mcp/Dockerfile`, `docker-compose.yml`, `ui/nginx.conf`, `README.md`

## 2026-12-05 — 689e42b
**What changed:** Added the web UI (live progress, feedback, log viewer), real agent runs in the sandbox through an allowlist proxy, resume/retry/reopen for builds, a fix that stops sandboxed code reaching the api, and moved every agent from local Ollama models to Claude Opus 5.5.
**Why:** Step 5a, plus the goal that Agent Forge must actually run the agents it builds; local models on this CPU-only PC were too slow and couldn't make tool calls.
**Files:** `ui/src/RunView.jsx`, `api/app/workflow.py`, `api/app/models.py`, `api/app/executor.py`, `docker-compose.yml` and 32 more

## 2026-12-05 — 16291ab
**What changed:** Feedback now goes through a router to prompt, tools and agent specialists that each revise only their part of the file; a deterministic merge splices the parts back in, falling back to the full coder when it can't.
**Why:** Step 4, built lighter for CPU: smaller outputs make revisions about twice as fast, and focused specialists landed a fix the full coder missed twice.
**Files:** `api/app/specialists.py`, `api/app/merge.py`, `api/app/workflow.py`, `api/app/prompts.py`, `README.md`

## 2026-12-05 — ff859ee
**What changed:** Added the LangGraph build workflow (reasoner, doc retrieval, coder, sandbox check, pause for feedback, revise until approved), a locked-down sandbox container that checks generated code, and background builds with feedback endpoints.
**Why:** Step 3: turn single-shot code generation into the plan, write, check, review loop from the project brief.
**Files:** `api/app/workflow.py`, `sandbox/check.py`, `sandbox/server.py`, `api/app/main.py`, `docker-compose.yml` and 13 more

## 2026-12-05 — 3b01284
**What changed:** Added the docs ingest job (Pydantic AI and LangGraph docs chunked, embedded and stored in `docs.chunks`) and retrieval for the coder: top doc sections are injected before every build, plus a `search_docs` tool.
**Why:** Step 2: local models know older library versions; grounding the coder in current docs improves the code it writes.
**Files:** `api/app/ingest.py`, `api/app/coder.py`, `api/app/docs_search.py`, `api/app/embeddings.py`, `db/init/02_docs.sql` and 6 more

## 2026-12-05 — 3caac83
**What changed:** Added the Docker Compose stack (Postgres with pgvector, Ollama, model pull, FastAPI api), a Pydantic AI coder agent that writes agent code from a description, and a Postgres `logs` schema that records every run and model call by run ID.
**Why:** Step 1 of the Agent Forge build order: one working agent with end-to-end logging before adding RAG and the LangGraph workflow.
**Files:** `docker-compose.yml`, `db/init/01_schema.sql`, `api/app/coder.py`, `api/app/models.py`, `api/app/logs.py` and 10 more

## 2026-12-05 — f58d138
**What changed:** Created the repository with a README.
**Why:** Project start.
**Files:** `README.md`
