from __future__ import annotations

import contextvars
import json
import os
import re
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Iterator

from dotenv import load_dotenv
from openai import APIStatusError, OpenAI, RateLimitError

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def _resolve_path(raw: str, default: Path) -> Path:
    if not raw:
        return default
    p = Path(raw)
    return p if p.is_absolute() else (BASE_DIR / p).resolve()


@dataclass(frozen=True)
class Settings:
    llm_api_key: str
    llm_base_url: str
    llm_model: str
    llm_temperature: float
    llm_timeout: float
    embedding_model: str
    qdrant_path: Path
    qdrant_url: str
    qdrant_api_key: str
    schema_collection: str
    value_collection: str
    bird_dataset_path: Path
    bird_dev_json: Path
    uploads_dir: Path
    fk_graph_path: Path
    benchmark_results_path: Path
    llm_logs_dir: Path
    database_url: str
    activity_db_path: Path
    query_timeout_seconds: float
    max_repair_retries: int
    max_upload_mb: int


def get_settings() -> Settings:
    bird_path = _resolve_path(
        os.getenv("BIRD_DATASET_PATH", ""),
        BASE_DIR / "data" / "bird",
    )
    dev_json = _resolve_path(
        os.getenv("BIRD_DEV_JSON", ""),
        bird_path / "dev.json",
    )
    timeout_raw = os.getenv("DUCKDB_TIMEOUT_SECONDS") or os.getenv("SQLITE_TIMEOUT_SECONDS", "5.0")
    raw_db_url = (
        os.getenv("DATABASE_URL")
        or os.getenv("POSTGRES_URL")
        or os.getenv("POSTGRES_PRISMA_URL")
        or ""
    ).strip()
    if raw_db_url.startswith("postgres://"):
        raw_db_url = "postgresql://" + raw_db_url[len("postgres://") :]

    return Settings(
        llm_api_key=os.getenv("LLM_API_KEY", os.getenv("OPENAI_API_KEY", "")),
        llm_base_url=os.getenv(
            "LLM_BASE_URL",
            "https://generativelanguage.googleapis.com/v1beta/openai/",
        ),
        llm_model=os.getenv("LLM_MODEL", "gemini-3.5-flash-lite"),
        llm_temperature=float(os.getenv("LLM_TEMPERATURE", "0.2")),
        llm_timeout=float(os.getenv("LLM_TIMEOUT", "60.0")),
        embedding_model=os.getenv("EMBEDDING_MODEL", "BAAI/bge-small-en-v1.5"),
        qdrant_path=_resolve_path(
            os.getenv("QDRANT_PATH", ""),
            BASE_DIR / "data" / "qdrant",
        ),
        qdrant_url=os.getenv("QDRANT_URL", "").strip(),
        qdrant_api_key=os.getenv("QDRANT_API_KEY", "").strip(),
        schema_collection=os.getenv("QDRANT_SCHEMA_COLLECTION", "schema_index"),
        value_collection=os.getenv("QDRANT_VALUE_COLLECTION", "value_index"),
        bird_dataset_path=bird_path,
        bird_dev_json=dev_json,
        uploads_dir=_resolve_path(
            os.getenv("UPLOADS_DIR", ""),
            BASE_DIR / "data" / "uploads",
        ),
        fk_graph_path=_resolve_path(
            os.getenv("FK_GRAPH_PATH", ""),
            BASE_DIR / "data" / "fk_graphs.json",
        ),
        benchmark_results_path=_resolve_path(
            os.getenv("BENCHMARK_RESULTS_PATH", ""),
            BASE_DIR / "data" / "benchmark_results.json",
        ),
        llm_logs_dir=_resolve_path(
            os.getenv("LLM_LOGS_DIR", ""),
            BASE_DIR / "logs",
        ),
        database_url=raw_db_url,
        activity_db_path=_resolve_path(
            os.getenv("ACTIVITY_DB_PATH", ""),
            BASE_DIR / "data" / "activity.sqlite",
        ),
        query_timeout_seconds=float(timeout_raw),
        max_repair_retries=int(os.getenv("MAX_REPAIR_RETRIES", "2")),
        max_upload_mb=max(1, int(os.getenv("MAX_UPLOAD_MB", "25"))),
    )


def get_openai_client() -> OpenAI:
    is_local = any(
        host in settings.llm_base_url.lower()
        for host in ("localhost", "127.0.0.1", "0.0.0.0")
    )
    api_key = settings.llm_api_key.strip()
    if not api_key and not is_local:
        raise RuntimeError(
            "LLM_API_KEY is not configured. Set LLM_API_KEY, LLM_BASE_URL, and LLM_MODEL in .env."
        )
    return OpenAI(
        api_key=api_key or "local-no-key",
        base_url=settings.llm_base_url,
        timeout=settings.llm_timeout,
        max_retries=1,
    )


