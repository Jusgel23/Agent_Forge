-- Knowledge graph: what validated, approved agents taught us.
--   nodes: kind = 'agent' | 'site' | 'endpoint' | 'capability'
--   edges: agent -USES-> endpoint, endpoint -ON-> site, endpoint -PROVIDES-> capability,
--          agent -HAS-> capability
-- Capability, endpoint and agent nodes carry embeddings, so a new build can find
-- matching knowledge by meaning before it plans anything.
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/08_knowledge_graph.sql

CREATE SCHEMA IF NOT EXISTS kg;

CREATE TABLE IF NOT EXISTS kg.nodes (
    id           bigserial PRIMARY KEY,
    kind         text NOT NULL,
    key          text NOT NULL,           -- agent: run_id, site: host, endpoint: METHOD url, capability: normalized name
    name         text NOT NULL,
    description  text,
    data         jsonb,                   -- e.g. endpoint key fields
    embedding    vector(768),
    embed_model  text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (kind, key)
);

CREATE TABLE IF NOT EXISTS kg.edges (
    src        bigint NOT NULL REFERENCES kg.nodes ON DELETE CASCADE,
    relation   text NOT NULL,
    dst        bigint NOT NULL REFERENCES kg.nodes ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (src, relation, dst)
);

CREATE INDEX IF NOT EXISTS kg_edges_dst_idx ON kg.edges (dst);
CREATE INDEX IF NOT EXISTS kg_nodes_embedding_idx ON kg.nodes USING hnsw (embedding vector_cosine_ops);
