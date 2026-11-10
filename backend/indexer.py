from __future__ import annotations

import argparse
import csv
import io
import json
import re
import shutil
import sqlite3
import uuid
from functools import lru_cache
from pathlib import Path
from typing import Any

import duckdb
import networkx as nx
import pandas as pd
from qdrant_client import QdrantClient, models
from sentence_transformers import SentenceTransformer

from backend.config import chat_completion, get_openai_client, settings

MIN_CATEGORICAL_CARDINALITY = 2
MAX_CATEGORICAL_CARDINALITY = 500
MAX_CATEGORICAL_STR_LEN = 50
SAMPLE_SCAN_LIMIT = 10000
SAMPLE_VALUES_PER_COL = 5
FK_OVERLAP_SCAN_LIMIT = 50000
FK_OVERLAP_THRESHOLD = 0.75
EMBED_BATCH_SIZE = 128

_GENERIC_COL_NAMES = {
    "id", "name", "title", "type", "status", "state", "date", "time", "year", "month",
    "day", "created_at", "updated_at", "description", "notes", "comment", "comments",
    "value", "amount", "count", "total", "price", "rate", "score", "flag", "active",
}


def quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def to_snake_case(raw: str, fallback: str = "table") -> str:
    s = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", (raw or "").strip())
    s = re.sub(r"[^A-Za-z0-9]+", "_", s).strip("_").lower()
    if not s:
        s = fallback
    if s[0].isdigit():
        s = f"t_{s}"
    return s[:64]


@lru_cache(maxsize=2)
def get_embedder(model_name: str | None = None) -> SentenceTransformer:
    return SentenceTransformer(model_name or settings.embedding_model)


def _scan_db_root(root: Path, extensions: tuple[str, ...]) -> dict[str, Path]:
    if not root.exists():
        return {}
    dbs: dict[str, Path] = {}
    for ext in extensions:
        for path in sorted(root.rglob(ext)):
            if "__MACOSX" in path.parts or path.name.startswith("._"):
                continue
            if path.is_file() and path.stem not in dbs:
                dbs[path.stem] = path.resolve()
    return dbs


def discover_databases_with_source(
    dataset_path: Path | None = None,
    uploads_dir: Path | None = None,
) -> dict[str, dict[str, Any]]:
    bird_root = dataset_path or settings.bird_dataset_path
    upload_root = uploads_dir if uploads_dir is not None else (
        settings.uploads_dir if dataset_path is None else None
    )
    combined: dict[str, dict[str, Any]] = {}
    for db_id, path in _scan_db_root(bird_root, ("*.sqlite", "*.sqlite3", "*.db")).items():
        combined[db_id] = {
            "path": path,
            "source": "bird",
            "engine": "sqlite_via_duckdb",
        }
    if upload_root is not None:
        for db_id, path in _scan_db_root(
            upload_root, ("*.duckdb", "*.sqlite", "*.sqlite3", "*.db")
        ).items():
            if db_id not in combined:
                combined[db_id] = {
                    "path": path,
                    "source": "upload",
                    "engine": "duckdb" if path.suffix.lower() == ".duckdb" else "sqlite_via_duckdb",
                }
    return dict(sorted(combined.items()))


def discover_databases(dataset_path: Path | None = None) -> dict[str, Path]:
    with_src = discover_databases_with_source(dataset_path=dataset_path)
    return {db_id: meta["path"] for db_id, meta in with_src.items()}


def open_duckdb_readonly(db_path: Path) -> duckdb.DuckDBPyConnection:
    suffix = db_path.suffix.lower()
    if suffix == ".duckdb":
        return duckdb.connect(str(db_path.resolve()), read_only=True)

    con = duckdb.connect(":memory:")
    try:
        try:
            con.execute("LOAD sqlite")
        except duckdb.Error:
            con.execute("INSTALL sqlite; LOAD sqlite")
        escaped = db_path.resolve().as_posix().replace("'", "''")
        con.execute(f"ATTACH '{escaped}' AS attached_db (TYPE sqlite, READ_ONLY)")
        con.execute("USE attached_db")
        return con
    except Exception:
        con.close()
        raise


def _open_sqlite_ro(db_path: Path) -> sqlite3.Connection:
    uri = f"file:{db_path.resolve().as_posix()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def _load_bird_descriptions(db_path: Path) -> dict[str, dict[str, dict[str, str]]]:
    desc_dir = db_path.parent / "database_description"
    if not desc_dir.is_dir():
        return {}

    descriptions: dict[str, dict[str, dict[str, str]]] = {}
    for csv_path in desc_dir.glob("*.csv"):
        if csv_path.name.startswith("._"):
            continue
        table_key = csv_path.stem.lower()
        table_map: dict[str, dict[str, str]] = {}
        raw_bytes = csv_path.read_bytes()
        text = None
        for encoding in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
            try:
                text = raw_bytes.decode(encoding)
                break
            except UnicodeDecodeError:
                continue
        if text is None:
            continue

        reader = csv.DictReader(text.splitlines())
        for row in reader:
            norm_row = {
                (k or "").strip().lower(): (v or "").strip()
                for k, v in row.items()
                if k is not None
            }
            orig_col = norm_row.get("original_column_name", "")
            alias_col = norm_row.get("column_name", "")
            entry = {
                "column_alias": alias_col,
                "description": norm_row.get("column_description", ""),
                "value_description": norm_row.get("value_description", ""),
            }
            if orig_col:
                table_map[orig_col.lower()] = entry
            if alias_col and alias_col.lower() not in table_map:
                table_map[alias_col.lower()] = entry
        descriptions[table_key] = table_map
    return descriptions


