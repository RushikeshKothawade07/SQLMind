from __future__ import annotations

import os
import shutil
from pathlib import Path

from backend.config import settings
from backend.indexer import (
    create_qdrant_client,
    discover_databases,
    index_single_database,
    load_fk_graphs,
)


def _sync_starter_data(starter_dir: Path, data_dir: Path) -> None:
    """Copy missing starter assets into runtime data_dir without overwriting persisted files."""
    if not starter_dir.is_dir():
        return
    for src in starter_dir.rglob("*"):
        if not src.is_file():
            continue
        rel = src.relative_to(starter_dir)
        dst = data_dir / rel
        if not dst.exists():
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            print(f"[bootstrap] Seeded starter file: {dst}")


def ensure_directories() -> None:
    for path in (
        settings.uploads_dir,
        settings.bird_dataset_path / "dev_databases",
        settings.llm_logs_dir,
        settings.fk_graph_path.parent,
    ):
        path.mkdir(parents=True, exist_ok=True)
    if not settings.qdrant_url:
        settings.qdrant_path.mkdir(parents=True, exist_ok=True)


def run_bootstrap() -> None:
    ensure_directories()

    starter_dir = Path(os.getenv("STARTER_DATA_DIR", "/app/starter_data"))
    data_dir = settings.fk_graph_path.parent
    _sync_starter_data(starter_dir, data_dir)

    auto_index = os.getenv("AUTO_INDEX_STARTERS", "true").strip().lower() in {"1", "true", "yes"}
    if not auto_index:
        return

    discovered = discover_databases()
    fk_graphs = load_fk_graphs()
    missing = [db_id for db_id in sorted(discovered) if db_id not in fk_graphs]
    if not missing:
        return

    enrich = bool(settings.llm_api_key.strip())
    client = create_qdrant_client()
    try:
        for db_id in missing:
            try:
                stats = index_single_database(
                    db_id,
                    discovered[db_id],
                    client=client,
                    enrich_with_llm=enrich,
                )
                print(
                    f"[bootstrap] Indexed '{db_id}': "
                    f"{stats['tables']} tables, {stats['schema_points']} schema vecs, "
                    f"{stats['value_points']} value vecs (llm_enrich={enrich})"
                )
            except Exception as exc:
                print(f"[bootstrap] Warning indexing '{db_id}': {exc}")
    finally:
        client.close()


if __name__ == "__main__":
    run_bootstrap()
