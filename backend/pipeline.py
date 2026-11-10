from __future__ import annotations

import atexit
import contextvars
import datetime
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from decimal import Decimal
from difflib import unified_diff
from typing import Any, Iterator, TypedDict

import duckdb
import networkx as nx
import sqlglot
import tiktoken
from langgraph.graph import END, START, StateGraph
from openai import OpenAI
from qdrant_client import QdrantClient, models
from sqlglot import exp
from sqlglot.errors import OptimizeError, ParseError
from sqlglot.optimizer.qualify import qualify
from sqlglot.optimizer.scope import build_scope

from backend.config import (
    chat_completion,
    get_current_log_user,
    get_openai_client,
    log_user_context,
    settings,
)
from backend.indexer import (
    create_qdrant_client,
    discover_databases,
    format_schema_ddl,
    get_embedder,
    load_fk_graphs,
    open_duckdb_readonly,
)

MAX_PRUNED_TABLES = 10
SHORTEST_PATH_CUTOFF = 2
MAX_RESULT_ROWS = 2000
MAX_UI_ROWS = 200

_STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "between", "by", "calculate", "count",
    "did", "do", "does", "each", "find", "for", "from", "give", "has", "have", "how",
    "in", "is", "it", "list", "many", "me", "more", "most", "much", "name", "number",
    "of", "on", "or", "per", "percentage", "rate", "show", "tell", "than", "that",
    "the", "their", "them", "there", "these", "they", "this", "to", "top", "total",
    "was", "were", "what", "when", "where", "which", "who", "whose", "with",
}

_FORBIDDEN_AST_NODES = (
    exp.Insert,
    exp.Update,
    exp.Delete,
    exp.Drop,
    exp.Alter,
    exp.Create,
    exp.Attach,
    exp.Detach,
    exp.Copy,
    exp.Command,
    exp.Pragma,
    exp.Merge,
    exp.Set,
    exp.Commit,
    exp.Rollback,
    exp.Transaction,
    exp.LoadData,
)

_ALLOWED_ROOT_AST = (exp.Select, exp.Union, exp.Intersect, exp.Except, exp.Subquery)

_STRATEGIES: list[tuple[str, str, str]] = [
    (
        "cte_first",
        "CTE-First Decomposition",
        "Structure the DuckDB SQL query using modular Common Table Expressions (WITH ... AS (...)) "
        "to separate filtering, joins, and aggregations cleanly before the final SELECT.",
    ),
    (
        "subquery_first",
        "Subquery-First Nesting",
        "Prefer nested subqueries, derived tables (FROM (...)), or scalar/IN subqueries "
        "where appropriate to isolate filtering or pre-aggregation steps.",
    ),
    (
        "direct_join",
        "Direct Join & Flat Aggregation",
        "Write a concise, single-block DuckDB SELECT query using direct INNER/LEFT JOIN clauses, "
        "inline CASE expressions, GROUP BY, HAVING, and ORDER BY without CTEs.",
    ),
]

_qdrant_lock = threading.RLock()
_qdrant_client: QdrantClient | None = None
_fk_graphs_cache: dict[str, nx.Graph] | None = None
_fk_graphs_mtime: float | None = None
_tiktoken_enc = tiktoken.get_encoding("cl100k_base")


def get_qdrant_client() -> QdrantClient:
    global _qdrant_client
    with _qdrant_lock:
        if _qdrant_client is None:
            _qdrant_client = create_qdrant_client()
        return _qdrant_client


@contextmanager
def qdrant_session() -> Iterator[QdrantClient]:
    with _qdrant_lock:
        yield get_qdrant_client()


def close_qdrant_client() -> None:
    global _qdrant_client
    with _qdrant_lock:
        if _qdrant_client is not None:
            _qdrant_client.close()
            _qdrant_client = None


atexit.register(close_qdrant_client)


def get_fk_graphs(force_reload: bool = False) -> dict[str, nx.Graph]:
    global _fk_graphs_cache, _fk_graphs_mtime
    path = settings.fk_graph_path
    current_mtime = path.stat().st_mtime if path.exists() else None
    if force_reload or _fk_graphs_cache is None or current_mtime != _fk_graphs_mtime:
        _fk_graphs_cache = load_fk_graphs(path)
        _fk_graphs_mtime = current_mtime
    return _fk_graphs_cache


def count_tokens(text: str) -> int:
    return len(_tiktoken_enc.encode(text or ""))


