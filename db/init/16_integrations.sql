-- Keys (encrypted), places to send results, deliveries, and publishing (share link, API key, webhook trigger).
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/16_integrations.sql

-- API keys and passwords for agents, encrypted at rest (the encryption key lives in the uploads volume).
-- An agent gets only the keys its code mentions by name, as environment variables.
CREATE TABLE IF NOT EXISTS files.secrets (
    name        text PRIMARY KEY,          -- e.g. SPORTS_API_KEY
    value_enc   bytea NOT NULL,
    last4       text,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Where results can be sent: a Slack incoming webhook, any webhook URL, or email (SMTP).
CREATE TABLE IF NOT EXISTS files.destinations (
    id          bigserial PRIMARY KEY,
    kind        text NOT NULL,             -- slack | webhook | email
    name        text NOT NULL,
    config_enc  bytea NOT NULL,            -- the full config (URLs, passwords), encrypted
    summary     text,                      -- safe to show: "hooks.slack.com/…/abcd", "to me@example.com"
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- Per agent: which destinations get its results, and when.
ALTER TABLE files.agent_settings ADD COLUMN IF NOT EXISTS deliver jsonb NOT NULL DEFAULT '{}';
    -- {"destinations": [1, 2], "on": ["report", "routine", "webhook"]}

CREATE TABLE IF NOT EXISTS files.deliveries (
    id              bigserial PRIMARY KEY,
    run_id          uuid REFERENCES logs.runs ON DELETE CASCADE,
    destination_id  bigint REFERENCES files.destinations ON DELETE SET NULL,
    event           text NOT NULL,          -- report | routine | webhook | test
    status          text NOT NULL,          -- sent | failed
    error           text,
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS deliveries_run_idx ON files.deliveries (run_id, id DESC);

-- Publishing an agent: a share link, a private API key (stored hashed), a webhook trigger.
CREATE TABLE IF NOT EXISTS files.publish (
    run_id           uuid PRIMARY KEY REFERENCES logs.runs ON DELETE CASCADE,
    share_token      text UNIQUE,
    share_enabled    boolean NOT NULL DEFAULT false,
    api_key_hash     text,
    api_key_last4    text,
    webhook_token    text UNIQUE,
    webhook_enabled  boolean NOT NULL DEFAULT false,
    updated_at       timestamptz NOT NULL DEFAULT now()
);
