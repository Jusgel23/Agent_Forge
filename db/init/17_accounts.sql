-- Accounts, sessions and who built what.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/17_accounts.sql

CREATE SCHEMA IF NOT EXISTS auth;

CREATE TABLE IF NOT EXISTS auth.users (
    id             uuid PRIMARY KEY,
    email          text NOT NULL UNIQUE,
    name           text NOT NULL,
    role           text NOT NULL DEFAULT 'member',   -- admin | member | viewer
    password_hash  text NOT NULL,                    -- scrypt$<salt>$<hash>
    created_at     timestamptz NOT NULL DEFAULT now(),
    last_login     timestamptz
);

CREATE TABLE IF NOT EXISTS auth.sessions (
    token_hash  text PRIMARY KEY,                    -- sha256 of the cookie value
    user_id     uuid NOT NULL REFERENCES auth.users ON DELETE CASCADE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL
);

ALTER TABLE logs.runs ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users ON DELETE SET NULL;