def strip_sql_fences(raw_text: str) -> str:
    text = (raw_text or "").strip()
    fence_match = re.search(r"```(?:sql)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    if fence_match:
        text = fence_match.group(1).strip()
    lines = text.splitlines()
    for idx, line in enumerate(lines):
        if re.match(r"^\s*(WITH|SELECT)\b", line, flags=re.IGNORECASE):
            text = "\n".join(lines[idx:]).strip()
            break
    return text.rstrip(";").strip()


def _extract_value_query_phrases(question: str, evidence: str) -> list[str]:
    combined = f"{question} {evidence}".strip()
    phrases: list[str] = []
    seen: set[str] = set()

    def _add(p: str) -> None:
        cleaned = p.strip(" \t\r\n.,?!:;()[]{}\"'`")
        if len(cleaned) >= 2 and cleaned.lower() not in _STOPWORDS:
            key = cleaned.lower()
            if key not in seen:
                seen.add(key)
                phrases.append(cleaned)

    for m in re.findall(r"'([^']+)'|\"([^\"]+)\"", combined):
        _add(m[0] or m[1])

    for m in re.findall(r"\b[A-Z][A-Za-z0-9&/\-]*(?:\s+[A-Z0-9][A-Za-z0-9&/\-]*){0,3}", combined):
        _add(m)

    tokens = [t for t in re.findall(r"[A-Za-z0-9_\-/]+", combined) if t.lower() not in _STOPWORDS]
    for n in (3, 2, 1):
        for i in range(len(tokens) - n + 1):
            _add(" ".join(tokens[i : i + n]))

    return phrases[:24]


def validate_sql_ast(
    sql: str,
    pruned_schema_map: dict[str, dict[str, str]],
) -> dict[str, Any]:
    cleaned = strip_sql_fences(sql)
    if not cleaned:
        return {
            "passed": False,
            "error_reason": "Empty SQL string produced.",
            "referenced_tables": [],
            "referenced_columns": [],
        }

    try:
        trees = sqlglot.parse(cleaned, read="duckdb")
    except ParseError as exc:
        return {
            "passed": False,
            "error_reason": f"DuckDB SQL syntax parse error: {exc}",
            "referenced_tables": [],
            "referenced_columns": [],
        }

    trees = [t for t in trees if t is not None]
    if len(trees) != 1:
        return {
            "passed": False,
            "error_reason": f"Expected exactly 1 SQL statement, found {len(trees)}.",
            "referenced_tables": [],
            "referenced_columns": [],
        }

    tree = trees[0]
    if not isinstance(tree, _ALLOWED_ROOT_AST):
        return {
            "passed": False,
            "error_reason": f"Blocked non-SELECT statement of type '{type(tree).__name__}'.",
            "referenced_tables": [],
            "referenced_columns": [],
        }

    for node in tree.walk():
        if isinstance(node, _FORBIDDEN_AST_NODES):
            return {
                "passed": False,
                "error_reason": (
                    f"Forbidden AST node '{type(node).__name__}' detected; "
                    "only read-only SELECT queries are permitted."
                ),
                "referenced_tables": [],
                "referenced_columns": [],
            }

    allowed_tables_lower = {tbl.lower(): tbl for tbl in pruned_schema_map}
    ref_tables: list[str] = []
    ref_columns: list[str] = []

    try:
        root_scope = build_scope(tree)
        if root_scope is not None:
            for scope in root_scope.traverse():
                for src in scope.sources.values():
                    if isinstance(src, exp.Table):
                        if src.db and src.db.lower() not in ("main", "attached_db"):
                            return {
                                "passed": False,
                                "error_reason": f"Cross-database reference '{src.db}.{src.name}' is not allowed.",
                                "referenced_tables": ref_tables,
                                "referenced_columns": ref_columns,
                            }
                        tbl_lower = src.name.lower()
                        if tbl_lower not in allowed_tables_lower:
                            return {
                                "passed": False,
                                "error_reason": (
                                    f"Table '{src.name}' does not exist in the pruned schema "
                                    f"({', '.join(sorted(pruned_schema_map.keys()))})."
                                ),
                                "referenced_tables": ref_tables,
                                "referenced_columns": ref_columns,
                            }
                        canonical = allowed_tables_lower[tbl_lower]
                        if canonical not in ref_tables:
                            ref_tables.append(canonical)
                for col in scope.columns:
                    col_label = f"{col.table}.{col.name}" if col.table else col.name
                    if col_label not in ref_columns:
                        ref_columns.append(col_label)
    except Exception as exc:
        return {
            "passed": False,
            "error_reason": f"AST scope resolution failed: {exc}",
            "referenced_tables": ref_tables,
            "referenced_columns": ref_columns,
        }

    try:
        qualify(
            tree.copy(),
            schema=pruned_schema_map,
            dialect="duckdb",
            validate_qualify_columns=True,
        )
    except OptimizeError as exc:
        return {
            "passed": False,
            "error_reason": f"Schema validation error: {exc}",
            "referenced_tables": ref_tables,
            "referenced_columns": ref_columns,
        }

    return {
        "passed": True,
        "error_reason": None,
        "referenced_tables": ref_tables,
        "referenced_columns": ref_columns,
    }


def _has_string_literal_in_where(sql: str) -> bool:
    try:
        tree = sqlglot.parse_one(sql, read="duckdb")
    except ParseError:
        return False
    for where_node in tree.find_all(exp.Where):
        for lit in where_node.find_all(exp.Literal):
            if lit.is_string:
                return True
    return False


def _has_top_level_order_by(sql: str) -> bool:
    try:
        tree = sqlglot.parse_one(sql, read="duckdb")
        return tree.args.get("order") is not None
    except ParseError:
        return False


def _json_safe_cell(val: Any) -> Any:
    if isinstance(val, Decimal):
        return float(val)
    if isinstance(val, (datetime.datetime, datetime.date, datetime.time)):
        return val.isoformat()
    if isinstance(val, (bytes, bytearray)):
        return val.hex()
    return val


def execute_readonly_duckdb(
    db_path: Any,
    sql: str,
    timeout_seconds: float | None = None,
) -> dict[str, Any]:
    timeout = timeout_seconds if timeout_seconds is not None else settings.query_timeout_seconds
    t0 = time.perf_counter()
    con = open_duckdb_readonly(db_path)
    timed_out = False

    def _abort() -> None:
        nonlocal timed_out
        timed_out = True
        try:
            con.interrupt()
        except Exception:
            pass

    timer = threading.Timer(timeout, _abort)
    timer.daemon = True
    timer.start()

    try:
        cursor = con.execute(sql)
        columns = [desc[0] for desc in (cursor.description or [])]
        fetched = cursor.fetchmany(MAX_RESULT_ROWS + 1)
        truncated = len(fetched) > MAX_RESULT_ROWS
        if truncated:
            fetched = fetched[:MAX_RESULT_ROWS]
        rows = [[_json_safe_cell(val) for val in tuple(r)] for r in fetched]
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "ok": True,
            "error": None,
            "columns": columns,
            "rows": rows,
            "row_count": len(rows),
            "truncated": truncated,
            "elapsed_ms": elapsed_ms,
        }
    except duckdb.Error as exc:
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        err_msg = (
            f"Query execution exceeded {timeout:.1f}s timeout"
            if timed_out
            else str(exc)
        )
        return {
            "ok": False,
            "error": err_msg,
            "columns": [],
            "rows": [],
            "row_count": 0,
            "truncated": False,
            "elapsed_ms": elapsed_ms,
        }
    finally:
        timer.cancel()
        con.close()


