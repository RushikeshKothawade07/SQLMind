from __future__ import annotations

import json
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from backend.activity_store import fetch_recent_activity, init_activity_store, record_activity
from backend.config import BASE_DIR, log_user_context, record_query_metrics_log, settings
from backend.indexer import (
    delete_uploaded_database,
    discover_databases,
    discover_databases_with_source,
    index_single_database,
    ingest_uploaded_files,
    quote_ident,
    to_snake_case,
)
from backend.pipeline import (
    close_qdrant_client,
    execute_readonly_duckdb,
    get_fk_graphs,
    qdrant_session,
    run_text2sql_pipeline,
)


class SessionVisitorRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    email: str = Field(..., min_length=3, max_length=200)


class QueryRequest(BaseModel):
    db_id: str = Field(..., min_length=1)
    question: str = Field(..., min_length=1)
    evidence: str = Field(default="")
    user_name: str = Field(default="")
    user_email: str = Field(default="")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    try:
        init_activity_store()
    except Exception as exc:
        print(f"[activity_store] startup init warning: {exc}")
    yield
    close_qdrant_client()


app = FastAPI(
    title="BIRD-SQL Text-to-SQL Observability Engine",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _load_sample_questions_by_db() -> dict[str, list[dict[str, Any]]]:
    dev_path = settings.bird_dev_json
    if not dev_path.exists():
        return {}
    try:
        items = json.loads(dev_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}

    grouped: dict[str, list[dict[str, Any]]] = {}
    for item in items:
        db_id = item.get("db_id")
        if not db_id:
            continue
        bucket = grouped.setdefault(db_id, [])
        if len(bucket) < 5:
            bucket.append(
                {
                    "question_id": item.get("question_id"),
                    "question": item.get("question", ""),
                    "evidence": item.get("evidence", ""),
                    "difficulty": item.get("difficulty", ""),
                }
            )
    return grouped


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "model": settings.llm_model}


@app.post("/api/session")
async def register_visitor_session(req: SessionVisitorRequest) -> dict[str, Any]:
    name = req.name.strip()
    email = req.email.strip().lower()
    if "@" not in email or "." not in email.split("@")[-1]:
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    await run_in_threadpool(
        record_activity,
        user_name=name,
        user_email=email,
        event_type="session",
        status="success",
        details={"action": "welcome_entered"},
    )
    return {"status": "ok", "name": name, "email": email}


@app.get("/api/activity")
async def list_activity(limit: int = 50) -> dict[str, Any]:
    try:
        return await run_in_threadpool(fetch_recent_activity, limit)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Could not read activity log: {exc}") from exc


@app.get("/api/databases")
async def list_databases() -> dict[str, Any]:
    discovered = discover_databases_with_source()
    fk_graphs = get_fk_graphs()
    samples_by_db = _load_sample_questions_by_db()

    all_ids = sorted(set(discovered.keys()) | set(fk_graphs.keys()))
    databases: list[dict[str, Any]] = []
    for db_id in all_ids:
        graph = fk_graphs.get(db_id)
        tables = sorted(graph.nodes()) if graph is not None else []
        meta = discovered.get(db_id)
        fk_edge_list = (
            [
                {
                    "from_table": u,
                    "to_table": v,
                    "inferred": bool(d.get("inferred")),
                    "relations": d.get("relations", []),
                }
                for u, v, d in sorted(graph.edges(data=True))
            ]
            if graph is not None
            else []
        )
        sample_questions = samples_by_db.get(db_id) or (
            graph.graph.get("suggested_questions", []) if graph is not None else []
        )
        schema_preview = (
            [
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
                            "sample_values": (c.get("sample_values") or [])[:3],
                        }
                        for c in graph.nodes[tbl].get("columns", [])
                    ],
                }
                for tbl in tables
            ]
            if graph is not None
            else []
        )
        databases.append(
            {
                "db_id": db_id,
                "source": meta["source"] if meta else "bird",
                "engine": meta["engine"] if meta else "sqlite_via_duckdb",
                "indexed": graph is not None,
                "has_db_file": meta is not None,
                "table_count": len(tables),
                "fk_edge_count": len(fk_edge_list),
                "explicit_fk_edges": sum(1 for e in fk_edge_list if not e["inferred"]),
                "inferred_fk_edges": sum(1 for e in fk_edge_list if e["inferred"]),
                "fk_edges": fk_edge_list,
                "tables": tables,
                "schema_preview": schema_preview,
                "sample_questions": sample_questions,
            }
        )
    return {
        "model": settings.llm_model,
        "databases": databases,
    }