def _format_api_error(exc: APIStatusError) -> str:
    body = getattr(exc, "body", None)
    if isinstance(body, list) and body and isinstance(body[0], dict):
        err = body[0].get("error") or body[0]
        if isinstance(err, dict) and err.get("message"):
            return f"LLM API {exc.status_code}: {err['message'].splitlines()[0]}"
    if isinstance(body, dict):
        err = body.get("error") or body
        if isinstance(err, dict) and err.get("message"):
            return f"LLM API {exc.status_code}: {str(err['message']).splitlines()[0]}"
    return f"LLM API {exc.status_code}: {exc}"


_LLM_LOG_LOCK = threading.Lock()
_LLM_LOG_SEQ = 0
_CURRENT_LOG_USER: contextvars.ContextVar[dict[str, str] | None] = contextvars.ContextVar(
    "sqlmind_log_user", default=None
)


@contextmanager
def log_user_context(user_name: str = "", user_email: str = "") -> Iterator[None]:
    """Bind visitor name and email to the active thread/async context for LLM & metrics logs."""
    token = _CURRENT_LOG_USER.set(
        {
            "user_name": str(user_name or "").strip(),
            "user_email": str(user_email or "").strip().lower(),
        }
    )
    try:
        yield
    finally:
        _CURRENT_LOG_USER.reset(token)


def get_current_log_user() -> dict[str, str]:
    info = _CURRENT_LOG_USER.get() or {}
    return {
        "user_name": str(info.get("user_name", "") or "").strip(),
        "user_email": str(info.get("user_email", "") or "").strip().lower(),
    }


def _sanitize_slug(value: str, fallback: str = "call") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", str(value or "")).strip("._-")
    return cleaned[:48] or fallback


def _next_llm_log_path(now: datetime, stage: str, db_id: str = "") -> Path:
    global _LLM_LOG_SEQ
    with _LLM_LOG_LOCK:
        _LLM_LOG_SEQ += 1
        seq = _LLM_LOG_SEQ
    date_folder = settings.llm_logs_dir / now.strftime("%Y-%m-%d")
    date_folder.mkdir(parents=True, exist_ok=True)
    ts_part = now.strftime("%Y%m%d_%H%M%S_%f")
    parts = [ts_part, f"{seq:04d}", _sanitize_slug(stage, "llm")]
    if db_id:
        parts.append(_sanitize_slug(db_id, "db"))
    return date_folder / f"{'_'.join(parts)}.md"