def _truncate_sample(value: Any, max_len: int = 80) -> str:
    s = str(value).replace("\n", " ").replace("\r", " ").strip()
    return (s[: max_len - 3] + "...") if len(s) > max_len else s


def _extract_column_samples(con: duckdb.DuckDBPyConnection, table: str, column: str) -> list[str]:
    q_table = quote_ident(table)
    q_col = quote_ident(column)
    sql = (
        f"SELECT DISTINCT {q_col} FROM "
        f"(SELECT {q_col} FROM {q_table} LIMIT {SAMPLE_SCAN_LIMIT}) "
        f"WHERE {q_col} IS NOT NULL LIMIT {SAMPLE_VALUES_PER_COL}"
    )
    rows = con.execute(sql).fetchall()
    return [_truncate_sample(r[0]) for r in rows if r[0] is not None and str(r[0]).strip() != ""]


def _is_text_type(col_type: str) -> bool:
    upper = (col_type or "").upper()
    return any(tok in upper for tok in ("CHAR", "TEXT", "STRING", "VARCHAR"))


def _is_key_compatible_type(col_type: str) -> str | None:
    upper = (col_type or "").upper()
    if any(tok in upper for tok in ("INT", "BIGINT", "SMALLINT", "TINYINT", "HUGEINT")):
        return "int"
    if any(tok in upper for tok in ("CHAR", "TEXT", "STRING", "VARCHAR")):
        return "str"
    return None


def _extract_categorical_values(
    con: duckdb.DuckDBPyConnection,
    table: str,
    column: str,
    col_type: str,
) -> list[str]:
    if not _is_text_type(col_type):
        return []
    q_table = quote_ident(table)
    q_col = quote_ident(column)
    sql = (
        f"SELECT DISTINCT TRIM(CAST({q_col} AS VARCHAR)) AS val "
        f"FROM {q_table} "
        f"WHERE {q_col} IS NOT NULL "
        f"AND LENGTH(TRIM(CAST({q_col} AS VARCHAR))) > 0 "
        f"AND LENGTH(TRIM(CAST({q_col} AS VARCHAR))) < {MAX_CATEGORICAL_STR_LEN} "
        f"LIMIT {MAX_CATEGORICAL_CARDINALITY + 1}"
    )
    rows = con.execute(sql).fetchall()
    if len(rows) < MIN_CATEGORICAL_CARDINALITY or len(rows) > MAX_CATEGORICAL_CARDINALITY:
        return []

    values: list[str] = []
    for row in rows:
        val = (row[0] or "").strip()
        if not val or len(val) >= MAX_CATEGORICAL_STR_LEN:
            continue
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?)?", val):
            continue
        values.append(val)
    return values if len(values) >= MIN_CATEGORICAL_CARDINALITY else []


def _extract_explicit_fks(
    db_path: Path,
    con: duckdb.DuckDBPyConnection,
    table_names: list[str],
    table_pks: dict[str, list[str]],
) -> dict[str, list[dict[str, str]]]:
    explicit: dict[str, list[dict[str, str]]] = {t: [] for t in table_names}
    table_set = set(table_names)

    if db_path.suffix.lower() != ".duckdb":
        sq = _open_sqlite_ro(db_path)
        try:
            for table in table_names:
                q_table = quote_ident(table)
                for fk in sq.execute(f"PRAGMA foreign_key_list({q_table})").fetchall():
                    to_table = fk["table"]
                    if to_table not in table_set:
                        continue
                    to_col = fk["to"] or (table_pks.get(to_table) or [""])[0]
                    if to_col:
                        explicit[table].append(
                            {
                                "from_col": fk["from"],
                                "to_table": to_table,
                                "to_col": to_col,
                                "kind": "explicit",
                            }
                        )
        finally:
            sq.close()
        return explicit

    # DuckDB native constraints
    try:
        rows = con.execute(
            "SELECT table_name, constraint_column_names, referenced_table, referenced_column_names "
            "FROM duckdb_constraints() WHERE constraint_type = 'FOREIGN KEY'"
        ).fetchall()
        for tbl, cols, ref_tbl, ref_cols in rows:
            if tbl in table_set and ref_tbl in table_set and cols and ref_cols:
                for fc, tc in zip(cols, ref_cols):
                    explicit[tbl].append(
                        {"from_col": fc, "to_table": ref_tbl, "to_col": tc, "kind": "explicit"}
                    )
    except duckdb.Error:
        pass
    return explicit


