"""Settings, read from environment variables (set in docker-compose.yml / .env)."""

from pydantic_settings import *

__all__ = ["settings"]


class Settings(BaseSettings):
    database_url: str = "postgresql://forge:forge@db:5432/forge"
    ollama_base_url: str = "http://ollama:11434/v1"
    chat_model: str = "qwen2.5-coder:7b"
    embed_model: str = "nomic-embed-text"
    model_timeout_s: float = 1800


settings = Settings()