class PipelineState(TypedDict, total=False):
    db_id: str
    question: str
    evidence: str
    user_name: str
    user_email: str

    # schema_linker
    all_tables: list[str]
    pruned_tables: list[str]
    dropped_tables: list[str]
    seed_tables: list[str]
    bridging_tables: list[str]
    matched_values: list[dict[str, Any]]
    matched_schema_hits: list[dict[str, Any]]
    fk_paths: list[dict[str, Any]]
    pruned_ddl: str
    full_ddl: str
    full_schema_tokens: int
    pruned_schema_tokens: int
    token_reduction_pct: float
    pruned_schema_map: dict[str, dict[str, str]]

    # sql_generator
    candidates: list[dict[str, Any]]

    # ast_guardrail
    ast_results: list[dict[str, Any]]

    # execution_repair
    execution_results: list[dict[str, Any]]
    total_repair_loops: int

    # consensus_selector
    consensus_clusters: list[dict[str, Any]]
    winning_candidate_id: str | None
    final_sql: str
    final_columns: list[str]
    final_rows: list[list[Any]]
    consensus_ratio: str
    consensus_agreement_count: int
    consensus_total_valid: int

    # telemetry
    node_telemetry: dict[str, dict[str, Any]]


def _record_node_telemetry(
    state: PipelineState,
    node_name: str,
    start_time: float,
    end_time: float,
    perf_start: float,
    input_tokens: int,
    output_tokens: int,
    artifacts: dict[str, Any],
) -> dict[str, dict[str, Any]]:
    telemetry = dict(state.get("node_telemetry") or {})
    telemetry[node_name] = {
        "start_time": start_time,
        "end_time": end_time,
        "duration_ms": round((time.perf_counter() - perf_start) * 1000.0, 2),
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "artifacts": artifacts,
    }
    return telemetry


