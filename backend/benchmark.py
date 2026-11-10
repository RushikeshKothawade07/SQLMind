from __future__ import annotations

import argparse
import json
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import duckdb
import numpy as np

from backend.config import chat_completion, get_openai_client, settings
from backend.indexer import discover_databases, format_schema_ddl, open_duckdb_readonly
from backend.pipeline import (
    _canonical_cell,
    count_tokens,
    get_fk_graphs,
    run_text2sql_pipeline,
    strip_sql_fences,
)


def _execute_gold_sqlite(db_path: Path, sql: str, timeout_seconds: float = 10.0) -> tuple[bool, list[tuple[Any, ...]], str | None]:
    uri = f"file:{db_path.resolve().as_posix()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, check_same_thread=False)
    deadline = time.monotonic() + timeout_seconds
    timed_out = False

    def _progress() -> int:
        nonlocal timed_out
        if time.monotonic() > deadline:
            timed_out = True
            return 1
        return 0

    try:
        conn.execute("PRAGMA query_only = ON")
        conn.set_progress_handler(_progress, 10000)
        rows = conn.execute(sql).fetchall()
        normalized = [tuple(_canonical_cell(v) for v in tuple(r)) for r in rows]
        return True, normalized, None
    except sqlite3.Error as exc:
        err = f"Timeout after {timeout_seconds:.1f}s" if timed_out else str(exc)
        return False, [], err
    finally:
        try:
            conn.set_progress_handler(None, 0)
        except sqlite3.Error:
            pass
        conn.close()


def _execute_duckdb_eval(db_path: Path, sql: str, timeout_seconds: float = 10.0) -> tuple[bool, list[tuple[Any, ...]], str | None]:
    if not sql.strip():
        return False, [], "Empty SQL query"
    con = open_duckdb_readonly(db_path)
    timed_out = False

    def _abort() -> None:
        nonlocal timed_out
        timed_out = True
        try:
            con.interrupt()
        except Exception:
            pass

    timer = threading.Timer(timeout_seconds, _abort)
    timer.daemon = True
    timer.start()

    try:
        rows = con.execute(sql).fetchall()
        normalized = [tuple(_canonical_cell(v) for v in tuple(r)) for r in rows]
        return True, normalized, None
    except duckdb.Error as exc:
        err = f"Timeout after {timeout_seconds:.1f}s" if timed_out else str(exc)
        return False, [], err
    finally:
        timer.cancel()
        con.close()


def _execution_accuracy_match(
    gold_ok: bool,
    gold_rows: list[tuple[Any, ...]],
    pred_ok: bool,
    pred_rows: list[tuple[Any, ...]],
) -> bool:
    if not gold_ok or not pred_ok:
        return False
    return set(gold_rows) == set(pred_rows)


def _run_naive_baseline(
    question: str,
    evidence: str,
    full_ddl: str,
    db_id: str = "",
) -> dict[str, Any]:
    client = get_openai_client()
    sys_prompt = (
        "You are a DuckDB SQL expert. Given the full database schema, business evidence, and question, "
        "return ONLY a single valid DuckDB SELECT query wrapped in ```sql ... ```."
    )
    user_prompt = (
        f"### Full DuckDB Schema\n{full_ddl}\n\n"
        f"### Business Evidence\n{evidence or 'None'}\n\n"
        f"### Question\n{question}\n"
    )
    t0 = time.perf_counter()
    resp = chat_completion(
        client,
        log_context={
            "stage": "benchmark_naive_baseline",
            "db_id": db_id,
            "question": question,
            "evidence": evidence,
        },
        model=settings.llm_model,
        temperature=0.0,
        messages=[
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": user_prompt},
        ],
    )
    latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    raw = resp.choices[0].message.content or ""
    usage = resp.usage
    in_tok = int(usage.prompt_tokens) if usage and usage.prompt_tokens is not None else count_tokens(sys_prompt + user_prompt)
    out_tok = int(usage.completion_tokens) if usage and usage.completion_tokens is not None else count_tokens(raw)
    return {
        "sql": strip_sql_fences(raw),
        "input_tokens": in_tok,
        "output_tokens": out_tok,
        "total_tokens": in_tok + out_tok,
        "latency_ms": latency_ms,
    }


def _summarize_metrics(records: list[dict[str, Any]]) -> dict[str, Any]:
    if not records:
        return {
            "count": 0,
            "correct_count": 0,
            "execution_accuracy_pct": 0.0,
            "avg_input_tokens": 0.0,
            "avg_output_tokens": 0.0,
            "avg_total_tokens": 0.0,
            "avg_latency_ms": 0.0,
            "p50_latency_ms": 0.0,
            "p95_latency_ms": 0.0,
        }
    latencies = [r["latency_ms"] for r in records]
    correct = sum(1 for r in records if r["ex_correct"])
    return {
        "count": len(records),
        "correct_count": correct,
        "execution_accuracy_pct": round((correct / len(records)) * 100.0, 2),
        "avg_input_tokens": round(float(np.mean([r["input_tokens"] for r in records])), 1),
        "avg_output_tokens": round(float(np.mean([r["output_tokens"] for r in records])), 1),
        "avg_total_tokens": round(float(np.mean([r["total_tokens"] for r in records])), 1),
        "avg_latency_ms": round(float(np.mean(latencies)), 2),
        "p50_latency_ms": round(float(np.percentile(latencies, 50)), 2),
        "p95_latency_ms": round(float(np.percentile(latencies, 95)), 2),
    }


