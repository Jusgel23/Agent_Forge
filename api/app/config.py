"""Settings, read from environment variables (set in docker-compose.yml / .env)."""

from pydantic_settings import *

__all__ = ["settings"]


class Settings(BaseSettings):
    database_url: str = "postgresql://forge:forge@db:5432/forge"
    # Claude. The key comes from .env (ANTHROPIC_API_KEY); never commit it.
    anthropic_api_key: str = ""
    chat_model: str = "claude-opus-5-5"    # Agent Forge's own agents: planner, coder, router, specialists
    agent_model: str = "claude-opus-5-5"   # the model generated agents use when you click Run
    # Key handed to generated agents when they run. Untrusted code holds it, so a
    # separate key with a low spend limit is safer. Empty = use anthropic_api_key.
    agent_run_api_key: str = ""
    model_timeout_s: float = 600

    # Ollama now only serves the embedding model for docs search.
    ollama_url: str = "http://ollama:11434"

    # Embeddings. nomic-embed-text wants these prefixes on its inputs; other
    # embedding models may want different ones (or none).
    embed_model: str = "nomic-embed-text"
    embed_doc_prefix: str = "search_document: "
    embed_query_prefix: str = "search_query: "

    # Retrieval
    docs_top_k: int = 5

    # Workflow
    sandbox_url: str = "http://sandbox:8080"
    sandbox_proxy: str | None = "http://sandbox-gateway:8888"   # the api reaches the sandbox only through this
    max_auto_fixes: int = 1   # coder retries on a failed sandbox check before asking you


settings = Settings()