@app.get("/api/databases/{db_id}/preview")
async def preview_table_head(db_id: str, table: str = "", limit: int = 5) -> dict[str, Any]:
    """Return column names and the first N rows of a database table for quick schema preview."""
    discovered = discover_databases()
    if db_id not in discovered:
        raise HTTPException(status_code=404, detail=f"Database '{db_id}' not found.")

    fk_graphs = get_fk_graphs()
    graph = fk_graphs.get(db_id)
    if graph is None or not graph.nodes():
        raise HTTPException(status_code=400, detail=f"Database '{db_id}' has no indexed tables.")

    valid_tables = sorted(graph.nodes())
    target_table = table.strip() or valid_tables[0]
    if target_table not in graph.nodes():
        raise HTTPException(status_code=404, detail=f"Table '{target_table}' not found in '{db_id}'.")

    safe_limit = max(1, min(int(limit), 20))
    db_path = discovered[db_id]
    sql = f"SELECT * FROM {quote_ident(target_table)} LIMIT {safe_limit}"
    exec_res = await run_in_threadpool(execute_readonly_duckdb, db_path, sql)
    if not exec_res["ok"]:
        raise HTTPException(status_code=500, detail=f"Preview query failed: {exec_res['error']}")

    return {
        "db_id": db_id,
        "table_name": target_table,
        "columns": exec_res["columns"],
        "rows": exec_res["rows"],
        "row_count": exec_res["row_count"],
    }


@app.post("/api/upload")
async def upload_database(
    db_id: str = Form(""),
    user_name: str = Form(""),
    user_email: str = Form(""),
    files: list[UploadFile] = File(...),
) -> dict[str, Any]:
    if not files:
        raise HTTPException(status_code=400, detail="No files uploaded.")

    max_bytes = settings.max_upload_mb * 1024 * 1024
    total_bytes = 0
    file_blobs: list[tuple[str, bytes]] = []
    for f in files:
        content = await f.read()
        total_bytes += len(content)
        if total_bytes > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"Total upload exceeds the {settings.max_upload_mb} MB limit.",
            )
        file_blobs.append((f.filename or "dataset.csv", content))

    raw_db_id = db_id.strip() or Path(file_blobs[0][0]).stem
    clean_db_id = to_snake_case(raw_db_id, fallback="uploaded_db")
    filenames = [name for name, _ in file_blobs]

    t0 = time.perf_counter()

    def _ingest_and_index() -> tuple[Path, dict[str, Any]]:
        with log_user_context(user_name=user_name, user_email=user_email):
            db_path = ingest_uploaded_files(clean_db_id, file_blobs)
            with qdrant_session() as client:
                stats = index_single_database(clean_db_id, db_path, client=client)
            get_fk_graphs(force_reload=True)
            return db_path, stats

    try:
        db_path, stats = await run_in_threadpool(_ingest_and_index)
    except ValueError as exc:
        duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        await run_in_threadpool(
            record_activity,
            user_name=user_name,
            user_email=user_email,
            event_type="upload",
            db_id=clean_db_id,
            status="error",
            error_message=str(exc),
            latency_ms=duration_ms,
            details={"files": filenames},
        )
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        await run_in_threadpool(
            record_activity,
            user_name=user_name,
            user_email=user_email,
            event_type="upload",
            db_id=clean_db_id,
            status="error",
            error_message=str(exc),
            latency_ms=duration_ms,
            details={"files": filenames},
        )
        raise HTTPException(status_code=500, detail=f"Upload & indexing failed: {exc}") from exc

    duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    await run_in_threadpool(
        record_activity,
        user_name=user_name,
        user_email=user_email,
        event_type="upload",
        db_id=clean_db_id,
        status="success",
        latency_ms=duration_ms,
        details={
            "files": filenames,
            "tables": stats.get("tables", []),
            "schema_points": stats.get("schema_points", 0),
            "value_points": stats.get("value_points", 0),
        },
    )
    return {
        "db_id": clean_db_id,
        "source": "upload",
        "engine": "duckdb" if db_path.suffix.lower() == ".duckdb" else "sqlite_via_duckdb",
        "duration_ms": duration_ms,
        "schema_preview": stats.pop("schema_preview", []),
        "fk_edge_list": stats.pop("fk_edge_list", []),
        "suggested_questions": stats.pop("suggested_questions", []),
        "stats": stats,
    }


