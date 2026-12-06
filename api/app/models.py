"""Model setup: every agent's model goes through LoggedModel.

LoggedModel wraps the real Claude model. Pydantic AI calls request() once per model
round trip, so overriding it is the one place that sees every prompt and response.
It times the call and writes a logs.model_calls row.
"""

import time
from contextlib import *

from pydantic_ai.messages import *
from pydantic_ai.models.anthropic import *
from pydantic_ai.models.wrapper import *
from pydantic_ai.providers.anthropic import *

from app.config import *
from app.logs import *

__all__ = ["LoggedModel", "chat_model", "model_settings", "estimate_cost"]


class LoggedModel(WrapperModel):
    def __init__(self, wrapped, agent_name: str):
        super().__init__(wrapped)
        self.agent_name = agent_name

    async def request(self, messages, model_settings, model_request_parameters):
        prompt = ModelMessagesTypeAdapter.dump_python(messages, mode="json")
        started = time.perf_counter()
        try:
            response = await super().request(messages, model_settings, model_request_parameters)
        except Exception as exc:
            await log_model_call(
                agent=self.agent_name, model=self.model_name, prompt=prompt,
                latency_ms=int((time.perf_counter() - started) * 1000), error=repr(exc),
            )
            raise
        thinking = "\n\n".join(p.content for p in response.parts if isinstance(p, ThinkingPart) and p.content)
        await log_model_call(
            agent=self.agent_name,
            model=response.model_name or self.model_name,
            prompt=prompt,
            response=ModelMessagesTypeAdapter.dump_python([response], mode="json"),
            response_text=response.text,
            thinking=thinking or None,
            cost_usd=estimate_cost(self.model_name, response.usage),
            latency_ms=int((time.perf_counter() - started) * 1000),
            input_tokens=response.usage.input_tokens,
            output_tokens=response.usage.output_tokens,
        )
        return response


    @asynccontextmanager
    async def request_stream(self, messages, model_settings, model_request_parameters, run_context=None):
        """Streamed calls (the assistant chat) are logged the same way, once the stream ends."""
        prompt = ModelMessagesTypeAdapter.dump_python(messages, mode="json")
        started = time.perf_counter()
        try:
            async with super().request_stream(messages, model_settings, model_request_parameters,
                                              run_context) as stream:
                yield stream
        except Exception as exc:
            await log_model_call(agent=self.agent_name, model=self.model_name, prompt=prompt,
                                 latency_ms=int((time.perf_counter() - started) * 1000), error=repr(exc))
            raise
        response = stream.get()
        thinking = "\n\n".join(p.content for p in response.parts if isinstance(p, ThinkingPart) and p.content)
        await log_model_call(
            agent=self.agent_name, model=response.model_name or self.model_name, prompt=prompt,
            response=ModelMessagesTypeAdapter.dump_python([response], mode="json"),
            response_text=response.text, thinking=thinking or None,
            cost_usd=estimate_cost(self.model_name, response.usage),
            latency_ms=int((time.perf_counter() - started) * 1000),
            input_tokens=response.usage.input_tokens, output_tokens=response.usage.output_tokens,
        )


def estimate_cost(model: str, usage) -> float | None:
    """Rough USD cost of one call: uncached input + cache reads (a tenth of input price)
    + output (which includes thinking tokens). None for models without a price."""
    prices = next((p for name, p in settings.model_prices.items() if model.endswith(name)), None)
    if prices is None:
        return None
    input_price, output_price = prices
    cache_read = getattr(usage, "cache_read_tokens", 0) or 0
    uncached = max((usage.input_tokens or 0) - cache_read, 0)
    return round((uncached * input_price + cache_read * input_price / 10
                  + (usage.output_tokens or 0) * output_price) / 1_000_000, 6)


def chat_model(agent_name: str) -> LoggedModel:
    """The configured Claude model, with logging, labeled with the agent that uses it."""
    claude = AnthropicModel(settings.chat_model, provider=AnthropicProvider(api_key=settings.anthropic_api_key))
    return LoggedModel(claude, agent_name)


def model_settings(effort: str = "high") -> dict:
    """Settings for one agent's calls.

    effort: how hard Claude thinks (low / medium / high / xhigh / max). Opus 5.5 always
    uses adaptive thinking; effort is the control. Sampling settings like temperature
    are not accepted by current Claude models.
    fallbacks: if a request is declined by a safety classifier, the API retries it on
    a suitable fallback model instead of failing (server-side refusal fallback, beta).
    """
    return {
        "max_tokens": 16000,
        "timeout": settings.model_timeout_s,
        # "summarized": return a readable summary of the thinking (the default returns empty
        # thinking blocks). Same tokens billed either way; shown in the UI and logs.
        "anthropic_thinking": {"type": "adaptive", "display": "summarized"},
        "anthropic_effort": effort,
        "anthropic_betas": ["server-side-fallback-2026-07-01"],
        "extra_body": {"fallbacks": "default"},
    }