def schema_linker(state: PipelineState) -> PipelineState:
    start_time = time.time()
    perf_start = time.perf_counter()

    db_id = state["db_id"]
    question = state["question"]
    evidence = (state.get("evidence") or "").strip()

    graphs = get_fk_graphs()
    if db_id not in graphs:
        raise ValueError(
            f"Database '{db_id}' has not been indexed in {settings.fk_graph_path}. "
            f"Run: python -m backend.indexer --db {db_id}"
        )

    G = graphs[db_id]
    all_tables = sorted(G.nodes())
    embedder = get_embedder()
    db_filter = models.Filter(
        must=[models.FieldCondition(key="db_id", match=models.MatchValue(value=db_id))]
    )

    phrases = _extract_value_query_phrases(question, evidence)
    phrase_vecs = (
        embedder.encode(phrases, normalize_embeddings=True, show_progress_bar=False)
        if phrases
        else []
    )
    schema_query = f"{question}\nEvidence: {evidence}".strip() if evidence else question
    schema_vec = embedder.encode(schema_query, normalize_embeddings=True, show_progress_bar=False)

    matched_values_map: dict[tuple[str, str, str], dict[str, Any]] = {}
    combined_lower = f"{question} {evidence}".lower()

    with qdrant_session() as qdrant:
        for phrase, vec in zip(phrases, phrase_vecs):
            resp = qdrant.query_points(
                collection_name=settings.value_collection,
                query=vec.tolist(),
                query_filter=db_filter,
                limit=3,
                with_payload=True,
            )
            for pt in resp.points:
                payload = pt.payload or {}
                val = str(payload.get("value", ""))
                tbl = str(payload.get("table_name", ""))
                col = str(payload.get("column_name", ""))
                if not val or not tbl:
                    continue
                exact_substring = val.lower() in combined_lower
                if pt.score < 0.78 and not exact_substring:
                    continue
                key = (tbl, col, val)
                effective_score = max(float(pt.score), 0.99 if exact_substring else float(pt.score))
                if key not in matched_values_map or effective_score > matched_values_map[key]["score"]:
                    matched_values_map[key] = {
                        "table_name": tbl,
                        "column_name": col,
                        "value": val,
                        "score": round(effective_score, 4),
                        "exact_match": exact_substring,
                        "matched_query": phrase,
                    }

        schema_resp = qdrant.query_points(
            collection_name=settings.schema_collection,
            query=schema_vec.tolist(),
            query_filter=db_filter,
            limit=18,
            with_payload=True,
        )

    matched_values = sorted(
        matched_values_map.values(),
        key=lambda x: (x["exact_match"], x["score"]),
        reverse=True,
    )[:12]

    matched_schema_hits: list[dict[str, Any]] = []
    table_scores: dict[str, float] = {}
    for pt in schema_resp.points:
        payload = pt.payload or {}
        tbl = str(payload.get("table_name", ""))
        if not tbl or tbl not in G:
            continue
        score = round(float(pt.score), 4)
        matched_schema_hits.append(
            {
                "table_name": tbl,
                "column_name": payload.get("column_name"),
                "doc_type": payload.get("doc_type", "table"),
                "score": score,
                "text": str(payload.get("text", "")),
            }
        )
        if tbl not in table_scores or score > table_scores[tbl]:
            table_scores[tbl] = score

    # Seed tables from value matches + top schema hits, capped at MAX_PRUNED_TABLES
    seed_set: set[str] = {mv["table_name"] for mv in matched_values if mv["table_name"] in G}
    ranked_tables = sorted(table_scores.items(), key=lambda kv: kv[1], reverse=True)
    top_schema_score = ranked_tables[0][1] if ranked_tables else 0.0
    schema_added = 0
    for tbl, score in ranked_tables:
        if len(seed_set) >= MAX_PRUNED_TABLES:
            break
        if schema_added < 2 or (score >= max(0.58, top_schema_score - 0.10) and schema_added < 3):
            seed_set.add(tbl)
            schema_added += 1

    if not seed_set and all_tables:
        seed_set.update(all_tables[: min(3, len(all_tables))])

    seed_tables = sorted(seed_set)[:MAX_PRUNED_TABLES]
    linked_set: set[str] = set(seed_tables)
    fk_paths: list[dict[str, Any]] = []

    # Bounded NetworkX shortest-path traversal (cutoff=2, max 10 tables)
    if len(seed_tables) >= 2:
        for i, src in enumerate(seed_tables):
            sp_map = nx.single_source_shortest_path(G, src, cutoff=SHORTEST_PATH_CUTOFF)
            for dst in seed_tables[i + 1 :]:
                if dst not in sp_map:
                    continue
                path = sp_map[dst]
                candidate_union = linked_set | set(path)
                if len(candidate_union) > MAX_PRUNED_TABLES:
                    continue
                linked_set = candidate_union
                edges_along_path = [
                    {
                        "from_table": a,
                        "to_table": b,
                        "inferred": bool(G[a][b].get("inferred")),
                        "relations": G[a][b].get("relations", []),
                    }
                    for a, b in zip(path[:-1], path[1:])
                ]
                fk_paths.append(
                    {
                        "source": src,
                        "target": dst,
                        "path": path,
                        "edges": edges_along_path,
                    }
                )

    pruned_tables = sorted(linked_set)[:MAX_PRUNED_TABLES]
    bridging_tables = sorted(set(pruned_tables) - set(seed_tables))
    dropped_tables = sorted(set(all_tables) - set(pruned_tables))

    subgraph_edges = [
        {
            "from_table": u,
            "to_table": v,
            "inferred": bool(G[u][v].get("inferred")),
            "relations": G[u][v].get("relations", []),
        }
        for u, v in sorted(G.subgraph(pruned_tables).edges())
    ]

    full_ddl = format_schema_ddl(G, all_tables)
    pruned_ddl = format_schema_ddl(G, pruned_tables)
    full_tokens = count_tokens(full_ddl)
    pruned_tokens = count_tokens(pruned_ddl)
    reduction_pct = (
        round(((full_tokens - pruned_tokens) / full_tokens) * 100.0, 2)
        if full_tokens > 0
        else 0.0
    )

    pruned_schema_map: dict[str, dict[str, str]] = {}
    for tbl in pruned_tables:
        cols = G.nodes[tbl].get("columns", [])
        pruned_schema_map[tbl] = {c["name"]: (c.get("type") or "VARCHAR") for c in cols}

    end_time = time.time()
    telemetry = _record_node_telemetry(
        state,
        "schema_linker",
        start_time,
        end_time,
        perf_start,
        input_tokens=0,
        output_tokens=0,
        artifacts={
            "all_tables": all_tables,
            "seed_tables": seed_tables,
            "bridging_tables": bridging_tables,
            "pruned_tables": pruned_tables,
            "dropped_tables": dropped_tables,
            "matched_values": matched_values,
            "fk_paths": fk_paths,
            "subgraph_edges": subgraph_edges,
            "full_schema_tokens": full_tokens,
            "pruned_schema_tokens": pruned_tokens,
            "token_reduction_pct": reduction_pct,
        },
    )

    return {
        "all_tables": all_tables,
        "pruned_tables": pruned_tables,
        "dropped_tables": dropped_tables,
        "seed_tables": seed_tables,
        "bridging_tables": bridging_tables,
        "matched_values": matched_values,
        "matched_schema_hits": matched_schema_hits[:10],
        "fk_paths": fk_paths,
        "pruned_ddl": pruned_ddl,
        "full_ddl": full_ddl,
        "full_schema_tokens": full_tokens,
        "pruned_schema_tokens": pruned_tokens,
        "token_reduction_pct": reduction_pct,
        "pruned_schema_map": pruned_schema_map,
        "node_telemetry": telemetry,
    }


def _format_matched_values_hint(matched_values: list[dict[str, Any]]) -> str:
    if not matched_values:
        return "None"
    return "\n".join(
        f"- {mv['table_name']}.{mv['column_name']} = {mv['value']!r} (score={mv['score']})"
        for mv in matched_values
    )


