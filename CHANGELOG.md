# Changelog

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
