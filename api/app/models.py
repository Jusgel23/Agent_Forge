"""Model setup: every agent's model goes through LoggedModel.

LoggedModel wraps the real Claude model. Pydantic AI calls request() once per model
round trip, so overriding it is the one place that sees every prompt and response.
It times the call and writes a logs.model_calls row.
"""

import time

from pydantic_ai.messages import *
from pydantic_ai.models.anthropic import *
from pydantic_ai.models.wrapper import *
from pydantic_ai.providers.anthropic import *

from app.config import *
from app.logs import *

__all__ = ["LoggedModel", "chat_model", "model_settings"]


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
        await log_model_call(
            agent=self.agent_name,
            model=response.model_name or self.model_name,
            prompt=prompt,
            response=ModelMessagesTypeAdapter.dump_python([response], mode="json"),
            response_text=response.text,
            latency_ms=int((time.perf_counter() - started) * 1000),
            input_tokens=response.usage.input_tokens,
            output_tokens=response.usage.output_tokens,
        )
        return response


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
        "anthropic_thinking": {"type": "adaptive"},
        "anthropic_effort": effort,
        "anthropic_betas": ["server-side-fallback-2026-07-01"],
        "extra_body": {"fallbacks": "default"},
    }
