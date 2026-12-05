# Agent Forge

An AI agent that builds other AI agents (inspired by the original Python version of Archon).
Everything runs in Docker. The agents use Claude (Anthropic API); docs search uses a small
embedding model that runs inside the api container (no local LLMs, no GPU needed).

**Status: all 5 steps done (web UI, MCP server) on Claude.** Describe an agent; a LangGraph workflow plans it, writes it
(using the current Pydantic AI docs), checks it in a locked-down sandbox, then pauses for your
feedback. You can **run the agent for real** in the sandbox. Feedback goes to specialist agents
that revise only the parts it touches, until you approve. Everything is logged to Postgres.

```
START -> lookup -> reasoner -> retrieve -> coder -> check --+-- failed, retries left --> coder
                                                   +-- otherwise --> human_review
human_review (waits for you) --+-- approved --> END
                               +-- feedback --> route
route --+-- "rewrite" --> coder
        +-- prompt / tools / agent specialists (only those needed, in parallel)
              --> merge --+-- merged --> check
                          +-- couldn't merge --> coder
```

**Specialists (step 4).** The router (a short model call) decides which parts your feedback is
about. Each specialist sees only its part of the file and returns only that part, which is
much less to generate than a full rewrite.
`merge.py` splices the parts back in without a model call. It applies only definitions that
actually changed, whichever specialist wrote them, so a specialist echoing unchanged code can't
undo another's fix. Anything it can't merge falls back to a full rewrite by the coder.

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
db/init/04_embed_model.sql ... 08_knowledge_graph.sql  later schema additions
sandbox/                  checker container: server.py (HTTP), check.py (syntax, names, import, structure),
                          trace_run.py (runs main() or asks a question, records the run trace)
mcp/                      MCP server (server.py): Agent Forge as tools for Claude Code / Claude Desktop
ui/                       React (Vite) app, built to static files and served by nginx (nginx.conf
                          forwards /api/* to the api). src/: App, RunView (live build), LogsView, NewBuild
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
    knowledge.py knowledge graph: extract on approval, two-stage lookup for new builds
    ingest.py   the ingest job: download docs, chunk, embed, store (python -m app.ingest)
    embeddings.py  text -> vectors (fastembed, in-process; model baked into the image)
    docs_search.py similarity search over docs.chunks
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

1. **+ New build**: describe the agent and click Start build.
2. Watch it live: each step (planning, reading docs, writing code, sandbox check...) appears as
   it happens, with timings. The plan, the code and the sandbox result fill in as they're ready.
3. When it says **needs review**, type what to change and click **Send feedback**, or click **Approve**.
   Specific instructions work best ("in get_weather, also return X").
4. **Try it** runs the agent for real in the sandbox: leave the box empty to run its `main()`, or
   type a question (try edge cases: "a city that doesn't exist") to ask the agent that instead.
   Each run records a **run trace**: the question, Claude's thinking (when it reasons), every tool
   call with its arguments and result, retries, the final answer, and tokens/cost per model call.
   It's kept even if the run crashes. If it crashes, **Use as feedback** turns the error into
   feedback for the next revision.
5. **Thinking** shows Claude's summarized reasoning for every model call (planner, coder,
   specialists), with time, tokens and estimated cost. The header shows the build's total cost so far.
6. **Download .zip** (on the Code panel) exports `agent.py`, `requirements.txt` and a README, ready
   to run outside Agent Forge.
7. Approved builds can be reopened with more feedback; failed builds can be retried from the failed step.
8. The **Logs** tab shows everything recorded for the run: steps, model calls (with full prompts),
   tool calls, sandbox checks, feedback and errors.

The same API is at http://localhost:8000/docs (`POST /runs`, `GET /runs/{id}`, `GET /runs/{id}/events`
for live updates, `POST /runs/{id}/feedback`).

If the api restarts mid-build, the build resumes from its last completed step on startup
(LangGraph checkpoints every step in Postgres).

A first pass takes under a minute; a revision a few seconds to a minute.

**Sandbox.** Every revision is checked offline: syntax, undefined names, imports, an Agent and an
async `main()` exist, no empty `output_type=BaseModel`. **Run** executes the agent for real with
network access only through the egress proxy, which allows:
- the default sites in `egress/allowlist` (the Claude API, Wikipedia, Open-Meteo, TVmaze),
- the **egress registry**: sites validated by approved agents, available to every agent, and
- **every host written as a URL in that agent's code**, automatically, for that run only. So agents
  can use any free public API (the planner picks one, e.g. the NHL's `api-web.nhle.com`), and the
  Try it panel shows exactly which sites a run can reach.

A site joins the registry when you **approve a build whose current revision ran successfully**
and uses the site. The planner and coder are then told about it as a proven option. The **Sites
agents can reach** page (sidebar) lists the registry, where each site came from, and lets you remove
one (removed sites aren't re-added automatically).

URLs the code builds at runtime, internal names (`db`, `api`, ...) and raw IP addresses are always
refused. The sandbox can't reach the db or the api; the api reaches the sandbox only through
`sandbox-gateway`.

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
