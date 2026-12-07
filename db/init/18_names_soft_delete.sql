-- One display name per agent (generated, renamable), and soft delete with undo. Deleting hides an
-- agent at once; its content is purged after 30 days (or on "Delete forever"), but its cost records
-- are always kept, so the month's spend never goes down.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/18_names_soft_delete.sql

ALTER TABLE logs.runs ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE logs.runs ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE logs.runs ADD COLUMN IF NOT EXISTS purged boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS runs_live_idx ON logs.runs (started_at DESC) WHERE deleted_at IS NULL;
