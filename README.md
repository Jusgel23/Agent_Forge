# Agent Forge

An AI agent that builds other AI agents (inspired by the original Python version of Archon).
Everything runs in Docker with local open-weight models served by Ollama. No paid APIs.

**Status: step 4.** Describe an agent; a LangGraph workflow plans it, writes it (using the current
Pydantic AI docs, embedded locally), checks it in a locked-down sandbox, then pauses for your
feedback. Feedback goes to specialist agents that revise only the parts it touches, until you
approve. Everything is logged to Postgres.

```
START -> reasoner -> retrieve -> coder -> check --+-- failed, retries left --> coder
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
much less to generate than a full rewrite (on CPU a revision took ~3.5 min instead of ~7-15).
`merge.py` splices the parts back in without a model call. It applies only definitions that
actually changed, whichever specialist wrote them, so a specialist echoing unchanged code can't
undo another's fix. Anything it can't merge falls back to a full rewrite by the coder.

## Layout

```
docker-compose.yml        the whole stack
docker-compose.gpu.yml    optional overlay: NVIDIA GPU for Ollama
.env.example              config (model names etc.); copy to .env to change
db/init/01_schema.sql     pgvector + the "logs" schema (runs once, on first start)
db/init/02_docs.sql       docs.chunks: doc text + embeddings
db/init/03_langgraph.sql  schema for LangGraph's saved workflow state
sandbox/                  checker container: server.py (HTTP) + check.py (syntax, names, import, structure)
api/
  Dockerfile, requirements.txt
  app/
    config.py   settings from env vars
    db.py       Postgres connection pool
    logs.py     functions that write logs.* rows; run_id carried in a context variable
    models.py   LoggedModel: wraps the Ollama model, logs every model call
    prompts.py  all agent prompts, plus exact field lists for free APIs
    reasoner.py the planning agent
    coder.py    the coder agent, doc retrieval, search_docs tool, prompt building
    specialists.py  feedback router + prompt/tools/agent specialists, per-specialist code views
    merge.py    splices specialist output into the file (no model call)
    workflow.py the LangGraph graph: nodes, routing, pause/resume, Postgres checkpointer
    sandbox_client.py  sends code to the sandbox, logs the result
    ingest.py   the ingest job: download docs, chunk, embed, store (python -m app.ingest)
    embeddings.py  text -> vectors via Ollama
    docs_search.py similarity search over docs.chunks
    main.py     FastAPI routes
```

## Run it

```powershell
copy .env.example .env      # optional; edit CHAT_MODEL to fit your hardware
docker compose up -d --build
docker compose logs -f model-pull   # first run downloads models (several GB)
```

With an NVIDIA GPU: `docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build`

Then open http://localhost:8000/docs:

1. **POST /runs** with `{"description": "..."}`. Returns a `run_id` immediately; the build runs in the background.
2. **GET /runs/{run_id}** to watch. `status` goes `running` -> `awaiting_feedback`. Then you see the
   plan (`scope`), the `code` and the `sandbox` check result.
3. **POST /runs/{run_id}/feedback** with `{"approved": false, "feedback": "..."}` for another revision,
   or `{"approved": true}` to finish. Specific instructions work best with small models
   ("in get_weather, return X") rather than goals ("make the umbrella logic better").

On CPU, a first pass takes ~10-15 minutes and each revision ~8-10.

The sandbox has no network, so it checks code without running the agent (syntax, undefined names,
imports, an Agent and an async main() exist). It can't catch wrong API fields; that's what your review is for.

## Docs (RAG)

The `ingest` service runs on every `up`: it downloads the Pydantic AI and LangGraph docs,
splits them into ~2,000-character chunks, embeds them, and stores them in `docs.chunks`.
The first run takes about an hour on CPU. After that it only embeds what changed (seconds).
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
SELECT agent, model, latency_ms, input_tokens, output_tokens, response_text FROM logs.model_calls WHERE run_id = '<id>';
SELECT tool, args, result FROM logs.tool_calls WHERE run_id = '<id>';      -- what docs it retrieved
SELECT node, status, started_at, finished_at FROM logs.graph_steps WHERE run_id = '<id>' ORDER BY id;
SELECT exit_code, stderr FROM logs.sandbox_results WHERE run_id = '<id>';   -- sandbox checks
SELECT feedback, approved FROM logs.feedback WHERE run_id = '<id>';
SELECT * FROM logs.errors ORDER BY created_at DESC LIMIT 5;
SELECT source, count(*) FROM docs.chunks GROUP BY source;                   -- what's ingested
```

Postgres is also on `localhost:5432` (user/password/db `forge`) for a GUI client.

## Reset

`docker compose down -v` deletes the database, downloaded models and ingested docs. Use it after
editing a `db/init/*.sql` file, or apply that one file by hand:
`docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/<file>.sql`
