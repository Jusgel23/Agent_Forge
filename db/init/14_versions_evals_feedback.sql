-- Version history, tests (evals) and answer ratings.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/14_versions_evals_feedback.sql

-- Every version of an agent's code, so you can compare and restore.
CREATE TABLE IF NOT EXISTS files.versions (
    run_id      uuid NOT NULL REFERENCES logs.runs ON DELETE CASCADE,
    revision    int NOT NULL,
    code        text NOT NULL,
    source      text NOT NULL DEFAULT 'coder',   -- coder | merge | restore | history (recovered)
    note        text,                            -- the feedback that led to it, or "restored from version 2"
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (run_id, revision)
);

-- Tests: a question and, in plain English, what a good answer must do.
CREATE TABLE IF NOT EXISTS files.evals (
    id          bigserial PRIMARY KEY,
    run_id      uuid NOT NULL REFERENCES logs.runs ON DELETE CASCADE,
    question    text NOT NULL,
    expect      text NOT NULL,
    inputs      jsonb,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS evals_run_idx ON files.evals (run_id, id);

-- Each time the tests ran against a version.
CREATE TABLE IF NOT EXISTS files.eval_runs (
    id          bigserial PRIMARY KEY,
    run_id      uuid NOT NULL REFERENCES logs.runs ON DELETE CASCADE,
    revision    int NOT NULL,
    trigger     text NOT NULL,                   -- new_version | manual
    status      text NOT NULL DEFAULT 'running', -- running | done | failed
    results     jsonb NOT NULL DEFAULT '[]',     -- [{eval_id, question, expect, answer, passed, reason, error, cost_usd}]
    passed      int NOT NULL DEFAULT 0,
    total       int NOT NULL DEFAULT 0,
    cost_usd    numeric(12, 6),
    created_at  timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS eval_runs_run_idx ON files.eval_runs (run_id, id DESC);

-- 👍 / 👎 on answers (chat, report cards, Try it, routines), with an optional note.
CREATE TABLE IF NOT EXISTS files.ratings (
    id          bigserial PRIMARY KEY,
    run_id      uuid NOT NULL REFERENCES logs.runs ON DELETE CASCADE,
    source      text NOT NULL,                   -- chat | report | tryit | routine
    source_id   text NOT NULL,                   -- the message / report / result id
    rating      smallint NOT NULL,               -- 1 or -1
    note        text,
    question    text,
    answer      text,
    revision    int,
    used        boolean NOT NULL DEFAULT false,  -- already sent as feedback ("Improve from feedback")
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (source, source_id)
);
CREATE INDEX IF NOT EXISTS ratings_run_idx ON files.ratings (run_id, id DESC);
