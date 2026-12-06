-- Uploaded documents (PDF, CSV, XLSX) and which builds use them.
-- The files themselves live in the api's "uploads" volume; this holds their metadata and a
-- profile (columns, types, sample rows / page count, opening text) used to plan the agent.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/09_files.sql

CREATE SCHEMA IF NOT EXISTS files;

CREATE TABLE IF NOT EXISTS files.uploads (
    file_id       uuid PRIMARY KEY,
    filename      text NOT NULL,          -- as uploaded (sanitized)
    kind          text NOT NULL,          -- 'pdf' | 'csv' | 'xlsx'
    size_bytes    bigint NOT NULL,
    sha256        text NOT NULL,
    profile       jsonb,                  -- what the planner and coder are shown
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS files.run_files (
    run_id   uuid NOT NULL REFERENCES logs.runs ON DELETE CASCADE,
    file_id  uuid NOT NULL REFERENCES files.uploads ON DELETE CASCADE,
    PRIMARY KEY (run_id, file_id)
);
