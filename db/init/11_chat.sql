-- Conversations with an agent on its app page: your questions and its answers, in order.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/11_chat.sql

CREATE TABLE IF NOT EXISTS files.chat_messages (
    id           bigserial PRIMARY KEY,
    run_id       uuid NOT NULL REFERENCES logs.runs ON DELETE CASCADE,
    conversation int NOT NULL DEFAULT 1,       -- "New conversation" starts the next number
    role         text NOT NULL,                -- 'user' | 'agent'
    content      text NOT NULL DEFAULT '',
    inputs       jsonb,                        -- run settings used (user messages)
    status       text NOT NULL DEFAULT 'done', -- agent messages: running | done | failed
    error        text,
    trace        jsonb,
    cost_usd     numeric(12, 6),
    duration_ms  int,
    revision     int,
    pinned       boolean NOT NULL DEFAULT false,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_messages_run_idx ON files.chat_messages (run_id, conversation, id);
