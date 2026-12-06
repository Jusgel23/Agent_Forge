"""Clarifier: before planning, decide whether the request is clear enough to build.

If something important is unclear (what to focus on, which columns or metrics, what the
answer should look like, what ambiguous data means), it returns 1-3 short questions, each
with a few suggested answers the user can click. The build pauses at ask_user until the
user answers (or skips); then the clarifier looks again, up to MAX_ROUNDS times.
"""

from pydantic import *
from pydantic_ai import *

from app.models import *

__all__ = ["MAX_ROUNDS", "clarify_request", "clarifications_text"]

MAX_ROUNDS = 3


class Question(BaseModel):
    question: str = Field(description="One short, plain question for the user")
    why: str = Field(description="Half a sentence: what in the request makes this unclear")
    options: list[str] = Field(description="2 to 4 short suggested answers the user can click")


class Clarity(BaseModel):
    clear: bool = Field(description="True when the request is clear enough to plan and build well")
    questions: list[Question] = Field(default_factory=list, description="Empty when clear; at most 3")


clarifier = Agent(
    chat_model("clarifier"),
    output_type=NativeOutput(Clarity),
    instructions=(
        "You review a request for an AI agent before it is planned and built. Decide if it is clear "
        "enough to build what the user actually wants.\n"
        "Ask only about things that would change what gets built and that you can't sensibly default: "
        "what the agent should focus on when the request is vague ('insight', 'analyze', 'help with'), "
        "which data, columns or metrics matter, what attached data means when it's ambiguous (odd column "
        "names, units, what a value represents), and what the answer should look like when it matters.\n"
        "Don't ask about things with an obvious default (tone, length, error handling, which free API to "
        "use), and never ask for API keys. Don't ask again about anything already answered.\n"
        "If the request is clear, return clear=true and no questions. Otherwise return at most 3 short "
        "questions, each with 2 to 4 concrete suggested answers based on the request and its files."
    ),
    model_settings=model_settings("low"),
)


def clarifications_text(clarifications: list | None) -> str:
    """The user's answers, as the planner and coder see them."""
    if not clarifications:
        return ""
    lines = ["The user answered these questions about the request; follow their answers:"]
    for qa in clarifications:
        lines.append(f"- Q: {qa['question']}\n  A: {qa['answer']}")
    return "\n".join(lines)


async def clarify_request(description: str, files: str = "", known: str = "",
                          clarifications: list | None = None) -> list[dict]:
    """Questions to ask the user, or [] when the request is clear."""
    parts = [f"Request:\n{description}", files, known, clarifications_text(clarifications)]
    result = await clarifier.run("\n\n".join(p for p in parts if p))
    out = result.output
    if out.clear:
        return []
    return [q.model_dump() for q in out.questions[:3] if q.question.strip()]
