"""Chat with an agent: the conversation on an approved agent's app page.

Each question runs the agent's ask() in the sandbox, like Try it. Follow-ups work because the
question is sent along with the last few exchanges of the conversation ("now just the par 3s").
Messages are stored in files.chat_messages; the agent's reply is saved as 'running' first and
filled in when the run finishes, so the UI can show it thinking.

A small LangGraph graph, checkpointed and logged like the others:

    START -> chat_prepare -> chat_execute -> chat_record -> END
"""

import asyncio
import typing

from langgraph.graph import *
from psycopg.rows import *
from psycopg.types.json import *

from app.db import *
from app.executor import *
from app.logs import *
from app.workflow import *

__all__ = ["send_chat", "chat_messages", "pin_message", "new_conversation", "chat_busy"]

CONTEXT_EXCHANGES = 3     # how many earlier question/answer pairs a follow-up is sent with
CONTEXT_CHARS = 1200      # how much of each earlier answer
_busy: set = set()        # run_ids with a reply in progress (one at a time per agent)
_tasks: set = set()


def chat_busy(run_id) -> bool:
    return str(run_id) in _busy


async def _current_conversation(conn, run_id) -> int:
    cursor = conn.cursor(row_factory=dict_row)
    await cursor.execute("SELECT coalesce(max(conversation), 1) AS c FROM files.chat_messages WHERE run_id = %s",
                         (run_id,))
    return (await cursor.fetchone())["c"]


async def chat_messages(run_id, conversation: int | None = None) -> dict:
    """The current (or given) conversation, plus every pinned answer."""
    async with pool.connection() as conn:
        number = conversation or await _current_conversation(conn, run_id)
        cursor = conn.cursor(row_factory=dict_row)
        fields = """id, conversation, role, content, inputs, outputs, status, error, trace, cost_usd::float8 AS cost_usd,
                    duration_ms, revision, pinned, created_at"""
        await cursor.execute(f"SELECT {fields} FROM files.chat_messages WHERE run_id = %s AND conversation = %s ORDER BY id",
                             (run_id, number))
        messages = await cursor.fetchall()
        await cursor.execute(
            f"""SELECT m.id, m.content, m.created_at,
                       (SELECT q.content FROM files.chat_messages q WHERE q.run_id = m.run_id AND q.role = 'user'
                        AND q.id < m.id ORDER BY q.id DESC LIMIT 1) AS question
                FROM files.chat_messages m WHERE m.run_id = %s AND m.pinned ORDER BY m.id DESC""", (run_id,))
        pinned = await cursor.fetchall()
    return {"conversation": number, "messages": messages, "pinned": pinned, "busy": chat_busy(run_id)}


async def pin_message(run_id, message_id: int, pinned: bool) -> bool:
    async with pool.connection() as conn:
        cursor = await conn.execute(
            "UPDATE files.chat_messages SET pinned = %s WHERE id = %s AND run_id = %s AND role = 'agent'",
            (pinned, message_id, run_id))
        return cursor.rowcount > 0


async def new_conversation(run_id) -> int:
    """Start a fresh conversation (earlier ones are kept; pinned answers stay pinned)."""
    async with pool.connection() as conn:
        number = await _current_conversation(conn, run_id)
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT count(*) AS n FROM files.chat_messages WHERE run_id = %s AND conversation = %s",
                             (run_id, number))
        return number + 1 if (await cursor.fetchone())["n"] else number


def _with_context(question: str, history: list[dict]) -> str:
    """The question, plus the last few exchanges so follow-ups make sense."""
    pairs, pending_q = [], None
    for m in history:
        if m["role"] == "user":
            pending_q = m["content"]
        elif pending_q is not None and m["status"] == "done":
            pairs.append((pending_q, m["content"]))
            pending_q = None
    pairs = pairs[-CONTEXT_EXCHANGES:]
    if not pairs:
        return question
    earlier = "\n\n".join(f"Q: {q}\nA: {a[:CONTEXT_CHARS]}" for q, a in pairs)
    return f"{question}\n\n(Earlier in this conversation, for context:\n\n{earlier})"


# ---------- the graph ----------

class ChatState(typing.TypedDict, total=False):
    code: str
    revision: int
    question: str          # what was sent (with context)
    inputs: dict | None
    reply_id: int          # the agent message to fill in
    token: str
    result: dict