def sql_generator(state: PipelineState) -> PipelineState:
    start_time = time.time()
    perf_start = time.perf_counter()

    client = get_openai_client()
    question = state["question"]
    evidence = (state.get("evidence") or "").strip() or "None"
    pruned_ddl = state["pruned_ddl"]
    matched_hint = _format_matched_values_hint(state.get("matched_values") or [])

    user_prompt = (
        f"### Pruned DuckDB Schema\n{pruned_ddl}\n\n"
        f"### Matched Database Cell Values\n{matched_hint}\n\n"
        f"### Business Evidence\n{evidence}\n\n"
        f"### Question\n{question}\n\n"
        "Return ONLY a single valid DuckDB SELECT query wrapped in ```sql ... ```."
    )

    def _generate_one(idx: int, strategy_id: str, strategy_label: str, directive: str) -> dict[str, Any]:
        sys_prompt = (
            "You are an expert DuckDB SQL data engineer answering analytical queries.\n"
            f"Strategy requirement ({strategy_label}): {directive}\n"
            "Rules:\n"
            "1. Emit ONLY a single read-only DuckDB SELECT (or WITH ... SELECT) query.\n"
            "2. Use ONLY tables and columns declared in the provided schema.\n"
            "3. Quote identifiers containing spaces, punctuation, or SQL keywords using double quotes \"...\". "
            "ALWAYS use single quotes '...' for string literals.\n"
            "4. For division/percentages, cast numerator to DOUBLE (CAST(x AS DOUBLE) / NULLIF(y, 0)).\n"
            "5. For date substrings stored as text or dates, prefer SUBSTR(CAST(col AS VARCHAR), 1, 4) or YEAR(TRY_CAST(col AS DATE)).\n"
            "6. Use exact cell value spellings from Matched Database Cell Values when filtering.\n"
            "7. Filter out NULLs before ASC/DESC ranking when finding extremes."
        )
        if idx > 0:
            time.sleep(0.35 * idx)
        t0 = time.perf_counter()
        resp = chat_completion(
            client,
            log_context={
                "stage": "sql_generator",
                "db_id": state["db_id"],
                "strategy": strategy_id,
                "question": question,
                "evidence": evidence,
                "user_name": state.get("user_name", ""),
                "user_email": state.get("user_email", ""),
                "pruned_tables": state.get("pruned_tables", []),
                "matched_values_count": len(state.get("matched_values") or []),
                "token_reduction_pct": state.get("token_reduction_pct"),
            },
            model=settings.llm_model,
            temperature=settings.llm_temperature,
            messages=[
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": user_prompt},
            ],
        )
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        raw_content = resp.choices[0].message.content or ""
        usage = resp.usage
        in_tok = int(usage.prompt_tokens) if usage and usage.prompt_tokens is not None else count_tokens(sys_prompt + user_prompt)
        out_tok = int(usage.completion_tokens) if usage and usage.completion_tokens is not None else count_tokens(raw_content)
        return {
            "id": f"cand_{idx + 1}_{strategy_id}",
            "strategy": strategy_id,
            "strategy_label": strategy_label,
            "sql": strip_sql_fences(raw_content),
            "raw_response": raw_content,
            "input_tokens": in_tok,
            "output_tokens": out_tok,
            "latency_ms": elapsed_ms,
        }

    candidates: list[dict[str, Any]] = []
    errors: list[str] = []
    with ThreadPoolExecutor(max_workers=3) as pool:
        future_map = [
            (
                idx,
                strat_id,
                label,
                pool.submit(
                    contextvars.copy_context().run,
                    _generate_one,
                    idx,
                    strat_id,
                    label,
                    directive,
                ),
            )
            for idx, (strat_id, label, directive) in enumerate(_STRATEGIES)
        ]
        for idx, strat_id, label, fut in future_map:
            try:
                candidates.append(fut.result())
            except Exception as exc:
                err_text = str(exc)
                errors.append(err_text)
                candidates.append(
                    {
                        "id": f"cand_{idx + 1}_{strat_id}",
                        "strategy": strat_id,
                        "strategy_label": label,
                        "sql": "",
                        "raw_response": "",
                        "error": err_text,
                        "input_tokens": 0,
                        "output_tokens": 0,
                        "latency_ms": 0.0,
                    }
                )

    if len(errors) == len(_STRATEGIES):
        raise RuntimeError(errors[0])

    total_in = sum(c["input_tokens"] for c in candidates)
    total_out = sum(c["output_tokens"] for c in candidates)
    end_time = time.time()

    telemetry = _record_node_telemetry(
        state,
        "sql_generator",
        start_time,
        end_time,
        perf_start,
        input_tokens=total_in,
        output_tokens=total_out,
        artifacts={"candidates": candidates},
    )

    return {"candidates": candidates, "node_telemetry": telemetry}