def _write_llm_log_file(
    log_path: Path,
    *,
    started_at: datetime,
    model: str,
    temperature: Any,
    messages: list[dict[str, Any]],
    log_context: dict[str, Any] | None,
    status: str,
    latency_ms: float | None = None,
    api_attempts: int = 1,
    usage_info: dict[str, Any] | None = None,
    response_text: str = "",
    error_text: str = "",
) -> None:
    """Persist exact LLM prompt messages, pipeline context, and response for auditability."""
    ctx = dict(log_context or {})
    ctx_name = str(ctx.pop("user_name", "") or "").strip()
    ctx_email = str(ctx.pop("user_email", "") or "").strip().lower()
    active_user = get_current_log_user()
    user_name = ctx_name or active_user["user_name"]
    user_email = ctx_email or active_user["user_email"]

    lines = [
        f"# LLM Call Log — {started_at.isoformat(timespec='microseconds')}",
        "",
        "## Request Metadata",
        f"- **Timestamp:** `{started_at.isoformat(timespec='microseconds')}`",
        f"- **User Name:** `{user_name or 'anonymous'}`",
        f"- **User Email:** `{user_email or 'anonymous'}`",
        f"- **Status:** `{status}`",
        f"- **Model:** `{model}`",
        f"- **Temperature:** `{temperature}`",
        f"- **API Attempts:** `{api_attempts}`",
    ]
    if latency_ms is not None:
        lines.append(f"- **Latency:** `{latency_ms:.2f} ms`")
    if usage_info:
        lines.append(
            f"- **Tokens:** `{usage_info.get('prompt_tokens')} in / "
            f"{usage_info.get('completion_tokens')} out`"
        )
    if ctx:
        lines.append("")
        lines.append("## Caller Context")
        for k, v in ctx.items():
            val_str = json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else str(v)
            lines.append(f"- **{k}:** {val_str}")

    lines.append("")
    lines.append("---")
    lines.append("## Prompt & Context Sent to LLM")
    for idx, msg in enumerate(messages or [], start=1):
        role = str(msg.get("role", "unknown")).upper()
        content = msg.get("content", "")
        if not isinstance(content, str):
            content = json.dumps(content, ensure_ascii=False, indent=2)
        lines.extend(["", f"### Message {idx} [{role}]", "", content])

    lines.append("")
    lines.append("---")
    if error_text:
        lines.extend(["## Error", "", error_text])
    elif status == "pending":
        lines.extend(["## Response", "", "_Awaiting LLM response..._"])
    else:
        lines.extend(["## LLM Response", "", response_text or "_Empty response_"])

    with _LLM_LOG_LOCK:
        log_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def chat_completion(
    client: OpenAI,
    log_context: dict[str, Any] | None = None,
    **kwargs: Any,
) -> Any:
    started_at = datetime.now().astimezone()
    perf_start = time.perf_counter()
    stage = str((log_context or {}).get("stage", "chat_completion"))
    db_id = str((log_context or {}).get("db_id", ""))
    model = str(kwargs.get("model", settings.llm_model))
    temperature = kwargs.get("temperature", "")
    messages = list(kwargs.get("messages") or [])

    log_path: Path | None = None
    try:
        log_path = _next_llm_log_path(started_at, stage, db_id)
        _write_llm_log_file(
            log_path,
            started_at=started_at,
            model=model,
            temperature=temperature,
            messages=messages,
            log_context=log_context,
            status="pending",
        )
    except Exception:
        log_path = None

    delays = (2.0, 4.0, 8.0)
    resp = None
    final_error = ""
    api_attempts = 0
    try:
        for attempt in range(len(delays) + 1):
            api_attempts = attempt + 1
            try:
                resp = client.chat.completions.create(**kwargs)
                return resp
            except RateLimitError as exc:
                msg = str(getattr(exc, "body", "") or exc).lower()
                if "perday" in msg or "per day" in msg or attempt >= len(delays):
                    formatted = _format_api_error(exc)
                    final_error = formatted
                    raise RuntimeError(formatted) from exc
            except APIStatusError as exc:
                msg = str(getattr(exc, "body", "") or exc).lower()
                if (
                    exc.status_code not in (429, 502, 503)
                    or "perday" in msg
                    or "per day" in msg
                    or attempt >= len(delays)
                ):
                    formatted = _format_api_error(exc)
                    final_error = formatted
                    raise RuntimeError(formatted) from exc
            except Exception as exc:
                final_error = str(exc)
                raise
            time.sleep(delays[attempt])
    finally:
        if log_path is not None:
            latency_ms = round((time.perf_counter() - perf_start) * 1000.0, 2)
            usage_info: dict[str, Any] | None = None
            resp_text = ""
            if resp is not None:
                choices = getattr(resp, "choices", None) or []
                if choices:
                    resp_text = str(getattr(choices[0].message, "content", "") or "")
                usage = getattr(resp, "usage", None)
                if usage is not None:
                    usage_info = {
                        "prompt_tokens": getattr(usage, "prompt_tokens", None),
                        "completion_tokens": getattr(usage, "completion_tokens", None),
                    }
            try:
                _write_llm_log_file(
                    log_path,
                    started_at=started_at,
                    model=model,
                    temperature=temperature,
                    messages=messages,
                    log_context=log_context,
                    status="error" if final_error or resp is None else "success",
                    latency_ms=latency_ms,
                    api_attempts=api_attempts,
                    usage_info=usage_info,
                    response_text=resp_text,
                    error_text=final_error,
                )
            except Exception:
                pass


def record_query_metrics_log(record: dict[str, Any]) -> None:
    """Append a structured query-level telemetry snapshot to logs/<YYYY-MM-DD>/query_metrics.jsonl."""
    now = datetime.now().astimezone()
    active_user = get_current_log_user()
    enriched = dict(record)
    if not str(enriched.get("user_name") or "").strip() and active_user["user_name"]:
        enriched["user_name"] = active_user["user_name"]
    if not str(enriched.get("user_email") or "").strip() and active_user["user_email"]:
        enriched["user_email"] = active_user["user_email"]
    payload = {"timestamp": now.isoformat(timespec="microseconds"), **enriched}
    try:
        date_folder = settings.llm_logs_dir / now.strftime("%Y-%m-%d")
        date_folder.mkdir(parents=True, exist_ok=True)
        out_path = date_folder / "query_metrics.jsonl"
        line = json.dumps(payload, ensure_ascii=False)
        with _LLM_LOG_LOCK:
            with out_path.open("a", encoding="utf-8") as fh:
                fh.write(line + "\n")
    except Exception:
        pass


settings = get_settings()
