-- Charts and images agents draw (served at /outputs/<id>), and where they're attached.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/15_live_outputs.sql

CREATE TABLE IF NOT EXISTS files.outputs (
    id          uuid PRIMARY KEY,
    run_id      uuid NOT NULL REFERENCES logs.runs ON DELETE CASCADE,
    name        text NOT NULL,
    mime        text NOT NULL,
    data        bytea NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outputs_run_idx ON files.outputs (run_id);

ALTER TABLE logs.sandbox_results ADD COLUMN IF NOT EXISTS outputs jsonb;   -- [{id, name, mime}]
ALTER TABLE files.chat_messages  ADD COLUMN IF NOT EXISTS outputs jsonb;
ALTER TABLE files.report_runs    ADD COLUMN IF NOT EXISTS outputs jsonb;
