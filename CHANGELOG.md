# Changelog

## 2026-12-05 — 3caac83
**What changed:** Added the Docker Compose stack (Postgres with pgvector, Ollama, model pull, FastAPI api), a Pydantic AI coder agent that writes agent code from a description, and a Postgres `logs` schema that records every run and model call by run ID.
**Why:** Step 1 of the Agent Forge build order: one working agent with end-to-end logging before adding RAG and the LangGraph workflow.
**Files:** `docker-compose.yml`, `db/init/01_schema.sql`, `api/app/coder.py`, `api/app/models.py`, `api/app/logs.py` and 10 more

## 2026-12-05 — f58d138
**What changed:** Created the repository with a README.
**Why:** Project start.
**Files:** `README.md`
