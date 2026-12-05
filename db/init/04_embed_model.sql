-- Record which embedding model produced each chunk, so the embedding model can be
-- changed safely: searches only compare against chunks from the same model, and old
-- and new embeddings can sit side by side while a re-ingest runs.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/04_embed_model.sql

ALTER TABLE docs.chunks ADD COLUMN IF NOT EXISTS embed_model text NOT NULL DEFAULT 'ollama:nomic-embed-text';
ALTER TABLE docs.chunks ALTER COLUMN embed_model DROP DEFAULT;

-- The same text can now exist once per embedding model.
ALTER TABLE docs.chunks DROP CONSTRAINT IF EXISTS chunks_content_hash_key;
CREATE UNIQUE INDEX IF NOT EXISTS chunks_hash_model_idx ON docs.chunks (content_hash, embed_model);
CREATE INDEX IF NOT EXISTS chunks_embed_model_idx ON docs.chunks (embed_model);
