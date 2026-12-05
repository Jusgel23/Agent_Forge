-- Doc chunks and their embeddings, for retrieval (step 2).
-- Fresh installs get this automatically. On an existing database, apply it once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/02_docs.sql

CREATE SCHEMA IF NOT EXISTS docs;

CREATE TABLE IF NOT EXISTS docs.chunks (
    id            bigserial PRIMARY KEY,
    source        text NOT NULL,         -- 'pydantic-ai' | 'langgraph'
    url           text NOT NULL,         -- page the chunk came from
    title         text NOT NULL,         -- "Page title > Section > Subsection"
    chunk_index   integer NOT NULL,      -- position within the page
    content       text NOT NULL,
    content_hash  text NOT NULL UNIQUE,  -- lets the ingest job skip chunks it already has
    embedding     vector(768) NOT NULL,  -- 768 = nomic-embed-text. Change if EMBED_MODEL changes.
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS chunks_url_idx ON docs.chunks (url);
CREATE INDEX IF NOT EXISTS chunks_embedding_idx ON docs.chunks USING hnsw (embedding vector_cosine_ops);