def _singularize(name: str) -> str:
    low = name.lower()
    if low.endswith("ies") and len(low) > 3:
        return low[:-3] + "y"
    if low.endswith("s") and len(low) > 2 and not low.endswith("ss"):
        return low[:-1]
    return low


def _is_candidate_join_pair(t1: str, c1: str, t2: str, c2: str) -> bool:
    n1 = to_snake_case(c1)
    n2 = to_snake_case(c2)
    s1 = _singularize(to_snake_case(t1))
    s2 = _singularize(to_snake_case(t2))

    if n1 == n2:
        if n1 in _GENERIC_COL_NAMES:
            return False
        if n1.endswith(("_id", "_code", "_key", "_no", "_num")):
            return True
        return len(n1) >= 3

    if n1 == "id" and n2 in (f"{s1}_id", f"{to_snake_case(t1)}_id"):
        return True
    if n2 == "id" and n1 in (f"{s2}_id", f"{to_snake_case(t2)}_id"):
        return True
    return False


def _infer_implicit_fks(
    con: duckdb.DuckDBPyConnection,
    table_names: list[str],
    columns_by_table: dict[str, list[dict[str, Any]]],
    explicit_pairs: set[tuple[str, str]],
) -> list[dict[str, Any]]:
    inferred: list[dict[str, Any]] = []
    value_cache: dict[tuple[str, str], set[str]] = {}

    def _get_distinct_set(tbl: str, col: str) -> set[str]:
        key = (tbl, col)
        if key not in value_cache:
            q_tbl = quote_ident(tbl)
            q_col = quote_ident(col)
            sql = (
                f"SELECT DISTINCT TRIM(CAST({q_col} AS VARCHAR)) FROM "
                f"(SELECT {q_col} FROM {q_tbl} WHERE {q_col} IS NOT NULL LIMIT {FK_OVERLAP_SCAN_LIMIT}) "
                f"LIMIT 5000"
            )
            rows = con.execute(sql).fetchall()
            value_cache[key] = {str(r[0]).strip() for r in rows if r[0] is not None and str(r[0]).strip() != ""}
        return value_cache[key]

    for i in range(len(table_names)):
        t1 = table_names[i]
        for j in range(i + 1, len(table_names)):
            t2 = table_names[j]
            if (t1, t2) in explicit_pairs or (t2, t1) in explicit_pairs:
                continue
            for c1 in columns_by_table[t1]:
                k1 = _is_key_compatible_type(c1["type"])
                if not k1:
                    continue
                for c2 in columns_by_table[t2]:
                    k2 = _is_key_compatible_type(c2["type"])
                    if k1 != k2:
                        continue
                    if not _is_candidate_join_pair(t1, c1["name"], t2, c2["name"]):
                        continue

                    s1 = _get_distinct_set(t1, c1["name"])
                    s2 = _get_distinct_set(t2, c2["name"])
                    if len(s1) < 2 or len(s2) < 2:
                        continue

                    overlap = len(s1 & s2) / min(len(s1), len(s2))
                    if overlap > FK_OVERLAP_THRESHOLD:
                        # Orient edge child -> parent (parent has >= unique keys or column named id)
                        if to_snake_case(c2["name"]) == "id" or (
                            to_snake_case(c1["name"]) != "id" and len(s2) >= len(s1)
                        ):
                            from_t, from_c, to_t, to_c = t1, c1["name"], t2, c2["name"]
                        else:
                            from_t, from_c, to_t, to_c = t2, c2["name"], t1, c1["name"]

                        inferred.append(
                            {
                                "from_table": from_t,
                                "from_col": from_c,
                                "to_table": to_t,
                                "to_col": to_c,
                                "kind": "inferred",
                                "overlap_pct": round(overlap * 100.0, 1),
                            }
                        )
    return inferred


