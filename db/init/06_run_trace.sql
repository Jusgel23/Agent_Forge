-- Run traces and run costs: what a built agent did when you clicked Run / Ask.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/06_run_trace.sql

ALTER TABLE logs.sandbox_results ADD COLUMN IF NOT EXISTS trace jsonb;               -- every message of the run
ALTER TABLE logs.sandbox_results ADD COLUMN IF NOT EXISTS cost_usd numeric(12, 6);   -- estimate from the trace's token usage
