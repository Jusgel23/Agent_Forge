# Agent Forge

An AI agent that builds other AI agents (inspired by the original Python version of Archon).
Everything runs in Docker. The agents use Claude (Anthropic API); docs search uses a small
embedding model that runs inside the api container (no local LLMs, no GPU needed).

**What it does.** Describe an agent in plain English. Agent Forge checks what it already knows,
plans it, writes it with the current Pydantic AI docs, checks it in a locked-down sandbox, and waits
for you. You can **run it for real**, ask it questions, give feedback until it's right, and approve it.
Simple jobs become a single Pydantic AI agent; jobs with stages become a **LangGraph workflow** whose
steps are Pydantic AI agents. Everything is logged to Postgres.

## LangGraph

Every workflow in Agent Forge is a LangGraph graph, checkpointed in Postgres (schema `langgraph`):

```
Build (api/app/workflow.py)
START -> lookup -> clarify --+-- unclear --> ask_user (interrupt: your answers) --> clarify
                             +-- clear --> reasoner -> retrieve -> coder -> check --+-- failed, retries left --> coder
                                                             +-- otherwise --> human_review
human_review (interrupt: waits for you) --+-- approved --> register_sites -> learn -> END
                                          +-- feedback --> route
route --+-- "rewrite" --> coder
        +-- prompt / tools / agent specialists (only those needed, in parallel)
              --> merge --+-- merged --> check
                          +-- couldn't merge --> coder

Try it run (api/app/executor.py)   START -> tryit_prepare -> tryit_execute -> tryit_record -> END
Chat (api/app/chats.py)            START -> chat_prepare -> chat_execute -> chat_record -> END
Report (api/app/reports.py)        START -> report_prepare -> report_execute -> report_record -> END  (+ a scheduler loop)
Tests (api/app/evals.py)           START -> eval_prepare -> eval_case (loops per test) -> eval_record -> END
Routine (api/app/routines.py)      START -> routine_prepare -> routine_step (loops per step) -> routine_record -> END
Docs ingest (api/app/ingest.py)    START -> load_index -> process_pages -> prune -> END (per source)
```

Pydantic AI runs the individual agents inside the nodes (planner, coder, router, specialists).
Because every step is checkpointed, a build can pause for review indefinitely, resume after an api
restart, be retried from the failed step, or be reopened after approval.

**Generated workflows.** The planner picks a shape: "single agent" for lookups and simple answers,
or "workflow: step -> step -> step" when a job has distinct stages (gather, analyze, write). The
coder then writes a LangGraph `StateGraph` (compiled as `graph`) whose nodes call Pydantic AI agents.
Every generated file has `ask(question)` and `main()`. The sandbox recognises compiled graphs and
records their shape (shown as a diagram on the build page), and run traces tag each step with the
graph node and agent that ran it.

**Specialists.** The router (a short model call) decides which parts your feedback is about. Each
specialist sees only its part of the file and returns only that part. `merge.py` splices the parts
back in without a model call, applying only definitions that actually changed; anything it can't
merge falls back to a full rewrite by the coder.

## Layout