def ast_guardrail(state: PipelineState) -> PipelineState:
    start_time = time.time()
    perf_start = time.perf_counter()

    pruned_schema_map = state["pruned_schema_map"]
    candidates = state.get("candidates") or []
    ast_results: list[dict[str, Any]] = []

    for cand in candidates:
        if cand.get("error") and not cand.get("sql"):
            verdict = {
                "passed": False,
                "error_reason": f"SQL generation failed: {cand['error']}",
                "referenced_tables": [],
                "referenced_columns": [],
            }
        else:
            verdict = validate_sql_ast(cand["sql"], pruned_schema_map)
        ast_results.append(
            {
                "id": cand["id"],
                "strategy": cand["strategy"],
                "strategy_label": cand["strategy_label"],
                "sql": cand["sql"],
                "passed": verdict["passed"],
                "error_reason": verdict["error_reason"],
                "referenced_tables": verdict["referenced_tables"],
                "referenced_columns": verdict["referenced_columns"],
            }
        )

    passed_count = sum(1 for r in ast_results if r["passed"])
    end_time = time.time()

    telemetry = _record_node_telemetry(
        state,
        "ast_guardrail",
        start_time,
        end_time,
        perf_start,
        input_tokens=0,
        output_tokens=0,
        artifacts={
            "passed_count": passed_count,
            "total_count": len(ast_results),
            "ast_results": ast_results,
        },
    )
    return {"ast_results": ast_results, "node_telemetry": telemetry}


def _repair_candidate_sql(
    client: OpenAI,
    question: str,
    evidence: str,
    pruned_ddl: str,
    matched_hint: str,
    broken_sql: str,
    error_message: str,
    db_id: str = "",
    strategy: str = "",
    attempt: int = 1,
    user_name: str = "",
    user_email: str = "",
) -> tuple[str, int, int]:
    sys_prompt = (
        "You are an expert DuckDB SQL debugger. Fix the provided DuckDB SELECT query based on the "
        "exact execution error or zero-row string-literal mismatch and schema. Return ONLY a single "
        "valid DuckDB SELECT query wrapped in ```sql ... ```. Use single quotes '...' for string "
        "literals and double quotes \"...\" only for identifiers with spaces/special characters."
    )
    user_prompt = (
        f"### Pruned DuckDB Schema\n{pruned_ddl}\n\n"
        f"### Matched Database Cell Values\n{matched_hint}\n\n"
        f"### Business Evidence\n{evidence or 'None'}\n\n"
        f"### Question\n{question}\n\n"
        f"### Failed SQL\n```sql\n{broken_sql}\n```\n\n"
        f"### Observed Error / Issue\n{error_message}\n\n"
        "Diagnose the root cause and output the corrected DuckDB SELECT query."
    )
    resp = chat_completion(
        client,
        log_context={
            "stage": "execution_repair",
            "db_id": db_id,
            "strategy": strategy,
            "attempt": attempt,
            "question": question,
            "evidence": evidence,
            "user_name": user_name,
            "user_email": user_email,
            "error_trigger": error_message,
        },
        model=settings.llm_model,
        temperature=0.1,
        messages=[
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": user_prompt},
        ],
    )
    raw = resp.choices[0].message.content or ""
    usage = resp.usage
    in_tok = int(usage.prompt_tokens) if usage and usage.prompt_tokens is not None else count_tokens(sys_prompt + user_prompt)
    out_tok = int(usage.completion_tokens) if usage and usage.completion_tokens is not None else count_tokens(raw)
    return strip_sql_fences(raw), in_tok, out_tok


def _build_sql_diff(old_sql: str, new_sql: str) -> str:
    if old_sql.strip() == new_sql.strip():
        return ""
    return "\n".join(
        unified_diff(
            old_sql.splitlines(),
            new_sql.splitlines(),
            fromfile="before.sql",
            tofile="repaired.sql",
            lineterm="",
        )
    )


