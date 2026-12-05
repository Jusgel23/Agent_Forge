-- Per model call: Claude's thinking summary, and an estimated cost.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/05_thinking_cost.sql

ALTER TABLE logs.model_calls ADD COLUMN IF NOT EXISTS thinking text;            -- summarized reasoning
ALTER TABLE logs.model_calls ADD COLUMN IF NOT EXISTS cost_usd numeric(12, 6);  -- estimate from tokens x price
