from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime
from typing import Any

import psycopg

from backend.config import settings

_ACTIVITY_LOCK = threading.RLock()
_INITIALIZED_TARGET: str | None = None

_PG_USERS_DDL = """
CREATE TABLE IF NOT EXISTS sqlmind_users (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
"""

_PG_ACTIVITY_DDL = """
CREATE TABLE IF NOT EXISTS sqlmind_activity (
    id BIGSERIAL PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    user_name TEXT NOT NULL DEFAULT '',
    user_email TEXT NOT NULL DEFAULT '',
    event_type TEXT NOT NULL,
    db_id TEXT NOT NULL DEFAULT '',
    question TEXT NOT NULL DEFAULT '',
    evidence TEXT NOT NULL DEFAULT '',
    generated_sql TEXT NOT NULL DEFAULT '',
    row_count INTEGER,
    status TEXT NOT NULL DEFAULT 'success',
    error_message TEXT NOT NULL DEFAULT '',
    latency_ms DOUBLE PRECISION,
    details_json TEXT NOT NULL DEFAULT '{}'
);
"""

_SQLITE_USERS_DDL = """
CREATE TABLE IF NOT EXISTS sqlmind_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
);
"""

_SQLITE_ACTIVITY_DDL = """
CREATE TABLE IF NOT EXISTS sqlmind_activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    user_name TEXT NOT NULL DEFAULT '',
    user_email TEXT NOT NULL DEFAULT '',
    event_type TEXT NOT NULL,
    db_id TEXT NOT NULL DEFAULT '',
    question TEXT NOT NULL DEFAULT '',
    evidence TEXT NOT NULL DEFAULT '',
    generated_sql TEXT NOT NULL DEFAULT '',
    row_count INTEGER,
    status TEXT NOT NULL DEFAULT 'success',
    error_message TEXT NOT NULL DEFAULT '',
    latency_ms REAL,
    details_json TEXT NOT NULL DEFAULT '{}'
);
"""


def _use_postgres() -> bool:
    return bool(settings.database_url)


def init_activity_store() -> str:
    """Create sqlmind_users and sqlmind_activity tables in Neon/Vercel Postgres or local SQLite."""
    global _INITIALIZED_TARGET
    with _ACTIVITY_LOCK:
        target = "postgres" if _use_postgres() else "sqlite"
        if _INITIALIZED_TARGET == target:
            return target
        if _use_postgres():
            with psycopg.connect(settings.database_url, connect_timeout=10) as conn:
                with conn.cursor() as cur:
                    cur.execute(_PG_USERS_DDL)
                    cur.execute(_PG_ACTIVITY_DDL)
                conn.commit()
        else:
            settings.activity_db_path.parent.mkdir(parents=True, exist_ok=True)
            with sqlite3.connect(str(settings.activity_db_path)) as conn:
                conn.execute(_SQLITE_USERS_DDL)
                conn.execute(_SQLITE_ACTIVITY_DDL)
                conn.commit()
        _INITIALIZED_TARGET = target
        return target


def _upsert_user_pg(cur: Any, name: str, email: str) -> None:
    if not email:
        return
    cur.execute(
        """
        INSERT INTO sqlmind_users (name, email, first_seen_at, last_seen_at)
        VALUES (%s, %s, NOW(), NOW())
        ON CONFLICT (email) DO UPDATE SET
            name = EXCLUDED.name,
            last_seen_at = NOW();
        """,
        (name or email.split("@")[0], email),
    )


def _upsert_user_sqlite(conn: sqlite3.Connection, name: str, email: str, now_iso: str) -> None:
    if not email:
        return
    conn.execute(
        """
        INSERT INTO sqlmind_users (name, email, first_seen_at, last_seen_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(email) DO UPDATE SET
            name = excluded.name,
            last_seen_at = excluded.last_seen_at;
        """,
        (name or email.split("@")[0], email, now_iso, now_iso),
    )


