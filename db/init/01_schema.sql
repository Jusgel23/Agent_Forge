-- Runs once, when the db volume is first created.
-- To re-run after editing: docker compose down -v  (this deletes all data).

CREATE EXTENSION IF NOT EXISTS vector;   -- for doc embeddings (step 2)

CREATE SCHEMA IF NOT EXISTS logs;

-- One row per build. Every other logs.* row points back here by run_id.
CREATE TABLE logs.runs (
    run_id       uuid PRIMARY KEY,
    started_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz,
    status       text NOT NULL DEFAULT 'running',   -- running | succeeded | failed
    description  text NOT NULL,                     -- what you asked for
    output       text,                              -- full final model output
    code         text                               -- the extracted agent code
);

-- LangGraph node executions (step 3).
CREATE TABLE logs.graph_steps (
    id           bigserial PRIMARY KEY,
    run_id       uuid NOT NULL REFERENCES logs.runs ON DELETE CASCADE,
    started_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz,
    node         text NOT NULL,
    status       text,
    input        jsonb,
    output       jsonb
);

-- Every request to a model: full prompt, full response, timing, tokens.
CREATE TABLE logs.model_calls (
    id             bigserial PRIMARY KEY,
    run_id         uuid REFERENCES logs.runs ON DELETE CASCADE,
    created_at     timestamptz NOT NULL DEFAULT now(),
    agent          text NOT NULL,     -- which of our agents made the call
    model          text NOT NULL,
    prompt         jsonb,             -- message history sent to the model
    response       jsonb,             -- structured response
    response_text  text,              -- plain text of the response, for easy reading
    latency_ms     integer,
    input_tokens   integer,
    output_tokens  integer,
    error          text
);

-- Every tool an agent calls (retrieval arrives in step 2).
CREATE TABLE logs.tool_calls (
    id           bigserial PRIMARY KEY,
    run_id       uuid REFERENCES logs.runs ON DELETE CASCADE,
    created_at   timestamptz NOT NULL DEFAULT now(),
    agent        text NOT NULL,
    tool         text NOT NULL,
    args         jsonb,
    result       jsonb,
    latency_ms   integer,
    error        text
);

-- Results of running generated code in the sandbox container.
CREATE TABLE logs.sandbox_results (
    id           bigserial PRIMARY KEY,
    run_id       uuid NOT NULL REFERENCES logs.runs ON DELETE CASCADE,
    created_at   timestamptz NOT NULL DEFAULT now(),
    command      text,
    exit_code    integer,
    stdout       text,
    stderr       text,
    duration_ms  integer
);

-- Your feedback during the review loop (step 3).
CREATE TABLE logs.feedback (
    id           bigserial PRIMARY KEY,
    run_id       uuid NOT NULL REFERENCES logs.runs ON DELETE CASCADE,
    created_at   timestamptz NOT NULL DEFAULT now(),
    feedback     text,
    approved     boolean NOT NULL DEFAULT false
);

-- Anything that raised. run_id can be null for errors outside a run.
CREATE TABLE logs.errors (
    id           bigserial PRIMARY KEY,
    run_id       uuid REFERENCES logs.runs ON DELETE CASCADE,
    created_at   timestamptz NOT NULL DEFAULT now(),
    source       text NOT NULL,     -- where it happened, e.g. 'api.create_run'
    error_type   text,
    message      text,
    traceback    text
);

CREATE INDEX ON logs.graph_steps (run_id);
CREATE INDEX ON logs.model_calls (run_id);
CREATE INDEX ON logs.tool_calls (run_id);
CREATE INDEX ON logs.sandbox_results (run_id);
CREATE INDEX ON logs.feedback (run_id);
CREATE INDEX ON logs.errors (run_id);

-- Everything that happened in a build, in order:
--   SELECT * FROM logs.timeline WHERE run_id = '...' ORDER BY at;
CREATE VIEW logs.timeline AS
          SELECT run_id, started_at AS at, 'run'      AS kind, status || ': ' || left(description, 200) AS summary FROM logs.runs
UNION ALL SELECT run_id, started_at,       'step',            node || ' ' || coalesce(status, '')                        FROM logs.graph_steps
UNION ALL SELECT run_id, created_at,       'model',           agent || ' -> ' || model || ' (' || coalesce(latency_ms, 0) || ' ms, '
                                                              || coalesce(input_tokens, 0) || ' in / ' || coalesce(output_tokens, 0) || ' out)'
                                                              || coalesce(' ERROR: ' || error, '')                       FROM logs.model_calls
UNION ALL SELECT run_id, created_at,       'tool',            agent || ' -> ' || tool || coalesce(' ERROR: ' || error, '') FROM logs.tool_calls
UNION ALL SELECT run_id, created_at,       'sandbox',         'exit ' || coalesce(exit_code::text, '?') || ': ' || coalesce(command, '') FROM logs.sandbox_results
UNION ALL SELECT run_id, created_at,       'feedback',        CASE WHEN approved THEN 'APPROVED' ELSE left(feedback, 200) END FROM logs.feedback
UNION ALL SELECT run_id, created_at,       'error',           source || ': ' || coalesce(error_type, '') || ' ' || left(coalesce(message, ''), 200) FROM logs.errors;
