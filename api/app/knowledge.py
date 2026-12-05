"""Knowledge graph: what validated, approved agents taught us, searchable by meaning.

    (agent) -USES-> (endpoint) -ON-> (site)
       |               |
       +--HAS--> (capability) <--PROVIDES--+

Recording: when a build is approved and its current revision ran successfully, Claude reads
the code and extracts the sites, endpoints (URL, purpose, key fields) and capabilities
("NHL live game scores") it relies on. They're stored in kg.nodes / kg.edges with
embeddings (the same local model as docs search).

Lookup: a new build's first step embeds the request and finds the closest capabilities,
endpoints and agents. The matches (expanded to their endpoints, sites and agents) go to
the planner and coder as validated resources, and to the UI.
"""

import time

from pydantic import *
from pydantic_ai import *
from psycopg.rows import *
from psycopg.types.json import *

from app.config import *
from app.db import *
from app.embeddings import *
from app.logs import *
from app.models import *

__all__ = ["record_agent", "kg_lookup", "kg_overview", "known_resources_text"]

# Lookup is two-stage: embeddings find candidates (similarity scores alone don't separate
# relevant from irrelevant well), then a quick Claude call keeps the ones that really fit.
CANDIDATE_FLOOR = 0.45   # loose cosine-similarity cutoff for candidates
MAX_CANDIDATES = 8


# ---------- extraction ----------

class EndpointInfo(BaseModel):
    method: str = Field(description="HTTP method, usually GET")
    url_template: str = Field(description="Full URL with placeholders for variable parts, "
                                          "e.g. https://api-web.nhle.com/v1/gamecenter/{game_id}/landing")
    purpose: str = Field(description="What this endpoint returns, in one sentence")
    key_fields: list[str] = Field(description="The response fields the agent reads, as paths like games[].homeTeam.score")


class SiteInfo(BaseModel):
    host: str
    description: str = Field(description="What this site/API is and what data it offers, 1-2 sentences, "
                                         "including whether it needs a key")
    endpoints: list[EndpointInfo]


class CapabilityInfo(BaseModel):
    name: str = Field(description="Short plain-English ability, e.g. 'NHL live game scores' or "
                                  "'Current weather for coordinates'")
    description: str = Field(description="One sentence: what you can get and for what")
    endpoint_urls: list[str] = Field(description="url_template values (from sites) that provide it")


class Extraction(BaseModel):
    agent_summary: str = Field(description="One sentence: what this agent does")
    sites: list[SiteInfo]
    capabilities: list[CapabilityInfo]


extractor = Agent(
    chat_model("knowledge"),
    output_type=NativeOutput(Extraction),
    instructions=(
        "You catalogue the external data sources a working Pydantic AI agent uses, so other agents "
        "can reuse them. From the code, list every external site it calls (ignore api.anthropic.com), "
        "each endpoint it calls with a URL template, what the endpoint returns and the fields the code "
        "reads, and 1-4 capabilities: reusable abilities those endpoints give, named generally enough "
        "to match future requests (e.g. 'NHL game scoring summary', not 'Flames points tonight'). "
        "Only describe what the code actually does."
    ),
    model_settings=model_settings("low"),
)


# ---------- storing ----------

async def _upsert_node(conn, kind: str, key: str, name: str, description: str | None,
                       data=None, embed_text: str | None = None) -> int:
    vector = to_pgvector((await embed_documents([embed_text]))[0]) if embed_text else None
    cursor = await conn.execute(
        """INSERT INTO kg.nodes (kind, key, name, description, data, embedding, embed_model)
           VALUES (%(kind)s, %(key)s, %(name)s, %(description)s, %(data)s, %(embedding)s::vector, %(model)s)
           ON CONFLICT (kind, key) DO UPDATE SET
             name = EXCLUDED.name, description = EXCLUDED.description, data = EXCLUDED.data,
             embedding = coalesce(EXCLUDED.embedding, kg.nodes.embedding),
             embed_model = coalesce(EXCLUDED.embed_model, kg.nodes.embed_model), updated_at = now()
           RETURNING id""",
        {"kind": kind, "key": key, "name": name, "description": description,
         "data": None if data is None else Jsonb(data),
         "embedding": vector, "model": settings.embed_model_id if vector else None})
    return (await cursor.fetchone())[0]


