# SQLMind

> **Your Data. Your Questions. Instant SQL.** — *Text2SQL Natural Language Query Engine*

SQLMind lets users upload spreadsheets or databases, explore auto-discovered ER relationships and table previews, ask plain-English analytical questions, and immediately get verified SQL queries, interactive charts, and tabular results.

---

## Core Features

- **Multi-Format Upload & Auto-Indexing**: Drag and drop `.csv`, multi-sheet `.xlsx`, `.sqlite`, or `.db` files; schemas normalize automatically and discover both explicit and implicit (`>75%` value overlap) joins.
- **Interactive Schema, DDL Viewer & Data Preview**: Auto-generated ER diagram (`ErSchemaDiagram`), dedicated **View Schema** modal (columns, types, PK/FK badges, sample values, and `CREATE TABLE` DDL), clickable `LIMIT 5` table previews, and **5 AI-suggested starter questions** per dataset (defaulting to `bollywood_movies`).
- **5-Stage Verified Text2SQL Pipeline**: Schema & value RAG retrieval -> parallel 3-strategy SQL generation -> `sqlglot` AST security & schema guardrail -> read-only timed execution & targeted self-repair -> canonical result consensus voting.
- **Intelligent Auto-Plotting**: Automatically picks the best visual across **KPI cards, Horizontal/Vertical Bar, Grouped Multi-Bar, Area/Trend Line, Donut Share, Scatter + Linear Trend (`r`), and Histogram** based on data shape and question intent, with axis customization and SVG/CSV export.
- **Visitor & Audit Tracking**: Frictionless Name/Email welcome flow persisted to **Neon Postgres** (or local SQLite fallback), plus timestamped per-LLM-call markdown prompt logs (`logs/YYYY-MM-DD/*.md`) and JSONL telemetry (`query_metrics.jsonl`).

---

## Tools & Tech Stack

| Layer | Tools Used |
|---|---|
| **Frontend** | React 18, Vite 6, Tailwind CSS v4, Lucide Icons, custom responsive SVG charting & ER visualizer |
| **Backend API** | Python 3.11+, FastAPI, Uvicorn, Starlette `run_in_threadpool` |
| **AI & Orchestration** | LangGraph (`StateGraph`), OpenAI SDK (OpenAI-compatible endpoint: Gemini / OpenAI / OpenRouter / local vLLM), `tiktoken` |
| **Vector Search & Embeddings** | Qdrant (`schema_index` + `value_index`), `sentence-transformers` (`BAAI/bge-small-en-v1.5`) |
| **Query & Graph Engine** | DuckDB (with `sqlite` read-only attachment), `sqlglot` (AST validation & column qualification), NetworkX, Pandas, OpenPyXL |
| **Tracking Database** | Neon Serverless Postgres (`psycopg`) with automatic local SQLite fallback |

---

## Hosting Architecture

| **Component** | **Target Host** | **Notes** |
|---|---|---|
| **Frontend UI** | **Vercel** | Static Vite build (`frontend/dist`) connecting to Modal via `VITE_API_BASE` or [`frontend/vercel.json`](frontend/vercel.json) |
| **User & Activity DB** | **Neon Postgres** | Stores `sqlmind_users` & `sqlmind_activity` via `DATABASE_URL` |
| **Vector Store** | **Qdrant Cloud** | Persistent 1 GB free cluster storing `schema_index` & `value_index` (`QDRANT_URL`, `QDRANT_API_KEY`) |
| **Backend API & Engine** | **Modal** (`modal.com`, Free $30/mo) | Serverless FastAPI (`backend/modal_app.py`), DuckDB/SQLite + `BAAI/bge-small-en-v1.5` (2 GB RAM) + persistent `modal.Volume` |

*(See [`ref.md`](ref.md) for the complete architecture & step-by-step Modal + Neon + Qdrant + Vercel deployment guide, and [`dev_ref.md`](dev_ref.md) for interview & engineering deep-dives.)*

---

## Local Setup & Run Steps

### 1. Prerequisites
- Python **3.11+**
- Node.js **18+** & `npm`

### 2. Install Dependencies

```bash
pip install -r requirements.txt
cd frontend
npm install
cd ..
```

### 3. Configure `.env`

Create a `.env` file in the repository root:

```dotenv
# LLM Endpoint (Gemini OpenAI-compatible / OpenAI / OpenRouter / local)
LLM_API_KEY=your_api_key_here
LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
LLM_MODEL=gemini-3.5-flash-lite
LLM_TEMPERATURE=0.2
LLM_TIMEOUT=60

# Local Embeddings
EMBEDDING_MODEL=BAAI/bge-small-en-v1.5

# Tracking DB (Optional locally; required for Neon Postgres)
# DATABASE_URL=postgresql://user:password@ep-xxxx.neon.tech/neondb?sslmode=require

# Local Storage Paths
QDRANT_PATH=./data/qdrant
UPLOADS_DIR=./data/uploads
FK_GRAPH_PATH=./data/fk_graphs.json
LLM_LOGS_DIR=./logs
```

### 4. Index Sample Databases *(Optional)*

```bash
python -m backend.indexer
```

### 5. Run Backend & Frontend

Terminal 1 — **FastAPI Backend**:

```bash
uvicorn backend.main:app --host 127.0.0.1 --port 8001
```

Terminal 2 — **React Frontend**:

```powershell
cd frontend
$env:VITE_API_TARGET="http://127.0.0.1:8001"
npm run dev
```

Open **`http://127.0.0.1:5173`** in your browser.