def execution_repair(state: PipelineState) -> PipelineState:
    start_time = time.time()
    perf_start = time.perf_counter()

    db_id = state["db_id"]
    databases = discover_databases()
    if db_id not in databases:
        raise FileNotFoundError(f"Database '{db_id}' not found under {settings.bird_dataset_path} or {settings.uploads_dir}")
    db_path = databases[db_id]

    ast_results = state.get("ast_results") or []
    pruned_schema_map = state["pruned_schema_map"]
    pruned_ddl = state["pruned_ddl"]
    question = state["question"]
    evidence = (state.get("evidence") or "").strip()
    matched_hint = _format_matched_values_hint(state.get("matched_values") or [])
    max_retries = settings.max_repair_retries

    client = get_openai_client() if any(r["passed"] for r in ast_results) else None

    def _run_candidate_loop(ast_item: dict[str, Any]) -> dict[str, Any]:
        if not ast_item["passed"]:
            return {
                "id": ast_item["id"],
                "strategy": ast_item["strategy"],
                "strategy_label": ast_item["strategy_label"],
                "passed_ast": False,
                "initial_sql": ast_item["sql"],
                "final_sql": ast_item["sql"],
                "status": "ast_rejected",
                "retries_used": 0,
                "attempts": [],
                "columns": [],
                "rows": [],
                "row_count": 0,
                "error": ast_item["error_reason"],
                "repair_input_tokens": 0,
                "repair_output_tokens": 0,
            }

        current_sql = ast_item["sql"]
        attempts: list[dict[str, Any]] = []
        retries_used = 0
        total_in = 0
        total_out = 0
        final_status = "failed"
        final_cols: list[str] = []
        final_rows: list[list[Any]] = []
        last_error: str | None = None

        for attempt_idx in range(max_retries + 1):
            if attempt_idx > 0:
                ast_check = validate_sql_ast(current_sql, pruned_schema_map)
                if not ast_check["passed"]:
                    err_reason = f"Repaired SQL rejected by AST guardrail: {ast_check['error_reason']}"
                    attempts.append(
                        {
                            "attempt": attempt_idx,
                            "sql": current_sql,
                            "status": "ast_rejected",
                            "error": err_reason,
                            "row_count": 0,
                            "elapsed_ms": 0.0,
                            "diff": attempts[-1].get("next_diff", "") if attempts else "",
                        }
                    )
                    last_error = err_reason
                    if attempt_idx < max_retries and client is not None:
                        retries_used += 1
                        new_sql, r_in, r_out = _repair_candidate_sql(
                            client,
                            question,
                            evidence,
                            pruned_ddl,
                            matched_hint,
                            current_sql,
                            err_reason,
                            db_id=db_id,
                            strategy=ast_item["strategy"],
                            attempt=attempt_idx + 1,
                            user_name=state.get("user_name", ""),
                            user_email=state.get("user_email", ""),
                        )
                        total_in += r_in
                        total_out += r_out
                        attempts[-1]["repair_input_tokens"] = r_in
                        attempts[-1]["repair_output_tokens"] = r_out
                        attempts[-1]["next_diff"] = _build_sql_diff(current_sql, new_sql)
                        current_sql = new_sql
                        continue
                    break

            exec_res = execute_readonly_duckdb(db_path, current_sql)
            if exec_res["ok"] and exec_res["row_count"] > 0:
                attempts.append(
                    {
                        "attempt": attempt_idx,
                        "sql": current_sql,
                        "status": "success",
                        "error": None,
                        "row_count": exec_res["row_count"],
                        "elapsed_ms": exec_res["elapsed_ms"],
                        "diff": attempts[-1].get("next_diff", "") if attempts else "",
                    }
                )
                final_status = "success"
                final_cols = exec_res["columns"]
                final_rows = exec_res["rows"]
                last_error = None
                break

            # Repair triggers ONLY on DuckDB execution errors OR 0-row returns with a WHERE string literal
            if exec_res["ok"] and exec_res["row_count"] == 0 and not _has_string_literal_in_where(current_sql):
                attempts.append(
                    {
                        "attempt": attempt_idx,
                        "sql": current_sql,
                        "status": "zero_rows",
                        "error": "Query returned 0 rows (no hardcoded string literal in WHERE; repair skipped).",
                        "row_count": 0,
                        "elapsed_ms": exec_res["elapsed_ms"],
                        "diff": attempts[-1].get("next_diff", "") if attempts else "",
                    }
                )
                final_status = "zero_rows"
                final_cols = exec_res["columns"]
                final_rows = []
                last_error = None
                break

            if not exec_res["ok"]:
                issue = f"DuckDB execution error: {exec_res['error']}"
                attempt_status = "duckdb_error"
            else:
                issue = (
                    "Query returned 0 rows with a hardcoded string literal in WHERE. "
                    "Verify string literal casing/spelling against Matched Database Cell Values or sample values."
                )
                attempt_status = "zero_rows"

            attempts.append(
                {
                    "attempt": attempt_idx,
                    "sql": current_sql,
                    "status": attempt_status,
                    "error": issue,
                    "row_count": 0,
                    "elapsed_ms": exec_res["elapsed_ms"],
                    "diff": attempts[-1].get("next_diff", "") if attempts else "",
                }
            )
            last_error = issue
            if exec_res["ok"]:
                final_status = "zero_rows"
                final_cols = exec_res["columns"]
                final_rows = []

            if attempt_idx < max_retries and client is not None:
                retries_used += 1
                new_sql, r_in, r_out = _repair_candidate_sql(
                    client,
                    question,
                    evidence,
                    pruned_ddl,
                    matched_hint,
                    current_sql,
                    issue,
                    db_id=db_id,
                    strategy=ast_item["strategy"],
                    attempt=attempt_idx + 1,
                    user_name=state.get("user_name", ""),
                    user_email=state.get("user_email", ""),
                )
                total_in += r_in
                total_out += r_out
                attempts[-1]["repair_input_tokens"] = r_in
                attempts[-1]["repair_output_tokens"] = r_out
                attempts[-1]["next_diff"] = _build_sql_diff(current_sql, new_sql)
                current_sql = new_sql

        return {
            "id": ast_item["id"],
            "strategy": ast_item["strategy"],
            "strategy_label": ast_item["strategy_label"],
            "passed_ast": True,
            "initial_sql": ast_item["sql"],
            "final_sql": current_sql,
            "status": final_status,
            "retries_used": retries_used,
            "attempts": attempts,
            "columns": final_cols,
            "rows": final_rows,
            "row_count": len(final_rows),
            "error": last_error,
            "repair_input_tokens": total_in,
            "repair_output_tokens": total_out,
        }

    execution_results: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = [
            pool.submit(contextvars.copy_context().run, _run_candidate_loop, item)
            for item in ast_results
        ]
        for fut in futures:
            execution_results.append(fut.result())

    total_repair_loops = sum(r["retries_used"] for r in execution_results)
    total_in = sum(r["repair_input_tokens"] for r in execution_results)
    total_out = sum(r["repair_output_tokens"] for r in execution_results)
    end_time = time.time()

    telemetry_exec = [{**r, "rows": r["rows"][:MAX_UI_ROWS]} for r in execution_results]
    telemetry = _record_node_telemetry(
        state,
        "execution_repair",
        start_time,
        end_time,
        perf_start,
        input_tokens=total_in,
        output_tokens=total_out,
        artifacts={
            "total_repair_loops": total_repair_loops,
            "execution_results": telemetry_exec,
        },
    )

    return {
        "execution_results": execution_results,
        "total_repair_loops": total_repair_loops,
        "node_telemetry": telemetry,
    }