```
docker-compose.yml        the whole stack
.env.example              config: API key, model names; copy to .env
egress/                   egress proxy (proxy.py, stdlib Python): the sandbox's only way out during runs.
                          allowlist = default sites; plus, per run, the hosts written in the agent's code
gateway/                  sandbox-gateway (tinyproxy): the api's one-way door into the sandbox
db/init/01_schema.sql     pgvector + the "logs" schema (runs once, on first start)
db/init/02_docs.sql       docs.chunks: doc text + embeddings
db/init/03_langgraph.sql  schema for LangGraph's saved workflow state
db/init/04_embed_model.sql ... 17_accounts.sql  later schema additions
sandbox/                  checker container: server.py (HTTP), check.py (syntax, names, import, structure),
                          trace_run.py (runs main() or asks a question, records the run trace)
mcp/                      MCP server (server.py): Agent Forge as tools for Claude Code / Claude Desktop
ui/                       React (Vite) app, built to static files and served by nginx (nginx.conf
                          forwards /api/* to the api). src/: App + shell/ (sidebar, assistant),
                          pages/ (Home, Review, My agents, Under the hood), RunView (build page),
                          WorkflowGraph, RunTrace, Thinking, Knowledge, charts/
api/
  Dockerfile, requirements.txt
  app/
    config.py   settings from env vars
    db.py       Postgres connection pool
    logs.py     functions that write logs.* rows; run_id carried in a context variable
    models.py   LoggedModel: wraps the Claude model, logs every model call; per-role effort
    prompts.py  all agent prompts, plus exact field lists for free APIs
    reasoner.py the planning agent
    coder.py    the coder agent, doc retrieval, search_docs tool, prompt building
    specialists.py  feedback router + prompt/tools/agent specialists, per-specialist code views
    merge.py    splices specialist output into the file (no model call)
    workflow.py the LangGraph graph: nodes, routing, pause/resume, Postgres checkpointer
    sandbox_client.py  sends code to the sandbox for checking, logs the result
    executor.py runs a build's code for real in the sandbox (Run button), logs the result
    allowlist.py tells the agents which sites a run can reach (reads egress/allowlist)
    export.py   builds the download zip (agent.py, requirements.txt, README.md)
    registry.py egress registry: sites validated by approved agents
    files.py    uploaded documents: store, profile, new versions, hand to builds and runs
    clarifier.py asks follow-up questions when a request is vague
    chats.py    chat with an agent on its app page (follow-ups keep context)
    agentcfg.py model per agent, budgets, alerts
    evals.py    tests: storage, suggestions, the test-runner graph, compare versions
    ratings.py  👍/👎 and "Improve from feedback"
    integrations.py keys (vault), destinations and delivery, publishing
    templates.py starter templates
    auth.py     accounts, sessions, roles
    reports.py  report cards: refresh, schedules, Home cards, history
    routines.py saved steps that run after each file update (a LangGraph graph)
    knowledge.py knowledge graph: extract on approval, two-stage lookup for new builds
    ingest.py   the ingest job: download docs, chunk, embed, store (python -m app.ingest)
    embeddings.py  text -> vectors (fastembed, in-process; model baked into the image)
    docs_search.py similarity search over docs.chunks
    dashboard.py numbers for the UI (health, spend, builds, activity, charts) in one call
    assistant.py Forge Assistant: chat agent with tools over Agent Forge (streams replies)
    main.py     FastAPI routes
```

## Run it

```powershell
copy .env.example .env      # then open .env and set ANTHROPIC_API_KEY
docker compose up -d --build
```

Get a key at https://platform.claude.com/settings/keys. Put it only in `.env` (git-ignored); the
api reads it straight from that file, so a stale `ANTHROPIC_API_KEY` set in Windows can't override it.
Models are set per role in `.env` (`CHAT_MODEL` for Agent Forge's agents, `AGENT_MODEL` for the agents
it builds; both default to `claude-opus-5-5`). Optionally set `AGENT_RUN_API_KEY` to a separate key
with a low spend limit: generated agents hold that key while they run.

Then open **http://localhost:3000**:

- **Home**: type what you want to build and press Start. Below: **Needs your attention** (builds
  ready for review, or ones that stopped) and **Your agents** (approved ones, with Try it and Download).
- **The build page** walks you through it: **1 What it will do** (the plan, and for workflows a
  diagram of the steps), **2 Try it** (run it, or ask it a question; see the answer and, under
  "See how it got this answer", every step, tool call and thinking), **3 Happy with it?** (Approve,
  or say what to change; specific instructions work best). **Details** (closed by default) has the
  code with Copy and Download .zip, the safety check, the sites it can reach, what it already knew,
  Claude's thinking, and the full logs.
- **Review** and **My agents** list builds waiting on you and your approved agents.
- **Under the hood**: Insights (token, spend and cost-by-role charts), Activity, Knowledge, Sites,
  All builds, and System (service health and integrations).