async def chat_prepare(state: ChatState):
    token, _hosts = new_egress_token(state["code"])
    return {"token": token}


async def chat_execute(state: ChatState):
    try:
        result = await sandbox_run(current_run_id.get(), state["code"], state["question"], state.get("inputs"),
                                   state["token"])
    finally:
        drop_egress_token(state["token"])
    return {"result": result}


async def chat_record(state: ChatState):
    result = state["result"]
    trace = result.get("trace")
    cost = trace_cost(trace)
    ok = result.get("exit_code") == 0
    await log_sandbox_result(command=f"chat (revision {state.get('revision', 0)}): {state['question'][:500]}",
                             exit_code=result.get("exit_code"), stdout=result.get("stdout") or "",
                             stderr=result.get("stderr") or "", duration_ms=result.get("duration_ms"),
                             trace=trace, cost_usd=cost, inputs=state.get("inputs"))
    async with pool.connection() as conn:
        await conn.execute(
            """UPDATE files.chat_messages SET content = %s, status = %s, error = %s, trace = %s, cost_usd = %s,
                      duration_ms = %s WHERE id = %s""",
            ((result.get("stdout") or "").strip(), "done" if ok else "failed",
             None if ok else ((result.get("stderr") or "").strip()[-3000:] or "The agent crashed."),
             Jsonb(trace) if trace is not None else None, cost, result.get("duration_ms"), state["reply_id"]))
        if result.get("outputs"):
            await conn.execute("UPDATE files.chat_messages SET outputs = %s WHERE id = %s",
                               (Jsonb(result["outputs"]), state["reply_id"]))
    return {}


def build_chat_graph():
    graph = StateGraph(ChatState)
    for name, fn in [("chat_prepare", chat_prepare), ("chat_execute", chat_execute), ("chat_record", chat_record)]:
        graph.add_node(name, step(name, fn))
    graph.add_edge(START, "chat_prepare")
    graph.add_edge("chat_prepare", "chat_execute")
    graph.add_edge("chat_execute", "chat_record")
    graph.add_edge("chat_record", END)
    return graph


_chat_app = None


async def _reply(run_id, state: dict) -> None:
    global _chat_app
    current_run_id.set(run_id)
    if _chat_app is None:   # compiled on first use, sharing the build workflow's checkpointer
        _chat_app = build_chat_graph().compile(checkpointer=get_checkpointer())
    try:
        await _chat_app.ainvoke(state, {"configurable": {"thread_id": f"chat:{run_id}:{state['reply_id']}"}})
    except Exception as exc:
        await log_error("chat", exc)
        async with pool.connection() as conn:
            await conn.execute("UPDATE files.chat_messages SET status = 'failed', error = %s WHERE id = %s",
                               (f"Couldn't run it: {exc!r}", state["reply_id"]))
    finally:
        _busy.discard(str(run_id))


async def send_chat(run_id, code: str, revision: int, question: str, inputs: dict | None,
                    conversation: int | None = None) -> dict | None:
    """Save the question, start the agent's reply in the background. None if a reply is
    already in progress."""
    if str(run_id) in _busy:
        return None
    _busy.add(str(run_id))
    try:
        async with pool.connection() as conn:
            number = conversation or await _current_conversation(conn, run_id)
            cursor = conn.cursor(row_factory=dict_row)
            await cursor.execute(
                """SELECT role, content, status FROM files.chat_messages
                   WHERE run_id = %s AND conversation = %s ORDER BY id""", (run_id, number))
            history = await cursor.fetchall()
            await cursor.execute(
                """INSERT INTO files.chat_messages (run_id, conversation, role, content, inputs, revision)
                   VALUES (%s, %s, 'user', %s, %s, %s) RETURNING id""",
                (run_id, number, question, Jsonb(inputs) if inputs else None, revision))
            question_id = (await cursor.fetchone())["id"]
            await cursor.execute(
                """INSERT INTO files.chat_messages (run_id, conversation, role, status, revision)
                   VALUES (%s, %s, 'agent', 'running', %s) RETURNING id""", (run_id, number, revision))
            reply_id = (await cursor.fetchone())["id"]
    except Exception:
        _busy.discard(str(run_id))
        raise
    state = {"code": code, "revision": revision, "question": _with_context(question, history),
             "inputs": inputs, "reply_id": reply_id}
    task = asyncio.create_task(_reply(run_id, state))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return {"conversation": number, "question_id": question_id, "reply_id": reply_id}
