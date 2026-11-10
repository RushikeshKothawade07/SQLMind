from __future__ import annotations

import os
import sys
from pathlib import Path

import modal

ROOT_DIR = Path(__file__).resolve().parent.parent

app = modal.App("sqlmind-api")

data_volume = modal.Volume.from_name("sqlmind-data", create_if_missing=True)

image = (
    modal.Image.debian_slim(python_version="3.11")
    .env(
        {
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONUNBUFFERED": "1",
            "HF_HOME": "/app/.cache/huggingface",
            "STARTER_DATA_DIR": "/app/starter_data",
            "BIRD_DATASET_PATH": "/app/data/bird",
            "BIRD_DEV_JSON": "/app/data/bird/dev.json",
            "UPLOADS_DIR": "/app/data/uploads",
            "FK_GRAPH_PATH": "/app/data/fk_graphs.json",
            "BENCHMARK_RESULTS_PATH": "/app/data/benchmark_results.json",
            "QDRANT_PATH": "/app/data/qdrant",
            "QDRANT_SCHEMA_COLLECTION": "schema_index",
            "QDRANT_VALUE_COLLECTION": "value_index",
            "LLM_LOGS_DIR": "/app/data/logs",
            "ACTIVITY_DB_PATH": "/app/data/activity.sqlite",
            "LLM_BASE_URL": "https://generativelanguage.googleapis.com/v1beta/openai/",
            "LLM_MODEL": "gemini-3.5-flash-lite",
            "LLM_TEMPERATURE": "0.2",
            "LLM_TIMEOUT": "60.0",
            "EMBEDDING_MODEL": "BAAI/bge-small-en-v1.5",
            "DUCKDB_TIMEOUT_SECONDS": "5.0",
            "MAX_REPAIR_RETRIES": "2",
            "MAX_UPLOAD_MB": "25",
            "AUTO_INDEX_STARTERS": "true",
            "PYTHONPATH": "/app",
        }
    )
    .apt_install("build-essential")
    # CPU-only PyTorch keeps image size lean instead of pulling multi-GB CUDA wheels
    .run_commands(
        "pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch"
    )
    .pip_install_from_requirements(str(ROOT_DIR / "requirements.txt"))
    # Pre-cache embedding weights during image build so cold starts stay fast
    .run_commands(
        "python -c \"from sentence_transformers import SentenceTransformer; SentenceTransformer('BAAI/bge-small-en-v1.5')\""
    )
    .add_local_dir(
        str(ROOT_DIR / "backend"),
        remote_path="/app/backend",
        ignore=["__pycache__", "*.pyc"],
    )
    .add_local_file(
        str(ROOT_DIR / "data" / "bird" / "dev.json"),
        remote_path="/app/starter_data/bird/dev.json",
    )
    .add_local_file(
        str(ROOT_DIR / "data" / "bird" / "dev_databases" / "bollywood_movies" / "bollywood_movies.sqlite"),
        remote_path="/app/starter_data/bird/dev_databases/bollywood_movies/bollywood_movies.sqlite",
    )
    .add_local_file(
        str(ROOT_DIR / "data" / "bird" / "dev_databases" / "student_club" / "student_club.sqlite"),
        remote_path="/app/starter_data/bird/dev_databases/student_club/student_club.sqlite",
    )
    .add_local_file(
        str(ROOT_DIR / "data" / "bird" / "dev_databases" / "superhero" / "superhero.sqlite"),
        remote_path="/app/starter_data/bird/dev_databases/superhero/superhero.sqlite",
    )
    .add_local_file(
        str(ROOT_DIR / "data" / "uploads" / "bollywood_full_github.duckdb"),
        remote_path="/app/starter_data/uploads/bollywood_full_github.duckdb",
    )
)


@app.function(
    image=image,
    volumes={"/app/data": data_volume},
    secrets=[modal.Secret.from_name("sqlmind-secrets")],
    memory=1536,
    cpu=0.125,
    timeout=300,
    scaledown_window=30,
    min_containers=0,
    max_containers=1,
)
@modal.asgi_app()
def fastapi_app():
    if "/app" not in sys.path:
        sys.path.insert(0, "/app")
    os.chdir("/app")

    from starlette.concurrency import run_in_threadpool

    from backend.bootstrap import run_bootstrap
    from backend.main import app as web_app

    run_bootstrap()
    data_volume.commit()

    @web_app.middleware("http")
    async def _persist_modal_volume(request, call_next):
        response = await call_next(request)
        if response.status_code < 400 and (
            (request.method == "POST" and request.url.path == "/api/upload")
            or (request.method == "DELETE" and request.url.path.startswith("/api/databases/"))
        ):
            try:
                await run_in_threadpool(data_volume.commit)
            except Exception as exc:
                print(f"[modal] Warning committing data volume: {exc}")
        return response

    return web_app