- **Ask Forge** (bottom right): a chat assistant that can tell you what needs review, explain a
  build, check spend, search what Agent Forge knows, or start a build. Replies stream in as plain text.

Approved builds can be reopened with more feedback; failed or interrupted builds can be retried from
where they stopped. Statuses: Building, Ready for review, Done, Needs fixing. The spend line uses
`MONTHLY_BUDGET_USD` from `.env` (default 25).

The same API is at http://localhost:8000/docs (`POST /runs`, `GET /runs/{id}`, `GET /runs/{id}/events`
for live updates, `POST /runs/{id}/feedback`, `GET /dashboard`, `POST /assistant/stream`).

A first pass takes under a minute; a revision a few seconds to a minute.

**Sandbox.** Every revision is checked offline: syntax, undefined names, imports, an Agent and an
async `main()` exist (an Agent or a compiled LangGraph graph), no empty `output_type=BaseModel`. **Run** executes the agent for real with
network access only through the egress proxy, which allows:
- the default sites in `egress/allowlist` (the Claude API, Wikipedia, Open-Meteo, TVmaze),
- the **egress registry**: sites validated by approved agents, available to every agent, and
- **every host written as a URL in that agent's code**, automatically, for that run only. So agents
  can use any free public API (the planner picks one, e.g. the NHL's `api-web.nhle.com`), and the
  Try it panel shows exactly which sites a run can reach.

A site joins the registry when you **approve a build whose current revision ran successfully**
and uses the site. The planner and coder are then told about it as a proven option. The **Sites
agents can reach** list (Under the hood > Sites) shows the registry, where each site came from, and lets you remove
one (removed sites aren't re-added automatically).

URLs the code builds at runtime, internal names (`db`, `api`, ...) and raw IP addresses are always
refused. The sandbox can't reach the db or the api; the api reaches the sandbox only through
`sandbox-gateway`.

## Reliability, reach and control

**Model per agent.** Each agent runs on Fast (Haiku), Balanced (Sonnet) or Best (Opus), or
Automatic: report agents and simple agents use Fast, agents on your files or multi-step
workflows use Balanced. A simple report costs about $0.0006 on Fast versus $0.03 on Opus.

**Budgets and alerts.** An optional monthly budget per agent: runs pause when it's reached.
Scheduled runs also pause at `MONTHLY_BUDGET_USD`. Alerts (bell in the sidebar) report failed
schedules, failed routines, failed deliveries and budgets reached (`files.alerts`).

**Versions.** Every version of an agent's code is kept (`files.versions`; older builds are
recovered from LangGraph checkpoints). Compare code (diff) or answers (ask two versions the same
question side by side), and restore any version: it comes back as a new version, is re-checked
in the sandbox and waits for review.

**Tests (evals).** Save test questions with what a good answer must do, in plain English.
They run automatically on every new version that passes the sandbox check, and on demand.
Claude judges each answer (pass/fail with a reason), and the review screen shows the score and
which tests got worse. "Suggest tests" drafts some from the plan.

**Ratings.** 👍/👎 on any answer, with an optional note. "Improve from feedback" sends the 👎
notes as feedback and builds a new version (which runs the tests). Any answer can become a test.

**Live runs, Stop and charts.** While an agent runs you see what it's doing (tools called,
results, writing), and can stop it. Agents can draw charts with matplotlib (saved to
`AGENT_OUTPUT_DIR`); they're shown with the answer and served at `/outputs/<id>`.

**Big documents.** Uploaded PDFs are indexed once (page-aware chunks plus embeddings), and
generated agents search them semantically with the built-in `forge_docs` library
(`search_documents`, `read_pages`, `list_documents`), citing pages. Exports include it.

**Keys.** Store API keys (Under the hood → Keys), encrypted at rest; values are never shown
again. An agent gets only the keys its code names (`os.environ["NAME"]`), and the planner is told
which key names exist, so agents can use services that need a key.

**Deliver results.** Send report updates, routine reports and webhook-triggered answers to
Slack (incoming webhook), any webhook URL, or email (SMTP). Deliveries are logged; failures raise
an alert.

