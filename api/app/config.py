"""Settings, read from environment variables (set in docker-compose.yml / .env)."""

from pydantic_settings import *

__all__ = ["settings"]


class Settings(BaseSettings):
    database_url: str = "postgresql://forge:forge@db:5432/forge"
    ollama_url: str = "http://ollama:11434"
    chat_model: str = "qwen2.5-coder:7b"
    model_timeout_s: float = 1800

    # Embeddings. nomic-embed-text wants these prefixes on its inputs; other
    # embedding models may want different ones (or none).
    embed_model: str = "nomic-embed-text"
    embed_doc_prefix: str = "search_document: "
    embed_query_prefix: str = "search_query: "

    # Retrieval
    docs_top_k: int = 5

    # Workflow
    sandbox_url: str = "http://sandbox:8080"
    max_auto_fixes: int = 1   # coder retries on a failed sandbox check before asking you


settings = Settings()