def _canonical_cell(val: Any) -> tuple[str, Any]:
    if val is None:
        return ("NULL", "")
    if isinstance(val, bool):
        return ("BOOL", val)
    if isinstance(val, (int, float, Decimal)):
        return ("NUM", round(float(val), 6))
    if isinstance(val, (datetime.datetime, datetime.date, datetime.time)):
        return ("DATE", val.isoformat())
    return ("STR", str(val).strip())


def _result_signature(sql: str, rows: list[list[Any]]) -> tuple[Any, ...]:
    ordered = _has_top_level_order_by(sql)
    norm_rows = []
    for row in rows:
        cells = [_canonical_cell(v) for v in row]
        if not ordered:
            cells = sorted(cells)
        norm_rows.append(tuple(cells))
    if not ordered:
        norm_rows = sorted(norm_rows)
    return tuple(norm_rows)


def consensus_selector(state: PipelineState) -> PipelineState:
    start_time = time.time()
    perf_start = time.perf_counter()

    execution_results = state.get("execution_results") or []
    non_empty = [r for r in execution_results if r["status"] == "success" and r["row_count"] > 0]
    surviving = non_empty if non_empty else [
        r for r in execution_results if r["status"] == "zero_rows"
    ]

    clusters_by_sig: dict[tuple[Any, ...], list[dict[str, Any]]] = {}
    for res in surviving:
        sig = _result_signature(res["final_sql"], res["rows"])
        clusters_by_sig.setdefault(sig, []).append(res)

    ranked_clusters = sorted(
        clusters_by_sig.items(),
        key=lambda kv: (
            len(kv[1]),
            sum(1 for item in kv[1] if item["retries_used"] == 0),
            kv[1][0]["row_count"] > 0,
        ),
        reverse=True,
    )

    consensus_clusters: list[dict[str, Any]] = []
    for idx, (_sig, members) in enumerate(ranked_clusters):
        members_sorted = sorted(members, key=lambda m: m["retries_used"])
        consensus_clusters.append(
            {
                "cluster_id": idx + 1,
                "vote_count": len(members),
                "candidate_ids": [m["id"] for m in members_sorted],
                "strategies": [m["strategy_label"] for m in members_sorted],
                "row_count": members_sorted[0]["row_count"],
                "sample_preview": members_sorted[0]["rows"][:3],
                "representative_sql": members_sorted[0]["final_sql"],
            }
        )

    total_candidates = len(execution_results)
    if ranked_clusters:
        winning_members = sorted(ranked_clusters[0][1], key=lambda m: m["retries_used"])
        winner = winning_members[0]
        winning_id = winner["id"]
        final_sql = winner["final_sql"]
        final_columns = winner["columns"]
        final_rows = winner["rows"]
        agreement_count = len(winning_members)
        denom = len(surviving) if surviving else total_candidates
        consensus_ratio = f"{agreement_count}/{denom}"
    else:
        winning_id = None
        final_sql = ""
        final_columns = []
        final_rows = []
        agreement_count = 0
        consensus_ratio = f"0/{total_candidates}"

    end_time = time.time()
    telemetry = _record_node_telemetry(
        state,
        "consensus_selector",
        start_time,
        end_time,
        perf_start,
        input_tokens=0,
        output_tokens=0,
        artifacts={
            "winning_candidate_id": winning_id,
            "consensus_ratio": consensus_ratio,
            "agreement_count": agreement_count,
            "surviving_count": len(surviving),
            "total_candidates": total_candidates,
            "consensus_clusters": consensus_clusters,
        },
    )

    return {
        "consensus_clusters": consensus_clusters,
        "winning_candidate_id": winning_id,
        "final_sql": final_sql,
        "final_columns": final_columns,
        "final_rows": final_rows[:MAX_UI_ROWS],
        "consensus_ratio": consensus_ratio,
        "consensus_agreement_count": agreement_count,
        "consensus_total_valid": len(surviving),
        "node_telemetry": telemetry,
    }


def build_pipeline():
    builder = StateGraph(PipelineState)
    builder.add_node("schema_linker", schema_linker)
    builder.add_node("sql_generator", sql_generator)
    builder.add_node("ast_guardrail", ast_guardrail)
    builder.add_node("execution_repair", execution_repair)
    builder.add_node("consensus_selector", consensus_selector)

    builder.add_edge(START, "schema_linker")
    builder.add_edge("schema_linker", "sql_generator")
    builder.add_edge("sql_generator", "ast_guardrail")
    builder.add_edge("ast_guardrail", "execution_repair")
    builder.add_edge("execution_repair", "consensus_selector")
    builder.add_edge("consensus_selector", END)
    return builder.compile()


pipeline_app = build_pipeline()


def run_text2sql_pipeline(
    db_id: str,
    question: str,
    evidence: str = "",
    user_name: str = "",
    user_email: str = "",
) -> PipelineState:
    active = get_current_log_user()
    resolved_name = user_name.strip() or active["user_name"]
    resolved_email = user_email.strip().lower() or active["user_email"]
    initial_state: PipelineState = {
        "db_id": db_id,
        "question": question,
        "evidence": evidence,
        "user_name": resolved_name,
        "user_email": resolved_email,
        "node_telemetry": {},
    }
    with log_user_context(resolved_name, resolved_email):
        return pipeline_app.invoke(initial_state)
