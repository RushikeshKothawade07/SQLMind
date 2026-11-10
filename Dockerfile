FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/app/.cache/huggingface \
    STARTER_DATA_DIR=/app/starter_data \
    PORT=8000

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
# Install CPU-only PyTorch first to avoid ~2 GB+ CUDA wheels in CPU containers
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch && \
    pip install --no-cache-dir -r requirements.txt

# Pre-download embedding model into image cache so container cold starts are fast
RUN python -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('BAAI/bge-small-en-v1.5')"

COPY backend/ ./backend/
COPY data/ ./starter_data/
COPY data/ ./data/

RUN mkdir -p /app/data/qdrant /app/data/uploads /app/data/bird/dev_databases /app/logs /app/.cache && \
    chmod -R a+rwX /app/data /app/logs /app/.cache

EXPOSE 8000

CMD ["sh", "-c", "python -m backend.bootstrap && exec uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1"]