def _enrich_schema_with_llm(
    db_id: str,
    table_summaries_input: dict[str, list[dict[str, Any]]],
    fk_relations: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    client = get_openai_client()
    compact_tables = {
        tbl: [
            {
                "name": col["name"],
                "type": col["type"],
                "existing_desc": col.get("description", ""),
                "samples": col.get("sample_values", [])[:3],
            }
            for col in cols
        ]
        for tbl, cols in table_summaries_input.items()
    }
    prompt = (
        f"Database: {db_id}\n"
        "Analyze the database tables, columns, sample values, and join edges below, and return ONE JSON object with:\n"
        "1. \"tables\": mapping each table name to {\"table_summary\": \"<1 concise sentence>\", "
        "\"columns\": {\"<col_name>\": \"<concise semantic description>\"}}\n"
        "2. \"suggested_questions\": an array of exactly 5 realistic, specific natural-language analytical questions "
        "grounded strictly in these tables, columns, joins, and sample values (prefer aggregations, filters, or multi-table joins). "
        "Each item must be {\"question\": \"...\", \"evidence\": \"<optional metric rule or empty string>\", \"difficulty\": \"simple|moderate|challenging\"}.\n"
        "Return ONLY valid JSON.\n\n"
        f"Tables:\n{json.dumps(compact_tables, ensure_ascii=False)}\n\n"
        f"Join Edges:\n{json.dumps(fk_relations or [], ensure_ascii=False)}"
    )
    resp = chat_completion(
        client,
        log_context={
            "stage": "indexer_schema_enrichment",
            "db_id": db_id,
            "tables": list(table_summaries_input.keys()),
            "fk_edges_count": len(fk_relations or []),
        },
        model=settings.llm_model,
        temperature=0.0,
        messages=[
            {
                "role": "system",
                "content": "You are a data catalog engineer. Output strictly valid JSON with table/column descriptions and grounded natural-language questions.",
            },
            {"role": "user", "content": prompt},
        ],
    )
    raw = (resp.choices[0].message.content or "").strip()
    match = re.search(r"\{[\s\S]*\}", raw)
    if not match:
        return {}
    try:
        parsed = json.loads(match.group(0))
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


def format_table_ddl(table_name: str, node_attrs: dict[str, Any]) -> str:
    table_summary = node_attrs.get("table_summary", "")
    header = f"-- Table {table_name}: {table_summary}\n" if table_summary else ""
    lines = [f"{header}CREATE TABLE {quote_ident(table_name)} ("]
    cols = node_attrs.get("columns", [])
    pks = set(node_attrs.get("primary_keys", []))
    fks = node_attrs.get("foreign_keys", [])

    col_lines: list[str] = []
    for col in cols:
        col_type = col.get("type") or "VARCHAR"
        pk_tag = " PRIMARY KEY" if len(pks) == 1 and col["name"] in pks else ""
        nn_tag = " NOT NULL" if col.get("notnull") and not pk_tag else ""
        comment_parts: list[str] = []
        if col.get("description"):
            comment_parts.append(col["description"])
        if col.get("value_description"):
            comment_parts.append(f"values: {col['value_description']}")
        if col.get("sample_values"):
            samples_str = ", ".join(repr(s) for s in col["sample_values"][:SAMPLE_VALUES_PER_COL])
            comment_parts.append(f"samples: [{samples_str}]")
        comment = f" -- {'; '.join(comment_parts)}" if comment_parts else ""
        col_lines.append(f"  {quote_ident(col['name'])} {col_type}{pk_tag}{nn_tag}{comment}")

    if len(pks) > 1:
        pk_cols = ", ".join(quote_ident(pk) for pk in node_attrs.get("primary_keys", []))
        col_lines.append(f"  PRIMARY KEY ({pk_cols})")

    for fk in fks:
        inferred_tag = " -- inferred FK" if fk.get("kind") == "inferred" else ""
        col_lines.append(
            f"  FOREIGN KEY ({quote_ident(fk['from_col'])}) "
            f"REFERENCES {quote_ident(fk['to_table'])}({quote_ident(fk['to_col'])}){inferred_tag}"
        )

    for idx, line in enumerate(col_lines):
        if idx < len(col_lines) - 1:
            if " -- " in line:
                defn, cmt = line.split(" -- ", 1)
                lines.append(f"{defn}, -- {cmt}")
            else:
                lines.append(f"{line},")
        else:
            lines.append(line)

    lines.append(");")
    return "\n".join(lines)


def format_schema_ddl(graph: nx.Graph, tables: list[str] | None = None) -> str:
    target_tables = tables if tables is not None else sorted(graph.nodes())
    blocks = [format_table_ddl(tbl, graph.nodes[tbl]) for tbl in target_tables if tbl in graph.nodes]
    return "\n\n".join(blocks)


def introspect_database(
    db_id: str,
    db_path: Path,
    enrich_with_llm: bool = True,
) -> tuple[nx.Graph, list[dict[str, Any]], list[dict[str, Any]]]:
    con = open_duckdb_readonly(db_path)
    try:
        bird_desc = _load_bird_descriptions(db_path)
        table_names = sorted(r[0] for r in con.execute("SHOW TABLES").fetchall())

        graph = nx.Graph(db_id=db_id)
        table_pks: dict[str, list[str]] = {}
        row_counts: dict[str, int] = {}
        columns_by_table: dict[str, list[dict[str, Any]]] = {}
        value_docs: list[dict[str, Any]] = []

        for table in table_names:
            q_table = quote_ident(table)
            row_counts[table] = int(con.execute(f"SELECT COUNT(*) FROM {q_table}").fetchone()[0])
            desc_rows = con.execute(f"DESCRIBE {q_table}").fetchall()

            table_desc_map = bird_desc.get(table.lower(), {})
            pk_cols: list[str] = []
            columns_meta: list[dict[str, Any]] = []

            for col_name, col_type, null_flag, key_flag, _dflt, _extra in desc_rows:
                is_pk = str(key_flag or "").upper() == "PRI"
                if is_pk:
                    pk_cols.append(col_name)
                samples = _extract_column_samples(con, table, col_name)
                desc_entry = table_desc_map.get(col_name.lower(), {})
                columns_meta.append(
                    {
                        "name": col_name,
                        "type": col_type or "VARCHAR",
                        "pk": 1 if is_pk else 0,
                        "notnull": str(null_flag or "").upper() == "NO",
                        "description": desc_entry.get("description", ""),
                        "value_description": desc_entry.get("value_description", ""),
                        "sample_values": samples,
                    }
                )

                cat_vals = _extract_categorical_values(con, table, col_name, col_type or "VARCHAR")
                for val in cat_vals:
                    value_docs.append(
                        {
                            "id": str(
                                uuid.uuid5(uuid.NAMESPACE_DNS, f"{db_id}:val:{table}:{col_name}:{val}")
                            ),
                            "text": val,
                            "payload": {
                                "db_id": db_id,
                                "table_name": table,
                                "column_name": col_name,
                                "value": val,
                            },
                        }
                    )

            table_pks[table] = pk_cols
            columns_by_table[table] = columns_meta

        # Explicit FKs + implicit FK inference (>75% overlap + name match)
        explicit_fks = _extract_explicit_fks(db_path, con, table_names, table_pks)
        explicit_pairs: set[tuple[str, str]] = set()
        all_fk_relations: list[dict[str, Any]] = []
        fks_by_table: dict[str, list[dict[str, Any]]] = {t: [] for t in table_names}

        for table, fks in explicit_fks.items():
            for fk in fks:
                to_table = fk["to_table"]
                fks_by_table[table].append(fk)
                if table != to_table:
                    explicit_pairs.add((table, to_table))
                    all_fk_relations.append(
                        {
                            "from_table": table,
                            "from_col": fk["from_col"],
                            "to_table": to_table,
                            "to_col": fk["to_col"],
                            "kind": "explicit",
                        }
                    )

        inferred_fks = _infer_implicit_fks(con, table_names, columns_by_table, explicit_pairs)
        for rel in inferred_fks:
            from_t = rel["from_table"]
            fks_by_table[from_t].append(
                {
                    "from_col": rel["from_col"],
                    "to_table": rel["to_table"],
                    "to_col": rel["to_col"],
                    "kind": "inferred",
                    "overlap_pct": rel["overlap_pct"],
                }
            )
            all_fk_relations.append(rel)

        # Enrich table/column descriptions & generate 5 likely natural-language questions
        raw_enrich = (
            _enrich_schema_with_llm(db_id, columns_by_table, all_fk_relations)
            if enrich_with_llm and table_names
            else {}
        )
        tables_enrich = (
            raw_enrich.get("tables")
            if isinstance(raw_enrich.get("tables"), dict)
            else raw_enrich
        )
        raw_suggestions = raw_enrich.get("suggested_questions")
        suggested_questions: list[dict[str, str]] = []
        if isinstance(raw_suggestions, list):
            for item in raw_suggestions[:5]:
                if isinstance(item, dict) and str(item.get("question", "")).strip():
                    suggested_questions.append(
                        {
                            "question": str(item["question"]).strip(),
                            "evidence": str(item.get("evidence", "")).strip(),
                            "difficulty": str(item.get("difficulty", "moderate")).strip(),
                        }
                    )
        graph.graph["suggested_questions"] = suggested_questions

        schema_docs: list[dict[str, Any]] = []
        for table in table_names:
            tbl_enrich = tables_enrich.get(table) if isinstance(tables_enrich, dict) else {}
            if not isinstance(tbl_enrich, dict):
                tbl_enrich = {}
            table_summary = str(tbl_enrich.get("table_summary", "")).strip()
            col_enrich_map = tbl_enrich.get("columns") if isinstance(tbl_enrich.get("columns"), dict) else {}

            col_summaries: list[str] = []
            for col in columns_by_table[table]:
                llm_col_desc = str(col_enrich_map.get(col["name"], "")).strip()
                if llm_col_desc and not col["description"]:
                    col["description"] = llm_col_desc
                elif llm_col_desc and llm_col_desc.lower() not in col["description"].lower():
                    col["description"] = f"{col['description']}; {llm_col_desc}"

                col_text_parts = [f"Table {table}", f"Column {col['name']} ({col['type']})"]
                if col["description"]:
                    col_text_parts.append(col["description"])
                if col["value_description"]:
                    col_text_parts.append(f"Values: {col['value_description']}")
                if col["sample_values"]:
                    col_text_parts.append(f"Samples: {', '.join(col['sample_values'])}")
                col_doc_text = ". ".join(col_text_parts)

                schema_docs.append(
                    {
                        "id": str(uuid.uuid5(uuid.NAMESPACE_DNS, f"{db_id}:col:{table}:{col['name']}")),
                        "text": col_doc_text,
                        "payload": {
                            "db_id": db_id,
                            "doc_type": "column",
                            "table_name": table,
                            "column_name": col["name"],
                            "col_type": col["type"],
                            "description": col["description"],
                            "text": col_doc_text,
                        },
                    }
                )
                col_summaries.append(f"{col['name']} ({col['description'] or col['type']})")

            table_doc_text = (
                f"Table {table} ({row_counts[table]} rows). "
                f"{table_summary + ' ' if table_summary else ''}"
                f"Columns: {'; '.join(col_summaries)}"
            )
            schema_docs.append(
                {
                    "id": str(uuid.uuid5(uuid.NAMESPACE_DNS, f"{db_id}:table:{table}")),
                    "text": table_doc_text,
                    "payload": {
                        "db_id": db_id,
                        "doc_type": "table",
                        "table_name": table,
                        "column_name": None,
                        "row_count": row_counts[table],
                        "text": table_doc_text,
                    },
                }
            )

            graph.add_node(
                table,
                row_count=row_counts[table],
                primary_keys=table_pks[table],
                table_summary=table_summary,
                columns=columns_by_table[table],
                foreign_keys=fks_by_table[table],
            )

        for rel in all_fk_relations:
            from_t = rel["from_table"]
            to_t = rel["to_table"]
            is_inferred = rel.get("kind") == "inferred"
            if graph.has_edge(from_t, to_t):
                existing = graph[from_t][to_t]["relations"]
                if rel not in existing:
                    existing.append(rel)
                if not is_inferred:
                    graph[from_t][to_t]["inferred"] = False
            else:
                graph.add_edge(from_t, to_t, weight=1.0, inferred=is_inferred, relations=[rel])

        return graph, schema_docs, value_docs
    finally:
        con.close()


def _ensure_collection(client: QdrantClient, name: str, vector_size: int, recreate: bool) -> None:
    exists = client.collection_exists(name)
    if exists and recreate:
        client.delete_collection(name)
        exists = False
    if not exists:
        client.create_collection(
            collection_name=name,
            vectors_config=models.VectorParams(size=vector_size, distance=models.Distance.COSINE),
        )
    if settings.qdrant_url:
        try:
            client.create_payload_index(
                collection_name=name,
                field_name="db_id",
                field_schema=models.PayloadSchemaType.KEYWORD,
            )
        except Exception:
            pass


def _upsert_documents(
    client: QdrantClient,
    collection_name: str,
    db_id: str,
    docs: list[dict[str, Any]],
    embedder: SentenceTransformer,
) -> int:
    client.delete(
        collection_name=collection_name,
        points_selector=models.FilterSelector(
            filter=models.Filter(
                must=[models.FieldCondition(key="db_id", match=models.MatchValue(value=db_id))]
            )
        ),
    )
    if not docs:
        return 0

    texts = [d["text"] for d in docs]
    vectors = embedder.encode(
        texts,
        batch_size=EMBED_BATCH_SIZE,
        normalize_embeddings=True,
        show_progress_bar=False,
    )

    for start in range(0, len(docs), EMBED_BATCH_SIZE):
        batch_docs = docs[start : start + EMBED_BATCH_SIZE]
        batch_vecs = vectors[start : start + EMBED_BATCH_SIZE]
        points = [
            models.PointStruct(
                id=doc["id"],
                vector=vec.tolist(),
                payload=doc["payload"],
            )
            for doc, vec in zip(batch_docs, batch_vecs)
        ]
        client.upsert(collection_name=collection_name, points=points)
    return len(docs)


def load_fk_graphs(path: Path | None = None) -> dict[str, nx.Graph]:
    target = path or settings.fk_graph_path
    if not target.exists():
        return {}
    raw = json.loads(target.read_text(encoding="utf-8"))
    return {db_id: nx.node_link_graph(graph_data, edges="edges") for db_id, graph_data in raw.items()}


def save_fk_graphs(graphs: dict[str, nx.Graph], path: Path | None = None) -> None:
    target = path or settings.fk_graph_path
    target.parent.mkdir(parents=True, exist_ok=True)
    serialized = {
        db_id: nx.node_link_data(graph, edges="edges") for db_id, graph in sorted(graphs.items())
    }
    target.write_text(json.dumps(serialized, indent=2), encoding="utf-8")


def ingest_uploaded_files(db_id: str, files: list[tuple[str, bytes]]) -> Path:
    if not files:
        raise ValueError("At least one file must be uploaded.")

    clean_db_id = to_snake_case(db_id, fallback="uploaded_db")
    bird_dbs = _scan_db_root(settings.bird_dataset_path, ("*.sqlite", "*.sqlite3", "*.db"))
    if clean_db_id in bird_dbs:
        raise ValueError(
            f"Database ID '{clean_db_id}' collides with a BIRD-SQL database. Choose a different name."
        )

    settings.uploads_dir.mkdir(parents=True, exist_ok=True)
    exts = {Path(name).suffix.lower() for name, _ in files}
    sqlite_exts = {".sqlite", ".sqlite3", ".db"}
    tabular_exts = {".csv", ".xlsx"}

    if exts & sqlite_exts:
        if len(files) != 1 or not exts.issubset(sqlite_exts):
            raise ValueError("Upload a single .sqlite / .db file when importing a SQLite database.")
        filename, raw = files[0]
        if len(raw) < 16 or raw[:16] != b"SQLite format 3\x00":
            raise ValueError("Invalid SQLite file (missing 'SQLite format 3' header).")
        ext = Path(filename).suffix.lower()
        target_path = settings.uploads_dir / f"{clean_db_id}{ext}"
        tmp_path = settings.uploads_dir / f".tmp_{clean_db_id}{ext}"
        tmp_path.write_bytes(raw)
        try:
            con = open_duckdb_readonly(tmp_path)
            try:
                tables = con.execute("SHOW TABLES").fetchall()
            finally:
                con.close()
            if not tables:
                raise ValueError("Uploaded SQLite database contains no user tables.")
            shutil.move(str(tmp_path), str(target_path))
        except Exception:
            tmp_path.unlink(missing_ok=True)
            raise
        return target_path

    if not exts.issubset(tabular_exts):
        raise ValueError(
            f"Unsupported file type(s): {sorted(exts)}. "
            "Supported formats: .sqlite, .db, .xlsx, .csv."
        )

    target_duckdb = settings.uploads_dir / f"{clean_db_id}.duckdb"
    tmp_duckdb = settings.uploads_dir / f".tmp_{clean_db_id}.duckdb"
    tmp_duckdb.unlink(missing_ok=True)
    con = duckdb.connect(str(tmp_duckdb))
    used_tables: set[str] = set()

    def _unique_table(raw_name: str) -> str:
        base = to_snake_case(raw_name, fallback="sheet")
        cand = base
        suffix = 2
        while cand in used_tables:
            cand = f"{base}_{suffix}"
            suffix += 1
        used_tables.add(cand)
        return cand

    def _write_df(table_name: str, df: pd.DataFrame) -> None:
        if df.empty and len(df.columns) == 0:
            raise ValueError(f"Table '{table_name}' has no columns.")
        df = df.copy()
        df.columns = [str(c).strip() or f"col_{i}" for i, c in enumerate(df.columns)]
        con.register("_upload_df", df)
        con.execute(f"CREATE OR REPLACE TABLE {quote_ident(table_name)} AS SELECT * FROM _upload_df")
        con.unregister("_upload_df")

    try:
        for filename, raw in files:
            ext = Path(filename).suffix.lower()
            if ext == ".csv":
                df = pd.read_csv(io.BytesIO(raw))
                _write_df(_unique_table(Path(filename).stem), df)
            elif ext == ".xlsx":
                excel = pd.ExcelFile(io.BytesIO(raw), engine="openpyxl")
                if not excel.sheet_names:
                    raise ValueError(f"Workbook '{filename}' contains no sheets.")
                for sheet in excel.sheet_names:
                    df = pd.read_excel(excel, sheet_name=sheet)
                    if df.dropna(how="all").empty and len(df.columns) == 0:
                        continue
                    _write_df(_unique_table(sheet), df)

        if not used_tables:
            raise ValueError("No tables could be created from the uploaded file(s).")
        con.close()
        shutil.move(str(tmp_duckdb), str(target_duckdb))
        return target_duckdb
    except Exception:
        con.close()
        tmp_duckdb.unlink(missing_ok=True)
        raise


def create_qdrant_client() -> QdrantClient:
    """Create a QdrantClient for Qdrant Cloud (if QDRANT_URL set) or local disk storage."""
    if settings.qdrant_url:
        return QdrantClient(
            url=settings.qdrant_url,
            api_key=settings.qdrant_api_key or None,
        )
    settings.qdrant_path.mkdir(parents=True, exist_ok=True)
    return QdrantClient(path=str(settings.qdrant_path))


def index_single_database(
    db_id: str,
    db_path: Path,
    client: QdrantClient | None = None,
    enrich_with_llm: bool = True,
) -> dict[str, Any]:
    embedder = get_embedder()
    vector_size = embedder.get_embedding_dimension()
    owns_client = client is None
    if owns_client:
        client = create_qdrant_client()

    try:
        _ensure_collection(client, settings.schema_collection, vector_size, recreate=False)
        _ensure_collection(client, settings.value_collection, vector_size, recreate=False)

        graph, schema_docs, value_docs = introspect_database(
            db_id, db_path, enrich_with_llm=enrich_with_llm
        )
        n_schema = _upsert_documents(client, settings.schema_collection, db_id, schema_docs, embedder)
        n_values = _upsert_documents(client, settings.value_collection, db_id, value_docs, embedder)
    finally:
        if owns_client:
            client.close()

    graphs = load_fk_graphs()
    graphs[db_id] = graph
    save_fk_graphs(graphs)

    fk_edges = [
        {"from_table": u, "to_table": v, "inferred": bool(data.get("inferred")), "relations": data.get("relations", [])}
        for u, v, data in sorted(graph.edges(data=True))
    ]
    tables_schema = [
        {
            "table_name": tbl,
            "row_count": graph.nodes[tbl].get("row_count", 0),
            "table_summary": graph.nodes[tbl].get("table_summary", ""),
            "columns": [
                {
                    "name": c["name"],
                    "type": c["type"],
                    "pk": bool(c.get("pk")),
                    "description": c.get("description", ""),
                    "sample_values": c.get("sample_values", []),
                }
                for c in graph.nodes[tbl].get("columns", [])
            ],
        }
        for tbl in sorted(graph.nodes())
    ]

    return {
        "tables": graph.number_of_nodes(),
        "fk_edges": graph.number_of_edges(),
        "explicit_fk_edges": sum(1 for e in fk_edges if not e["inferred"]),
        "inferred_fk_edges": sum(1 for e in fk_edges if e["inferred"]),
        "schema_points": n_schema,
        "value_points": n_values,
        "schema_preview": tables_schema,
        "fk_edge_list": fk_edges,
        "suggested_questions": graph.graph.get("suggested_questions", []),
    }


def delete_uploaded_database(db_id: str, client: QdrantClient | None = None) -> None:
    uploads_root = settings.uploads_dir.resolve()
    candidates = [
        uploads_root / f"{db_id}{ext}"
        for ext in (".duckdb", ".sqlite", ".sqlite3", ".db")
        if (uploads_root / f"{db_id}{ext}").is_file()
    ]
    if not candidates:
        raise FileNotFoundError(f"Uploaded database '{db_id}' not found.")

    owns_client = client is None
    if owns_client:
        client = create_qdrant_client()

    try:
        db_filter = models.FilterSelector(
            filter=models.Filter(
                must=[models.FieldCondition(key="db_id", match=models.MatchValue(value=db_id))]
            )
        )
        for col_name in (settings.schema_collection, settings.value_collection):
            if client.collection_exists(col_name):
                client.delete(collection_name=col_name, points_selector=db_filter)
    finally:
        if owns_client:
            client.close()

    graphs = load_fk_graphs()
    if db_id in graphs:
        graphs.pop(db_id)
        save_fk_graphs(graphs)

    for p in candidates:
        p.unlink(missing_ok=True)


def index_databases(
    db_filter: list[str] | None = None,
    recreate: bool = False,
    enrich_with_llm: bool = True,
) -> dict[str, dict[str, int]]:
    databases = discover_databases()
    if not databases:
        raise FileNotFoundError(
            f"No databases found under {settings.bird_dataset_path} or {settings.uploads_dir}."
        )

    if db_filter:
        missing = [d for d in db_filter if d not in databases]
        if missing:
            raise ValueError(f"Requested database(s) not found: {missing}")
        selected = {d: databases[d] for d in db_filter}
    else:
        selected = databases

    embedder = get_embedder()
    vector_size = embedder.get_embedding_dimension()

    client = create_qdrant_client()
    graphs = {} if recreate else load_fk_graphs()
    stats: dict[str, dict[str, int]] = {}

    try:
        _ensure_collection(client, settings.schema_collection, vector_size, recreate)
        _ensure_collection(client, settings.value_collection, vector_size, recreate)

        for db_id, db_path in selected.items():
            graph, schema_docs, value_docs = introspect_database(
                db_id, db_path, enrich_with_llm=enrich_with_llm
            )
            graphs[db_id] = graph
            n_schema = _upsert_documents(client, settings.schema_collection, db_id, schema_docs, embedder)
            n_values = _upsert_documents(client, settings.value_collection, db_id, value_docs, embedder)
            stats[db_id] = {
                "tables": graph.number_of_nodes(),
                "fk_edges": graph.number_of_edges(),
                "schema_points": n_schema,
                "value_points": n_values,
            }
            print(
                f"[indexed] {db_id}: {graph.number_of_nodes()} tables, "
                f"{graph.number_of_edges()} FK edges, {n_schema} schema vectors, {n_values} value vectors",
                flush=True,
            )
    finally:
        client.close()

    save_fk_graphs(graphs)
    print(f"Saved NetworkX FK graphs to {settings.fk_graph_path}", flush=True)
    return stats


def main() -> None:
    parser = argparse.ArgumentParser(description="Unified DuckDB/SQLite indexer into NetworkX + Qdrant.")
    parser.add_argument("--db", nargs="*", help="Optional specific db_id(s) to index")
    parser.add_argument("--recreate", action="store_true", help="Recreate Qdrant collections and FK graph JSON")
    parser.add_argument("--no-llm-enrich", action="store_true", help="Skip LLM table/column enrichment")
    args = parser.parse_args()
    index_databases(
        db_filter=args.db,
        recreate=args.recreate,
        enrich_with_llm=not args.no_llm_enrich,
    )


if __name__ == "__main__":
    main()
