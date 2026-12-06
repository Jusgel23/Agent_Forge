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
    monthly_budget_usd: float = 25.0   # for the dashboard's spend card

    # USD per million tokens (input, output), for the cost estimates in the UI. Cache
    # reads bill at a tenth of input. Update if prices change.
    model_prices: dict = {
        "claude-opus-5-5": (4.00, 20.00),
        "claude-sonnet-5-5": (2.00, 10.00),
        "claude-haiku-5-5": (0.10, 0.50),
    }

    # Embeddings for docs search.
    #   fastembed: runs inside this container (ONNX on CPU); the model is baked into the image.
    #   ollama:    the older setup, served by the ollama container.
    embed_backend: str = "fastembed"
    embed_model: str = "nomic-ai/nomic-embed-text-v1.5-Q"   # for ollama: "nomic-embed-text"
    fastembed_cache: str = "/models"
    ollama_url: str = "http://ollama:11434"
    # nomic models want these prefixes on their inputs; other models may want none.
    embed_doc_prefix: str = "search_document: "
    embed_query_prefix: str = "search_query: "

    @property
    def embed_model_id(self) -> str:
        """Stored with every chunk; searches only compare chunks from the same model."""
        return f"{self.embed_backend}:{self.embed_model}"

    # Retrieval
    docs_top_k: int = 5

    # Workflow
    sandbox_url: str = "http://sandbox:8080"
    sandbox_proxy: str | None = "http://sandbox-gateway:8888"   # the api reaches the sandbox only through this
    max_auto_fixes: int = 1   # coder retries on a failed sandbox check before asking you


settings = Settings()
