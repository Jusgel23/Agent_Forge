-- New versions of uploaded files, saved routines (steps that run after each update), and
-- the inputs a Try it run was given.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/10_routines.sql

-- A newer version of a file points at the version it replaced.
ALTER TABLE files.uploads ADD COLUMN IF NOT EXISTS replaces uuid REFERENCES files.uploads ON DELETE SET NULL;
ALTER TABLE files.uploads ADD COLUMN IF NOT EXISTS uploaded_as text;   -- the name it was uploaded with, if stored under another

-- The steps to run after each update of a build's files (or on demand).
CREATE TABLE IF NOT EXISTS files.routines (
    run_id      uuid PRIMARY KEY REFERENCES logs.runs ON DELETE CASCADE,
    steps       jsonb NOT NULL DEFAULT '[]',     -- ["Summarize my newest round", ...]
    updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Each time a routine ran: what triggered it, which file versions, and each step's answer.
CREATE TABLE IF NOT EXISTS files.routine_runs (
    id            bigserial PRIMARY KEY,
    run_id        uuid NOT NULL REFERENCES logs.runs ON DELETE CASCADE,
    trigger       text NOT NULL,                 -- 'upload' | 'manual'
    revision      int,
    file_versions jsonb,                         -- [{file_id, filename, changes}] at the time
    steps         jsonb NOT NULL,                -- the steps as they were when it ran
    status        text NOT NULL DEFAULT 'running',   -- running | done | failed
    results       jsonb NOT NULL DEFAULT '[]',   -- [{step, ok, answer, error, duration_ms, cost_usd, trace}]
    cost_usd      numeric(12, 6),
    created_at    timestamptz NOT NULL DEFAULT now(),
    finished_at   timestamptz
);
CREATE INDEX IF NOT EXISTS routine_runs_run_idx ON files.routine_runs (run_id, id DESC);

-- The form values a Try it run was given (agents that declare Inputs).
ALTER TABLE logs.sandbox_results ADD COLUMN IF NOT EXISTS inputs jsonb;