def _render_markdown_report(report: dict[str, Any]) -> str:
    naive = report["summary"]["naive_full_schema"]
    pipe = report["summary"]["langgraph_pipeline"]
    lines = [
        "# BIRD-SQL Evaluation Report (DuckDB Unified Engine)",
        "",
        f"- **Generated At (UTC)**: {report['generated_at']}",
        f"- **Model**: `{report['model']}`",
        f"- **Evaluated Questions**: {report['evaluated_count']}",
        f"- **Databases**: {', '.join(report['databases'])}",
        "",
        "## Naive Full-Schema Prompting vs. Full LangGraph Pipeline",
        "",
        "| Metric | Naive Full-Schema | LangGraph Pipeline | Delta |",
        "| --- | ---: | ---: | ---: |",
        f"| Execution Accuracy (%) | {naive['execution_accuracy_pct']}% | {pipe['execution_accuracy_pct']}% | {round(pipe['execution_accuracy_pct'] - naive['execution_accuracy_pct'], 2):+}% |",
        f"| Avg Input Tokens | {naive['avg_input_tokens']} | {pipe['avg_input_tokens']} | {round(pipe['avg_input_tokens'] - naive['avg_input_tokens'], 1):+} |",
        f"| Avg Output Tokens | {naive['avg_output_tokens']} | {pipe['avg_output_tokens']} | {round(pipe['avg_output_tokens'] - naive['avg_output_tokens'], 1):+} |",
        f"| Avg Total Tokens | {naive['avg_total_tokens']} | {pipe['avg_total_tokens']} | {round(pipe['avg_total_tokens'] - naive['avg_total_tokens'], 1):+} |",
        f"| P50 Latency (ms) | {naive['p50_latency_ms']} | {pipe['p50_latency_ms']} | {round(pipe['p50_latency_ms'] - naive['p50_latency_ms'], 2):+} |",
        f"| P95 Latency (ms) | {naive['p95_latency_ms']} | {pipe['p95_latency_ms']} | {round(pipe['p95_latency_ms'] - naive['p95_latency_ms'], 2):+} |",
        "",
        f"- **Avg Schema Prompt Token Reduction (Schema Linker)**: {report['summary'].get('avg_schema_token_reduction_pct', 0.0)}%",
        f"- **Avg Repair Loops per Question**: {report['summary'].get('avg_repair_loops', 0.0)}",
        "",
        "## Breakdown by Difficulty",
        "",
        "| Difficulty | Count | Naive EX (%) | Pipeline EX (%) |",
        "| --- | ---: | ---: | ---: |",
    ]
    for diff, stats in report["by_difficulty"].items():
        lines.append(
            f"| {diff} | {stats['count']} | {stats['naive_ex_pct']}% | {stats['pipeline_ex_pct']}% |"
        )
    lines.append("")
    return "\n".join(lines)