**Publish.** Per agent: a share link (a minimal public chat page), a private API key for
`POST /v1/agents/{id}/ask` (shown once, stored hashed), and a webhook trigger URL
(`POST /hooks/{token}`) that runs the agent from anywhere and delivers the result. In Claude
Code / Desktop, the MCP server's `list_agents` and `ask_agent` tools use your agents directly.

**Templates.** Starter templates on Home (spreadsheet Q&A, PDF assistant, weekly report, daily
sports card, weather brief, topic explainer, what to watch, multi-step analysis).

**Accounts.** Agent Forge is open until you create the first account (that account is an admin).
After that, the web UI requires signing in. Roles: admin (everything, including people), member
(build and use agents), viewer (use agents only). Passwords are hashed with scrypt; sessions are
HttpOnly cookies. Internal callers (MCP server, egress proxy) don't go through nginx and aren't
affected, so when deploying, publish only the ui port.

## Questions, run settings and routines

**Questions before building.** If a request is vague ("provide insight on golf stats"), the
`clarify` step asks up to 3 questions with suggested answers (click one or type your own), and
asks again if needed (up to 3 rounds). Clear requests go straight to planning. Your answers go to
the planner, coder and specialists.

**Run settings.** When an agent needs a value that changes between runs (a round, a name, a
date), the planner lists it under Inputs and the code defines `class Inputs(BaseModel)` with
defaults. Try it shows these as a form; `POST /runs/{id}/execute {"inputs": {...}}`.

