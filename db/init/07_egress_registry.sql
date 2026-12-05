-- Egress registry: sites validated by approved agents. Every running agent may reach them,
-- and the planner is told about them. A site is added when you approve a build whose current
-- code ran successfully and uses the site. Removing one (in the UI) keeps the row with
-- removed = true, so it isn't re-added automatically.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/07_egress_registry.sql

CREATE SCHEMA IF NOT EXISTS egress;

CREATE TABLE IF NOT EXISTS egress.sites (
    host           text PRIMARY KEY,
    added_at       timestamptz NOT NULL DEFAULT now(),
    source_run_id  uuid,              -- the approved build that validated it
    description    text,              -- that build's description, shown to you and the planner
    removed        boolean NOT NULL DEFAULT false,
    removed_at     timestamptz
);