def run_benchmark(
    limit: int = 20,
    db_filter: list[str] | None = None,
    dev_json_path: Path | None = None,
    output_json: Path | None = None,
    output_md: Path | None = None,
) -> dict[str, Any]:
    dev_path = dev_json_path or settings.bird_dev_json
    if not dev_path.exists():
        raise FileNotFoundError(
            f"BIRD dev.json not found at {dev_path}. Set BIRD_DATASET_PATH or BIRD_DEV_JSON in .env."
        )

    dev_items = json.loads(dev_path.read_text(encoding="utf-8"))
    databases = discover_databases()
    fk_graphs = get_fk_graphs()

    filtered = [
        item
        for item in dev_items
        if item.get("db_id") in databases
        and item.get("db_id") in fk_graphs
        and (not db_filter or item.get("db_id") in db_filter)
    ]
    if not filtered:
        raise ValueError(
            "No matching indexed databases found for dev.json items. "
            "Ensure `python -m backend.indexer` has been run."
        )

    sample_items = filtered[:limit]
    naive_records: list[dict[str, Any]] = []
    pipe_records: list[dict[str, Any]] = []
    per_question: list[dict[str, Any]] = []

    for idx, item in enumerate(sample_items, start=1):
        db_id = item["db_id"]
        question = item["question"]
        evidence = item.get("evidence", "")
        gold_sql = item["SQL"]
        difficulty = item.get("difficulty", "unknown")
        qid = item.get("question_id", idx - 1)
        db_path = databases[db_id]
        full_ddl = format_schema_ddl(fk_graphs[db_id])

        if db_path.suffix.lower() == ".duckdb":
            gold_ok, gold_rows, gold_err = _execute_duckdb_eval(db_path, gold_sql)
        else:
            gold_ok, gold_rows, gold_err = _execute_gold_sqlite(db_path, gold_sql)

        naive_res = _run_naive_baseline(question, evidence, full_ddl, db_id=db_id)
        naive_ok, naive_rows, naive_err = _execute_duckdb_eval(db_path, naive_res["sql"])
        naive_correct = _execution_accuracy_match(gold_ok, gold_rows, naive_ok, naive_rows)
        naive_rec = {
            **naive_res,
            "difficulty": difficulty,
            "exec_ok": naive_ok,
            "exec_error": naive_err,
            "ex_correct": naive_correct,
        }
        naive_records.append(naive_rec)

        t0 = time.perf_counter()
        state = run_text2sql_pipeline(db_id=db_id, question=question, evidence=evidence)
        pipe_latency = round((time.perf_counter() - t0) * 1000.0, 2)

        telemetry = state.get("node_telemetry") or {}
        pipe_in = sum(int(n.get("input_tokens", 0)) for n in telemetry.values())
        pipe_out = sum(int(n.get("output_tokens", 0)) for n in telemetry.values())
        pipe_sql = state.get("final_sql", "")

        pipe_ok, pipe_rows, pipe_err = _execute_duckdb_eval(db_path, pipe_sql)
        pipe_correct = _execution_accuracy_match(gold_ok, gold_rows, pipe_ok, pipe_rows)
        pipe_rec = {
            "sql": pipe_sql,
            "input_tokens": pipe_in,
            "output_tokens": pipe_out,
            "total_tokens": pipe_in + pipe_out,
            "latency_ms": pipe_latency,
            "difficulty": difficulty,
            "exec_ok": pipe_ok,
            "exec_error": pipe_err,
            "ex_correct": pipe_correct,
            "token_reduction_pct": state.get("token_reduction_pct", 0.0),
            "repair_loops": state.get("total_repair_loops", 0),
            "consensus_ratio": state.get("consensus_ratio", "0/0"),
        }
        pipe_records.append(pipe_rec)

        per_question.append(
            {
                "question_id": qid,
                "db_id": db_id,
                "difficulty": difficulty,
                "question": question,
                "gold_sql": gold_sql,
                "gold_exec_error": gold_err,
                "naive": naive_rec,
                "pipeline": pipe_rec,
            }
        )
        print(
            f"[{idx}/{len(sample_items)}] db={db_id} diff={difficulty} | "
            f"Naive EX={naive_correct} ({naive_res['total_tokens']} tok, {naive_res['latency_ms']} ms) | "
            f"Pipeline EX={pipe_correct} ({pipe_in + pipe_out} tok, {pipe_latency} ms, "
            f"schema -{state.get('token_reduction_pct', 0)}%)",
            flush=True,
        )

    by_difficulty: dict[str, dict[str, Any]] = {}
    for diff in sorted({r["difficulty"] for r in pipe_records}):
        n_sub = [r for r in naive_records if r["difficulty"] == diff]
        p_sub = [r for r in pipe_records if r["difficulty"] == diff]
        by_difficulty[diff] = {
            "count": len(p_sub),
            "naive_ex_pct": round(sum(1 for r in n_sub if r["ex_correct"]) / len(n_sub) * 100.0, 2),
            "pipeline_ex_pct": round(sum(1 for r in p_sub if r["ex_correct"]) / len(p_sub) * 100.0, 2),
        }

    report: dict[str, Any] = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "model": settings.llm_model,
        "evaluated_count": len(sample_items),
        "databases": sorted({item["db_id"] for item in sample_items}),
        "summary": {
            "naive_full_schema": _summarize_metrics(naive_records),
            "langgraph_pipeline": _summarize_metrics(pipe_records),
            "avg_schema_token_reduction_pct": round(
                float(np.mean([r["token_reduction_pct"] for r in pipe_records])), 2
            ),
            "avg_repair_loops": round(
                float(np.mean([r["repair_loops"] for r in pipe_records])), 2
            ),
        },
        "by_difficulty": by_difficulty,
        "results": per_question,
    }

    json_target = output_json or settings.benchmark_results_path
    json_target.parent.mkdir(parents=True, exist_ok=True)
    json_target.write_text(json.dumps(report, indent=2), encoding="utf-8")

    md_target = output_md or json_target.with_suffix(".md")
    md_text = _render_markdown_report(report)
    md_target.write_text(md_text, encoding="utf-8")
    print("\n" + md_text)
    print(f"Saved JSON report to {json_target}")
    print(f"Saved Markdown report to {md_target}")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark Naive Full-Schema vs LangGraph Text-to-SQL on BIRD dev.json.")
    parser.add_argument("-n", "--limit", type=int, default=20, help="Number of questions to evaluate")
    parser.add_argument("--db", nargs="*", help="Filter evaluation to specific db_id(s)")
    parser.add_argument("--dev-json", type=Path, default=None, help="Path to BIRD dev.json")
    parser.add_argument("--output-json", type=Path, default=None, help="Output JSON report path")
    parser.add_argument("--output-md", type=Path, default=None, help="Output Markdown report path")
    args = parser.parse_args()
    run_benchmark(
        limit=args.limit,
        db_filter=args.db,
        dev_json_path=args.dev_json,
        output_json=args.output_json,
        output_md=args.output_md,
    )


if __name__ == "__main__":
    main()