**Routines ("After each update").** Save a list of steps on a build (e.g. "Summarize my newest
round", "Compare it to my average", "What should I practice this week?"). **Upload new version**
replaces one of the build's files (stored under the original name, so the agent finds it), reports
what changed ("added column R 10", or a warning if a column the agent may use disappeared), and
runs the steps. Each step is told what the earlier steps answered. You can also **Run now**.
Results, with each step's answer, trace and cost, are kept in `files.routine_runs`.

**Chat with your agent.** Approved agents get their own app page (`#/agents/<id>`): a
conversation with the agent (follow-ups work: each question is sent with the last few
exchanges), its data and routine on the side, and pinned answers. **Ask this after every update**
adds a question you asked to the routine. **Edit agent** goes back to the build workspace.
Messages are stored in `files.chat_messages` (`GET|POST /runs/{id}/chat`).

**Report agents.** Agents that do one fixed job (next game, today's weather) get a live card
instead of a chat: **Refresh** runs the agent's `main()`, a **schedule** (every N hours, or daily
at a time in your time zone) runs it automatically, **Show on Home** puts the card on Home, and
past results are kept as history (`files.report_runs`). Which page an agent gets comes from your
choice, the planner's `Use:` line, or a guess (no files and no run settings = report). Scheduled
runs pause automatically once the month's spend reaches `MONTHLY_BUDGET_USD`. Every agent is
also told to stay on its job and decline unrelated requests.

## Your documents (PDF, CSV, XLSX)

Attach files when you start a build (up to 20 MB each). Agent Forge profiles each one: sheets,
columns, types and a few sample rows for spreadsheets; page count and opening text for PDFs.
The planner and coder see only that profile, so they design around your real columns. The
generated agent loads the files from `AGENT_FILES_DIR` (default `./data`) and gets tools to
filter and aggregate tables with pandas, or search and read PDF pages with pypdf.

Files are stored in the `uploads` Docker volume (metadata in `files.uploads`). The sandbox gets
a copy for each check and run, still with no network beyond the allowed sites. **Download .zip**
includes them in `data/`, so the exported agent runs as is. Scanned PDFs (images without text)
aren't supported yet.

## Knowledge graph

Every approved build whose current revision ran successfully teaches Agent Forge what it used:

```
(agent) -USES-> (endpoint) -ON-> (site)          stored in Postgres: kg.nodes, kg.edges
   |                |
   +--HAS--> (capability) <--PROVIDES--+          e.g. "NHL game scoring summary"
```

Claude extracts the sites, endpoints (URL template, purpose, fields read) and capabilities from the
code; capability, endpoint and agent nodes get embeddings. **Every new build starts with `lookup`**:
it finds candidates by meaning, a quick Claude call keeps only the ones that genuinely fit, and the
matches go to the planner and coder as proven resources (shown on the build as "What we already knew").
The Sites page shows the graph, a search box to try the lookup, and **Rebuild from approved builds**.

## Use it from Claude Code (MCP)

The `mcp` service exposes Agent Forge as MCP tools at http://localhost:8100/mcp. Add it once:

```powershell
claude mcp add --transport http agent-forge http://localhost:8100/mcp
```

Then ask Claude Code things like *"use agent-forge to build an agent that ..."*. Tools:

| Tool | What it does |
|---|---|
| `create_agent(description)` | Plan, write and check a new agent; waits for the first version |
| `get_build(run_id)` / `list_builds()` | Status, plan, code, sandbox check, last run |
| `send_feedback(run_id, feedback)` | Revise (also reopens approved builds); waits for the new revision |
| `run_agent(run_id, question?)` | Run the latest code for real (or ask it a question); returns output or crash |
| `approve(run_id)` / `retry_build(run_id)` | Finish a build / continue a failed one |

It's a thin layer over the api, like the UI, so everything is logged the same way and builds
show up in the web UI too.

## Docs (RAG)

The `ingest` service runs on every `up`: it downloads the Pydantic AI and LangGraph docs,
splits them into ~2,000-character chunks, embeds them, and stores them in `docs.chunks`.
The first run takes about 30 minutes on CPU. After that it only embeds what changed (seconds).
Embeddings come from `nomic-embed-text-v1.5` (quantized, 130 MB) running in the container via
fastembed. Each chunk records which model embedded it, so changing the model is safe: re-run
ingest with the new one and searches only compare chunks from the same model.
Run it by hand any time: `docker compose run --rm ingest`. Which pages it keeps is set by
`SOURCES` in `api/app/ingest.py`.

Before each build, the api searches the docs for the request and puts the best sections in
the coder's prompt (logged as tool `auto_retrieval`). The coder can also call `search_docs`.

## Logs in SQL

```powershell
docker compose exec db psql -U forge
```

```sql
SELECT run_id, status, started_at, finished_at, left(description, 60) FROM logs.runs ORDER BY started_at DESC;
SELECT * FROM logs.timeline WHERE run_id = '<id>' ORDER BY at;          -- everything in one build, in order
SELECT agent, model, latency_ms, input_tokens, output_tokens, cost_usd, thinking FROM logs.model_calls WHERE run_id = '<id>';
SELECT sum(cost_usd) FROM logs.model_calls WHERE created_at > now() - interval '1 day';   -- spend today (est.)
SELECT tool, args, result FROM logs.tool_calls WHERE run_id = '<id>';      -- what docs it retrieved
SELECT node, status, started_at, finished_at FROM logs.graph_steps WHERE run_id = '<id>' ORDER BY id;
SELECT command, exit_code, cost_usd, stderr FROM logs.sandbox_results WHERE run_id = '<id>';   -- checks and runs
SELECT jsonb_array_length(trace) FROM logs.sandbox_results WHERE trace IS NOT NULL;       -- run traces
SELECT host, description, removed FROM egress.sites;                                        -- egress registry
SELECT kind, name, description FROM kg.nodes ORDER BY kind;                                  -- knowledge graph
SELECT feedback, approved FROM logs.feedback WHERE run_id = '<id>';
SELECT * FROM logs.errors ORDER BY created_at DESC LIMIT 5;
SELECT source, count(*) FROM docs.chunks GROUP BY source;                   -- what's ingested
```

Postgres is also on `localhost:5432` (user/password/db `forge`) for a GUI client.

## Reset

`docker compose down -v` deletes the database (logs, builds, ingested docs). Use it after
editing a `db/init/*.sql` file, or apply that one file by hand:
`docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/<file>.sql`
