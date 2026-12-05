-- LangGraph checkpoint tables live here (created by the api at startup) (step 3).
-- On an existing database, apply once:
--   docker compose exec -T db psql -U forge -f /docker-entrypoint-initdb.d/03_langgraph.sql
CREATE SCHEMA IF NOT EXISTS langgraph;
