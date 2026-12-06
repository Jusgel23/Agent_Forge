-- Report agents: how each agent's page works (report card or chat), its schedule, whether it's
-- on Home, and the history of its report runs.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/12_reports.sql

CREATE TABLE IF NOT EXISTS files.agent_settings (
    run_id      uuid PRIMARY KEY REFERENCES logs.runs ON DELETE CASCADE,
    mode        text,                          -- 'report' | 'ask'; null = use the plan's / a guess
    schedule    jsonb NOT NULL DEFAULT '{"kind": "off"}',
        -- {"kind": "off"} | {"kind": "interval", "hours": 3} | {"kind": "daily", "time": "08:00", "tz": "America/Edmonton"}
    on_home     boolean NOT NULL DEFAULT false,
    updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS files.report_runs (
    id           bigserial PRIMARY KEY,
    run_id       uuid NOT NULL REFERENCES logs.runs ON DELETE CASCADE,
    trigger      text NOT NULL,                 -- 'manual' | 'schedule'
    revision     int,
    status       text NOT NULL DEFAULT 'running',   -- running | done | failed
    content      text NOT NULL DEFAULT '',
    error        text,
    trace        jsonb,
    cost_usd     numeric(12, 6),
    duration_ms  int,
    created_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz
);
CREATE INDEX IF NOT EXISTS report_runs_run_idx ON files.report_runs (run_id, id DESC);
