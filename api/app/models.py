"""Model setup: every agent's model goes through LoggedModel.

LoggedModel wraps the real Ollama model. Pydantic AI calls request() once per
model round trip, so overriding it is the one place that sees every prompt and
response. It times the call and writes a logs.model_calls row.
"""

import time

from pydantic_ai.messages import *
from pydantic_ai.models.ollama import *
from pydantic_ai.models.wrapper import *
from pydantic_ai.providers.ollama import *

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
    """The configured local chat model, with logging, labeled with the agent that uses it."""
    ollama = OllamaModel(settings.chat_model, provider=OllamaProvider(base_url=f"{settings.ollama_url}/v1"))
    return LoggedModel(ollama, agent_name)


# Default settings for every call. Local models on CPU can be very slow.
model_settings = {"timeout": settings.model_timeout_s, "temperature": 0.2}