def record_activity(
    *,
    user_name: str = "",
    user_email: str = "",
    event_type: str,
    db_id: str = "",
    question: str = "",
    evidence: str = "",
    generated_sql: str = "",
    row_count: int | None = None,
    status: str = "success",
    error_message: str = "",
    latency_ms: float | None = None,
    details: dict[str, Any] | None = None,
) -> None:
    """Persist a user session, upload, delete, or query event into the tracking database."""
    clean_name = user_name.strip()
    clean_email = user_email.strip().lower()
    details_str = json.dumps(details or {}, ensure_ascii=False)
    now_iso = datetime.now().astimezone().isoformat(timespec="seconds")

    try:
        init_activity_store()
        if _use_postgres():
            with psycopg.connect(settings.database_url, connect_timeout=10) as conn:
                with conn.cursor() as cur:
                    _upsert_user_pg(cur, clean_name, clean_email)
                    cur.execute(
                        """
                        INSERT INTO sqlmind_activity (
                            user_name, user_email, event_type, db_id, question, evidence,
                            generated_sql, row_count, status, error_message, latency_ms, details_json
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s);
                        """,
                        (
                            clean_name,
                            clean_email,
                            event_type,
                            db_id,
                            question,
                            evidence,
                            generated_sql,
                            row_count,
                            status,
                            error_message,
                            latency_ms,
                            details_str,
                        ),
                    )
                conn.commit()
        else:
            with _ACTIVITY_LOCK:
                with sqlite3.connect(str(settings.activity_db_path)) as conn:
                    _upsert_user_sqlite(conn, clean_name, clean_email, now_iso)
                    conn.execute(
                        """
                        INSERT INTO sqlmind_activity (
                            created_at, user_name, user_email, event_type, db_id, question, evidence,
                            generated_sql, row_count, status, error_message, latency_ms, details_json
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                        """,
                        (
                            now_iso,
                            clean_name,
                            clean_email,
                            event_type,
                            db_id,
                            question,
                            evidence,
                            generated_sql,
                            row_count,
                            status,
                            error_message,
                            latency_ms,
                            details_str,
                        ),
                    )
                    conn.commit()
    except Exception as exc:
        print(f"[activity_store] warning: failed to record '{event_type}' activity: {exc}")


def fetch_recent_activity(limit: int = 50) -> dict[str, Any]:
    """Read recent tracked visitors and activity events for verification or inspection."""
    safe_limit = max(1, min(int(limit), 200))
    init_activity_store()
    if _use_postgres():
        with psycopg.connect(settings.database_url, connect_timeout=10) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT COUNT(*) FROM sqlmind_users;")
                users_count = int(cur.fetchone()[0])
                cur.execute(
                    """
                    SELECT id, created_at, user_name, user_email, event_type, db_id,
                           question, generated_sql, row_count, status, error_message,
                           latency_ms, details_json
                    FROM sqlmind_activity
                    ORDER BY id DESC
                    LIMIT %s;
                    """,
                    (safe_limit,),
                )
                rows = cur.fetchall()
        events = [
            {
                "id": r[0],
                "created_at": r[1].isoformat() if hasattr(r[1], "isoformat") else str(r[1]),
                "user_name": r[2],
                "user_email": r[3],
                "event_type": r[4],
                "db_id": r[5],
                "question": r[6],
                "generated_sql": r[7],
                "row_count": r[8],
                "status": r[9],
                "error_message": r[10],
                "latency_ms": r[11],
                "details": json.loads(r[12]) if r[12] else {},
            }
            for r in rows
        ]
        return {"backend": "postgres", "users_count": users_count, "events": events}

    with _ACTIVITY_LOCK:
        with sqlite3.connect(str(settings.activity_db_path)) as conn:
            users_count = int(conn.execute("SELECT COUNT(*) FROM sqlmind_users;").fetchone()[0])
            rows = conn.execute(
                """
                SELECT id, created_at, user_name, user_email, event_type, db_id,
                       question, generated_sql, row_count, status, error_message,
                       latency_ms, details_json
                FROM sqlmind_activity
                ORDER BY id DESC
                LIMIT ?;
                """,
                (safe_limit,),
            ).fetchall()
    events = [
        {
            "id": r[0],
            "created_at": r[1],
            "user_name": r[2],
            "user_email": r[3],
            "event_type": r[4],
            "db_id": r[5],
            "question": r[6],
            "generated_sql": r[7],
            "row_count": r[8],
            "status": r[9],
            "error_message": r[10],
            "latency_ms": r[11],
            "details": json.loads(r[12]) if r[12] else {},
        }
        for r in rows
    ]
    return {"backend": "sqlite", "users_count": users_count, "events": events}