@app.delete("/api/databases/{db_id}")
async def remove_uploaded_database(
    db_id: str,
    user_name: str = "",
    user_email: str = "",
) -> dict[str, str]:
    def _delete() -> None:
        with qdrant_session() as client:
            delete_uploaded_database(db_id, client=client)
        get_fk_graphs(force_reload=True)

    try:
        await run_in_threadpool(_delete)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    await run_in_threadpool(
        record_activity,
        user_name=user_name,
        user_email=user_email,
        event_type="delete",
        db_id=db_id,
        status="success",
    )
    return {"status": "deleted", "db_id": db_id}


@app.post("/api/query")
async def query_database(req: QueryRequest) -> dict[str, Any]:
    db_id = req.db_id.strip()
    question = req.question.strip()
    evidence = req.evidence.strip()

    if not question:
        raise HTTPException(status_code=400, detail="Question must not be empty.")

    available_dbs = discover_databases()
    if db_id not in available_dbs:
        raise HTTPException(status_code=404, detail=f"Database '{db_id}' not found.")

    fk_graphs = get_fk_graphs()
    if db_id not in fk_graphs:
        raise HTTPException(
            status_code=400,
            detail=f"Database '{db_id}' is not indexed yet. Run: python -m backend.indexer --db {db_id}",
        )

    t0 = time.perf_counter()
    try:
        state = await run_in_threadpool(
            run_text2sql_pipeline,
            db_id,
            question,
            evidence,
            req.user_name,
            req.user_email,
        )
    except ValueError as exc:
        duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        await run_in_threadpool(
            record_activity,
            user_name=req.user_name,
            user_email=req.user_email,
            event_type="query",
            db_id=db_id,
            question=question,
            evidence=evidence,
            status="error",
            error_message=str(exc),
            latency_ms=duration_ms,
        )
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        await run_in_threadpool(
            record_activity,
            user_name=req.user_name,
            user_email=req.user_email,
            event_type="query",
            db_id=db_id,
            question=question,
            evidence=evidence,
            status="error",
            error_message=str(exc),
            latency_ms=duration_ms,
        )
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        await run_in_threadpool(
            record_activity,
            user_name=req.user_name,
            user_email=req.user_email,
            event_type="query",
            db_id=db_id,
            question=question,
            evidence=evidence,
            status="error",
            error_message=str(exc),
            latency_ms=duration_ms,
        )
        raise HTTPException(status_code=502, detail=f"Pipeline execution error: {exc}") from exc

    total_latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    node_telemetry = state.get("node_telemetry") or {}
    ast_results = state.get("ast_results") or []
    exec_results = state.get("execution_results") or []
    candidates = state.get("candidates") or []

    exec_by_id = {r["id"]: r for r in exec_results}
    ast_by_id = {r["id"]: r for r in ast_results}
    merged_candidates = []
    for cand in candidates:
        cid = cand["id"]
        merged_candidates.append(
            {
                **cand,
                "ast": ast_by_id.get(cid, {}),
                "execution": exec_by_id.get(cid, {}),
            }
        )

    ast_passed_count = sum(1 for r in ast_results if r.get("passed"))
    total_llm_in = sum(int(n.get("input_tokens", 0)) for n in node_telemetry.values())
    total_llm_out = sum(int(n.get("output_tokens", 0)) for n in node_telemetry.values())
    all_tables = state.get("all_tables") or []
    pruned_tables = state.get("pruned_tables") or []

    kpis_payload = {
        "total_latency_ms": total_latency_ms,
        "prompt_tokens_saved_pct": state.get("token_reduction_pct", 0.0),
        "full_schema_tokens": state.get("full_schema_tokens", 0),
        "pruned_schema_tokens": state.get("pruned_schema_tokens", 0),
        "tables_kept": len(pruned_tables),
        "tables_total": len(all_tables),
        "ast_candidates_passed": ast_passed_count,
        "ast_candidates_total": len(ast_results),
        "repair_loops_used": state.get("total_repair_loops", 0),
        "total_llm_input_tokens": total_llm_in,
        "total_llm_output_tokens": total_llm_out,
    }
    record_query_metrics_log(
        {
            "user_name": req.user_name,
            "user_email": req.user_email,
            "db_id": db_id,
            "question": question,
            "evidence": evidence,
            "model": settings.llm_model,
            "final_sql": state.get("final_sql", ""),
            "row_count": len(state.get("final_rows") or []),
            "consensus_ratio": state.get("consensus_ratio", "0/0"),
            "kpis": kpis_payload,
            "node_durations_ms": {
                k: v.get("duration_ms", 0.0) for k, v in node_telemetry.items()
            },
        }
    )
    final_sql_text = state.get("final_sql", "")
    final_rows_list = state.get("final_rows") or []
    await run_in_threadpool(
        record_activity,
        user_name=req.user_name,
        user_email=req.user_email,
        event_type="query",
        db_id=db_id,
        question=question,
        evidence=evidence,
        generated_sql=final_sql_text,
        row_count=len(final_rows_list),
        status="success" if final_sql_text else "failed",
        latency_ms=total_latency_ms,
        details={
            "consensus_ratio": state.get("consensus_ratio", "0/0"),
            "kpis": kpis_payload,
        },
    )

    return {
        "db_id": db_id,
        "question": question,
        "evidence": evidence,
        "model": settings.llm_model,
        "final_sql": state.get("final_sql", ""),
        "result": {
            "columns": state.get("final_columns") or [],
            "rows": state.get("final_rows") or [],
            "row_count": len(state.get("final_rows") or []),
            "consensus_ratio": state.get("consensus_ratio", "0/0"),
            "winning_candidate_id": state.get("winning_candidate_id"),
        },
        "kpis": kpis_payload,
        "telemetry": {
            "nodes": node_telemetry,
            "schema_linking": {
                "all_tables": all_tables,
                "seed_tables": state.get("seed_tables") or [],
                "bridging_tables": state.get("bridging_tables") or [],
                "pruned_tables": pruned_tables,
                "dropped_tables": state.get("dropped_tables") or [],
                "matched_values": state.get("matched_values") or [],
                "matched_schema_hits": state.get("matched_schema_hits") or [],
                "fk_paths": state.get("fk_paths") or [],
                "subgraph_edges": (
                    node_telemetry.get("schema_linker", {})
                    .get("artifacts", {})
                    .get("subgraph_edges", [])
                ),
                "full_schema_tokens": state.get("full_schema_tokens", 0),
                "pruned_schema_tokens": state.get("pruned_schema_tokens", 0),
                "token_reduction_pct": state.get("token_reduction_pct", 0.0),
                "pruned_ddl": state.get("pruned_ddl", ""),
            },
            "candidates": merged_candidates,
            "consensus": {
                "consensus_ratio": state.get("consensus_ratio", "0/0"),
                "agreement_count": state.get("consensus_agreement_count", 0),
                "total_valid": state.get("consensus_total_valid", 0),
                "winning_candidate_id": state.get("winning_candidate_id"),
                "clusters": state.get("consensus_clusters") or [],
            },
        },
    }


@app.get("/api/benchmark-results")
async def benchmark_results() -> dict[str, Any]:
    path = settings.benchmark_results_path
    if not path.exists():
        return {
            "available": False,
            "message": (
                f"No benchmark report found at {path}. "
                "Run `python -m backend.benchmark -n 20` to generate results."
            ),
        }
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return {"available": True, **data}
    except (OSError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=500, detail=f"Failed to read benchmark results: {exc}") from exc


# Serve built Vite SPA if present
_FRONTEND_DIST: Path = BASE_DIR / "frontend" / "dist"
if _FRONTEND_DIST.is_dir():
    assets_dir = _FRONTEND_DIST / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")
        candidate = _FRONTEND_DIST / full_path
        if full_path and candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(_FRONTEND_DIST / "index.html"))
