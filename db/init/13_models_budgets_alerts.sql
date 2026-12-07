-- Per-agent model choice and monthly budget, and in-app alerts.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/13_models_budgets_alerts.sql

ALTER TABLE files.agent_settings ADD COLUMN IF NOT EXISTS model text;               -- null = automatic
ALTER TABLE files.agent_settings ADD COLUMN IF NOT EXISTS budget_usd numeric(10, 2); -- null = no limit (per month)

CREATE TABLE IF NOT EXISTS files.alerts (
    id          bigserial PRIMARY KEY,
    run_id      uuid REFERENCES logs.runs ON DELETE CASCADE,
    kind        text NOT NULL,      -- schedule_failed | routine_failed | budget_reached | ...
    title       text NOT NULL,
    body        text,
    read        boolean NOT NULL DEFAULT false,
    dedupe_key  text,               -- one alert per key (e.g. budget reached, per agent, per month)
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS alerts_dedupe_idx ON files.alerts (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS alerts_recent_idx ON files.alerts (read, id DESC);
