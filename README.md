# Agent Forge

An AI agent that builds other AI agents (inspired by the original Python version of Archon).
Everything runs in Docker with local open-weight models served by Ollama. No paid APIs.

**Status: step 2.** A Pydantic AI coder agent turns a description into agent code, using the current
Pydantic AI and LangGraph docs (embedded locally) as reference. Everything it does is logged to Postgres.

## Layout

```
docker-compose.yml        the whole stack
docker-compose.gpu.yml    optional overlay: NVIDIA GPU for Ollama
.env.example              config (model names etc.); copy to .env to change
db/init/01_schema.sql     pgvector + the "logs" schema (runs once, on first start)
db/init/02_docs.sql       docs.chunks: doc text + embeddings
api/
  Dockerfile, requirements.txt
  app/
    config.py   settings from env vars
    db.py       Postgres connection pool
    logs.py     functions that write logs.* rows; run_id carried in a context variable
    models.py   LoggedModel: wraps the Ollama model, logs every model call
    coder.py    the coder agent: prompt, doc retrieval before each build, search_docs tool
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

Then open http://localhost:8000/docs, expand `POST /runs`, click "Try it out", and send a description.
The request waits until the code is written. On CPU that can take several minutes.

From PowerShell instead:

```powershell
$r = Invoke-RestMethod -Method Post -Uri http://localhost:8000/runs -ContentType 'application/json' `
     -Body '{"description": "An agent that takes a city name and suggests a 1-day itinerary using a weather tool."}' `
     -TimeoutSec 3600
$r.code
```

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
SELECT * FROM logs.errors ORDER BY created_at DESC LIMIT 5;
SELECT source, count(*) FROM docs.chunks GROUP BY source;                   -- what's ingested
```

Postgres is also on `localhost:5432` (user/password/db `forge`) for a GUI client.

## Reset

`docker compose down -v` deletes the database and downloaded models. Use it after editing `01_schema.sql`.