async def _edge(conn, src: int, relation: str, dst: int) -> None:
    await conn.execute("INSERT INTO kg.edges (src, relation, dst) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                       (src, relation, dst))


async def record_agent(run_id, description: str, code: str) -> dict:
    """Extract what this validated agent knows and add it to the graph."""
    started = time.perf_counter()
    result = await extractor.run(f"What the agent is for:\n{description}\n\nCode:\n```python\n{code}\n```")
    x: Extraction = result.output
    counts = {"sites": 0, "endpoints": 0, "capabilities": 0}
    async with pool.connection() as conn:
        async with conn.transaction():
            agent_id = await _upsert_node(conn, "agent", str(run_id), description[:200], x.agent_summary,
                                          embed_text=f"{description}\n{x.agent_summary}")
            endpoint_ids: dict[str, int] = {}
            for site in x.sites:
                host = site.host.lower()
                if host == "api.anthropic.com":
                    continue
                site_id = await _upsert_node(conn, "site", host, host, site.description,
                                             embed_text=f"{host}: {site.description}")
                counts["sites"] += 1
                for ep in site.endpoints:
                    key = f"{ep.method.upper()} {ep.url_template}"
                    ep_id = await _upsert_node(
                        conn, "endpoint", key, key, ep.purpose, data={"key_fields": ep.key_fields},
                        embed_text=f"{ep.purpose}. Fields: {', '.join(ep.key_fields)}. {ep.url_template}")
                    endpoint_ids[ep.url_template] = ep_id
                    counts["endpoints"] += 1
                    await _edge(conn, ep_id, "ON", site_id)
                    await _edge(conn, agent_id, "USES", ep_id)
            for cap in x.capabilities:
                cap_id = await _upsert_node(conn, "capability", cap.name.strip().lower(), cap.name, cap.description,
                                            embed_text=f"{cap.name}: {cap.description}")
                counts["capabilities"] += 1
                await _edge(conn, agent_id, "HAS", cap_id)
                for url in cap.endpoint_urls:
                    if url in endpoint_ids:
                        await _edge(conn, endpoint_ids[url], "PROVIDES", cap_id)
    return {**counts, "summary": x.agent_summary, "seconds": round(time.perf_counter() - started, 1)}


# ---------- lookup ----------

class Relevance(BaseModel):
    relevant: list[int] = Field(description="Numbers of the candidates that would genuinely help build "
                                            "an agent for the request (empty if none)")


relevance_judge = Agent(
    chat_model("knowledge_match"),
    output_type=NativeOutput(Relevance),
    instructions=(
        "A user wants a new AI agent built. You get their request and numbered candidates from a "
        "catalogue of data sources earlier agents used successfully. Keep only candidates whose data "
        "would directly help with this request (same domain and kind of data, e.g. an NHL scores "
        "endpoint for a question about NHL games). Reject anything only loosely related."
    ),
    model_settings=model_settings("low"),
)

async def _neighbours(cursor, node_id: int) -> list[dict]:
    await cursor.execute(
        """SELECT e.relation, 'out' AS direction, n.id, n.kind, n.key, n.name, n.description, n.data
             FROM kg.edges e JOIN kg.nodes n ON n.id = e.dst WHERE e.src = %(id)s
           UNION ALL
           SELECT e.relation, 'in', n.id, n.kind, n.key, n.name, n.description, n.data
             FROM kg.edges e JOIN kg.nodes n ON n.id = e.src WHERE e.dst = %(id)s""", {"id": node_id})
    return await cursor.fetchall()


async def kg_lookup(request: str) -> list[dict]:
    """Capabilities, endpoints and agents that match a request by meaning, each expanded
    with the endpoints, sites and agents connected to it."""
    vector = to_pgvector(await embed_query(request))
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute(
            """SELECT id, kind, key, name, description, data,
                      (1 - (embedding <=> %(v)s::vector))::float8 AS score
               FROM kg.nodes
               WHERE embedding IS NOT NULL AND embed_model = %(m)s AND kind IN ('capability', 'endpoint', 'agent')
               ORDER BY embedding <=> %(v)s::vector LIMIT %(k)s""",
            {"v": vector, "m": settings.embed_model_id, "k": MAX_CANDIDATES})
        candidates = [h for h in await cursor.fetchall() if h["score"] >= CANDIDATE_FLOOR]
        if not candidates:
            return []
        listing = "\n".join(f"{i}. [{c['kind']}] {c['name']}: {c['description'] or ''}"
                            for i, c in enumerate(candidates, 1))
        verdict = await relevance_judge.run(f"Request: {request}\n\nCandidates:\n{listing}")
        keep = {i for i in verdict.output.relevant if 1 <= i <= len(candidates)}
        hits = [c for i, c in enumerate(candidates, 1) if i in keep]
        matches = []
        for hit in hits:
            related = await _neighbours(cursor, hit["id"])
            endpoints = [r for r in related if r["kind"] == "endpoint"]
            # a capability's endpoints -> their sites; an endpoint's own site
            sites, agents = {}, {}
            for ep in endpoints + ([hit] if hit["kind"] == "endpoint" else []):
                for r in await _neighbours(cursor, ep["id"]):
                    if r["kind"] == "site":
                        sites[r["key"]] = r["description"]
                    if r["kind"] == "agent":
                        agents[r["key"]] = r["name"]
            for r in related:
                if r["kind"] == "agent":
                    agents[r["key"]] = r["name"]
                if r["kind"] == "site":
                    sites[r["key"]] = r["description"]
            matches.append({
                "kind": hit["kind"], "name": hit["name"], "description": hit["description"],
                "score": round(hit["score"], 3),
                "endpoints": [{"endpoint": e["key"], "purpose": e["description"],
                               "key_fields": (e["data"] or {}).get("key_fields", [])} for e in endpoints]
                             or ([{"endpoint": hit["key"], "purpose": hit["description"],
                                   "key_fields": (hit["data"] or {}).get("key_fields", [])}] if hit["kind"] == "endpoint" else []),
                "sites": [{"host": h, "description": d} for h, d in sites.items()],
                "agents": [{"run_id": k, "description": v} for k, v in agents.items() if k != hit["key"]]
                          + ([{"run_id": hit["key"], "description": hit["name"]}] if hit["kind"] == "agent" else []),
            })
    return matches


def known_resources_text(matches: list[dict]) -> str:
    """The lookup result as text for the planner and coder."""
    if not matches:
        return ""
    lines = ["Validated resources from earlier approved agents that may fit this request. They are "
             "proven to work; prefer them when they fit, and reuse their URLs and fields exactly:"]
    for m in matches:
        lines.append(f"- {m['kind'].capitalize()}: {m['name']} (match {m['score']}) - {m['description'] or ''}")
        for ep in m["endpoints"]:
            fields = ", ".join(ep["key_fields"][:12])
            lines.append(f"    endpoint {ep['endpoint']}: {ep['purpose']}" + (f" Fields: {fields}" if fields else ""))
        for s in m["sites"]:
            lines.append(f"    site {s['host']}: {s['description']}")
        for a in m["agents"][:3]:
            lines.append(f"    used by approved agent: {a['description']}")
    return "\n".join(lines)


async def kg_overview() -> dict:
    """The whole graph, grouped for the UI: capabilities with their endpoints, sites and agents."""
    async with pool.connection() as conn:
        cursor = conn.cursor(row_factory=dict_row)
        await cursor.execute("SELECT id, kind, key, name, description, data FROM kg.nodes ORDER BY kind, name")
        nodes = {n["id"]: n for n in await cursor.fetchall()}
        await cursor.execute("SELECT src, relation, dst FROM kg.edges")
        edges = await cursor.fetchall()
    def linked(node_id, relation, outgoing=True):
        return [nodes[e["dst"] if outgoing else e["src"]] for e in edges
                if e["relation"] == relation and (e["src"] if outgoing else e["dst"]) == node_id]
    capabilities = []
    for n in nodes.values():
        if n["kind"] != "capability":
            continue
        endpoints = linked(n["id"], "PROVIDES", outgoing=False)
        capabilities.append({
            "name": n["name"], "description": n["description"],
            "endpoints": [{"endpoint": e["key"], "purpose": e["description"],
                           "sites": [s["key"] for s in linked(e["id"], "ON")]} for e in endpoints],
            "agents": [{"run_id": a["key"], "description": a["name"]} for a in linked(n["id"], "HAS", outgoing=False)],
        })
    sites = [{"host": n["key"], "description": n["description"]} for n in nodes.values() if n["kind"] == "site"]
    counts = {k: sum(1 for n in nodes.values() if n["kind"] == k) for k in ("agent", "site", "endpoint", "capability")}
    return {"counts": counts, "capabilities": capabilities, "sites": sites}
