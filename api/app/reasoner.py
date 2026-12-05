"""The reasoner agent: turns a description into a short build plan before any code."""

from pydantic_ai import *

from app.models import *
from app.prompts import *

__all__ = ["reasoner_agent"]

reasoner_agent = Agent(
    chat_model("reasoner"),
    instructions=REASONER_PROMPT,
    model_settings=model_settings("medium"),
)
