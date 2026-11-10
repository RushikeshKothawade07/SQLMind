# SQLMind — System Architecture & Application Reference (`ref.md`)

> **One-stop technical reference** covering every backend stage, frontend component, API contract, logging path, visualization rule, and deployment blueprint in **SQLMind** (*"Your Data. Your Questions. Instant SQL."*).

---

## 1. End-to-End Architecture

```mermaid
flowchart TD
    Visitor[User Browser React + Tailwind SPA] -->|1. Name + Email Welcome Modal| SESS[POST /api/session]
    SESS --> STORE[(Neon Postgres or Local SQLite\nsqlmind_users + sqlmind_activity)]

    Visitor -->|2. Upload .csv / .xlsx / .sqlite / .db| UP[POST /api/upload]
    UP -->|with log_user_context| ING[backend/indexer.py]
    ING -->|.csv/.xlsx -> snake_case| DUCKDB[(data/uploads/db_id.duckdb)]
    ING -->|.sqlite/.db| UP_SQL[(data/uploads/db_id.sqlite)]
    ING -->|Schema + 2..500 Categorical Values| QDRANT[(Qdrant Local\nschema_index + value_index)]
    ING -->|Explicit + Inferred >75% FKs + 5 Suggested Qs| FKG[(data/fk_graphs.json)]
    ING -->|1 LLM Enrichment Call| LOGS[(logs/YYYY-MM-DD/*.md)]

    Visitor -->|3. Ask Natural Language Question| QAPI[POST /api/query]
    QAPI -->|run_in_threadpool| LG[LangGraph 5-Node Pipeline\nbackend/pipeline.py]

    subgraph PIPELINE [5-Node LangGraph Execution Pipeline]
      N1[1. schema_linker\nQdrant Value + Schema RAG\nNetworkX cutoff=2 max 10] --> N2[2. sql_generator\n3 Parallel Strategies\nThreadPoolExecutor]
      N2 --> N3[3. ast_guardrail\nsqlglot DuckDB AST\nbuild_scope + qualify]
      N3 --> N4[4. execution_repair\nRead-Only + 5s Timer Interrupt\nMax 2 Targeted Repairs]
      N4 --> N5[5. consensus_selector\nCanonical Row/Order Clustering\nMajority Vote Winner]
    end

    N1 <--> QDRANT
    N1 <--> FKG
    N2 <-->|Prompt Logs with User Name/Email| LOGS
    N4 <-->|Read-Only Execution| DUCKDB
    N4 <-->|Read-Only ATTACH TYPE sqlite| UP_SQL
    N4 <-->|Repair Prompt Logs| LOGS

    QAPI -->|Save Query Event| STORE
    QAPI -->|Save Metrics Snapshot| JSONL[(logs/YYYY-MM-DD/query_metrics.jsonl)]
    QAPI -->|SQL + Result Rows + Trace Telemetry| Visitor
    Visitor -->|Zero-Latency Client Intelligence| CHART[AutoChart 8-Mode SVG Plotter\nSqlAndChart.jsx]
```

---

## 2. User Journey & Frontend Workflow (`frontend/src/App.jsx`)

1. **Welcome Gate (Zero-Authentication Visitor Capture)**:
   - On first page load without saved visitor metadata (`localStorage` key `sqlmind_visitor_v1`), a welcome modal prompts for **Name** and **Email** (no password/OAuth).
   - Submits `POST /api/session` -> upserts `sqlmind_users` and inserts a `session` event into `sqlmind_activity`.
   - Navbar displays `<SqlMindLogo />`, **"Hey {Name}"** badge (clickable to switch user), and an optional **"How Indexing Works"** modal trigger ([`INGESTION_STAGES`](file:///d:/text2sql/frontend/src/App.jsx#L49)).
2. **Data Hub (Always Accessible Above Query Input)**:
   - **Ingested DB Selector**: Switch between pre-loaded datasets or uploaded files (`source` badge, table count, FK count). Users can delete uploaded DBs via `DELETE /api/databases/{db_id}`.
   - **Drag-and-Drop Multi-Format Uploader**: Accepts `.csv` (multiple CSVs combined into one relational database), multi-sheet `.xlsx`, `.sqlite`, `.db`, `.sqlite3`. Displays real-time ingestion summary (tables, schema/value vector counts, discovered explicit/inferred FKs).
   - **Dataset Explorer, Schema Viewer & ER Diagram**:
     - Interactive [`ErSchemaDiagram`](file:///d:/text2sql/frontend/src/App.jsx#L351) rendering up to 12 tables with `PK` badges, `FK` badges, solid cyan explicit join lines, and dashed amber inferred join lines.
     - Clicking any table fetches live `SELECT * FROM <table> LIMIT 5` via `GET /api/databases/{db_id}/preview` and displays its columns + top 5 rows.
     - Dedicated **View Schema** button (in Dataset Details and the collapsed Active Dataset strip) opens a Schema Explorer modal with column types, `PK`/`FK` badges, semantic descriptions, sample values, join relationships, and copyable `CREATE TABLE` DDL.
   - **5 Suggested / Sample Question Cards**: One-click cards/chips that immediately populate and/or run analytical queries for the active database (defaulting to `bollywood_movies`).
3. **Query Command Bar & Latency Strip**:
   - Single clean query box (`Your Data. Your Questions. Instant SQL.` / `⌘/Ctrl + ↵` shortcut) + `Run Trace` button with live elapsed timer & estimated duration bar.
   - After execution, displays a clean **Latency Bar** (End-to-End ms + Retrieval / LLM / Execution split) alongside **`Inspect Backend Steps (5)`** (opening the 5-node pipeline modal with matched values, subgraph SVG, pruned DDL, 3 candidates + AST verdicts, repair diffs, and consensus clusters).
4. **Query & Visual Output**:
   - **Generated SQL Query** (syntax-highlighted [`SqlCodeBlock`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L85) + Copy button).
   - **Intelligent Plots** ([`AutoChart`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L1244)) with `Plot + Table` / `Plot` / `Table` toggle, **Axes** customization, and **SVG** / **CSV** exports.
   - **Result Data Grid** with instant client-side row filtering and clear diagnostic banners on 0-row returns or execution failures.

---

## 3. Deep Dive: Backend Subsystems

### 3.1 Multi-Format Ingestion & Indexing (`backend/indexer.py`)

All databases — whether uploaded CSVs, multi-sheet Excel workbooks, or SQLite `.sqlite`/`.db` files — run through a **unified analytical engine (DuckDB)**:

1. **Ingestion (`ingest_uploaded_files`)**:
   - `.sqlite` / `.sqlite3` / `.db`: Validates the 16-byte SQLite header (`b"SQLite format 3\x00"`), rejects empty DBs, and stores `data/uploads/{db_id}.{ext}`. Read queries later attach it zero-copy via `ATTACH '<path>' AS attached_db (TYPE sqlite, READ_ONLY)`.
   - `.xlsx` (`openpyxl` + `pandas.ExcelFile`) & `.csv` (`pandas.read_csv`): Normalizes workbook sheet names, file stems, and column names via `to_snake_case`, deduplicates collisions, coerces compatible types, and materializes permanent relational tables inside `data/uploads/{db_id}.duckdb`.
2. **Schema & Value Profiling (`introspect_database`)**:
   - Reads `SHOW TABLES`, `DESCRIBE`, row counts, and up to `SAMPLE_VALUES_PER_COL = 5` non-null values from at most `SAMPLE_SCAN_LIMIT = 10000` rows per table.
   - **Categorical Value Extraction (`_extract_categorical_values`)**: Filters string/text columns strictly to cardinality `2 <= count <= 500` (`MIN_CATEGORICAL_CARDINALITY = 2`, `MAX_CATEGORICAL_CARDINALITY = 500`, stopping scan with `LIMIT 501`) and string length `< 50` chars (`MAX_CATEGORICAL_STR_LEN = 50`). This indexes discriminative filter entities (`"Alameda"`, `"Charter"`, `"Paid"`) into Qdrant without embedding UUIDs, timestamps, or prose notes.
3. **Explicit & Implicit Foreign-Key Graph (`_extract_explicit_fks` + `_infer_implicit_fks`)**:
   - Extracts declared FKs (`PRAGMA foreign_key_list` for SQLite; `duckdb_constraints()` for DuckDB).
   - For table pairs lacking an explicit edge, `_is_candidate_join_pair` pairs integer-compatible or string-compatible key columns (blocking booleans, floats, and generic columns in `_GENERIC_COL_NAMES` like `status`, `date`, `type`, `amount`) where names match, end in `_id`, or follow `id <-> <singular_table>_id`.
   - Computes distinct value overlap across up to `FK_OVERLAP_SCAN_LIMIT = 50000` rows (`LIMIT 5000` distincts): creates an `inferred` NetworkX edge (`overlap_pct`) whenever `len(S1 & S2) / min(len(S1), len(S2)) > 0.75` (`FK_OVERLAP_THRESHOLD = 0.75`) and both columns have `>= 2` distinct values.
   - Persists the entire schema + edge topology + cached `suggested_questions` in `data/fk_graphs.json`.
4. **LLM Enrichment & Suggested Questions (`_enrich_schema_with_llm`)**:
   - Sends 1 structured JSON call (`stage: "indexer_schema_enrichment"`) per database containing table names, column names/types, existing comments, up to 3 sample values/col, and discovered join edges.
   - Returns:
     1. Concise `table_summary` and per-column descriptions (merged onto NetworkX nodes and Qdrant docs).
     2. **5 grounded analytical `suggested_questions`** cached directly on `graph.graph["suggested_questions"]` so the UI loads suggestions instantly with zero extra LLM calls. (For built-in benchmark datasets in `dev.json`, [`_load_sample_questions_by_db`](file:///d:/text2sql/backend/main.py#L74) supplies benchmark questions instead.)
5. **Embedding Model & Scoped Qdrant Indexing (`BAAI/bge-small-en-v1.5`)**:
   - Loaded once per process via `@lru_cache(maxsize=2)` in [`get_embedder`](file:///d:/text2sql/backend/indexer.py#L54) (`SentenceTransformer("BAAI/bge-small-en-v1.5")`), a lightweight BERT-architecture contrastive bi-encoder producing **384-dimensional** L2-normalized vectors (`max_seq_length = 512`) with **Cosine** similarity in Qdrant (`normalize_embeddings=True`, `EMBED_BATCH_SIZE = 128`).
   - Why this model: small memory/CPU footprint (~33M params), strong English retrieval quality, zero external embedding API cost, and fast CPU encoding of both schema metadata (`schema_index`) and short categorical literals (`value_index`).
   - Uses deterministic `uuid.uuid5(uuid.NAMESPACE_DNS, ...)` point IDs and attaches `"db_id"` in every payload so multi-tenant queries filter safely over shared `schema_index` and `value_index` collections.
   - Re-uses the process-wide `qdrant_session()` (`threading.RLock`) during `/api/upload` to prevent Qdrant local-disk `.lock` contention, then forces `get_fk_graphs(force_reload=True)`.

---

### 3.2 Five-Node LangGraph Pipeline (`backend/pipeline.py`)

Compiled once into `pipeline_app = build_pipeline()` (`StateGraph` over `PipelineState`):

#### Node 1: `schema_linker`
1. **Phrase Extraction (`_extract_value_query_phrases`)**: Extracts quoted strings, capitalized phrases, numeric tokens, and 1..3-word n-grams (stripping `_STOPWORDS`).
2. **Value Linking (`value_index`)**: Embeds phrases, queries Qdrant filtered by `db_id`, keeps hits with cosine score `>= 0.78` **or** exact case-insensitive substring match (boosted to `0.99`), keeping top 12 entity matches (`"Table.Column = 'Value'"`).
3. **Schema Linking (`schema_index`)**: Queries top 18 column/table docs. Selects seed tables combining all value-matched tables + top schema hits (`schema_added < 2` or `score >= max(0.58, top_schema_score - 0.10)` up to 3 schema seeds).
4. **Bounded Graph Traversal**: For pairs of seed tables, computes `nx.single_source_shortest_path(G, src, cutoff=2)` (`SHORTEST_PATH_CUTOFF = 2`), adding bridging join tables only while `len(linked_set) <= MAX_PRUNED_TABLES` (`10`).
5. **DDL Pruning & Token Savings**: Formats `pruned_ddl` vs `full_ddl`, counts exact tokens using `tiktoken` (`cl100k_base`), and computes `token_reduction_pct = round(((full_tokens - pruned_tokens) / full_tokens) * 100.0, 2)`. Because `sql_generator` calls the LLM 3 times in parallel (plus up to 2 repairs per candidate), every token pruned from DDL saves `3x–9x` downstream LLM input tokens (up to ~76–92% observed on multi-table DBs like `chinook_sqlite`) while removing distracting irrelevant tables.

#### Node 2: `sql_generator`
- Fires **3 parallel LLM calls** via `ThreadPoolExecutor(max_workers=3)` using 3 structurally distinct prompting strategies (`_STRATEGIES`):
  1. `cte_first`: Modular CTE decomposition (`WITH ... AS (...)`).
  2. `subquery_first`: Nested subqueries / derived tables / `IN` filters.
  3. `direct_join`: Concise single-block `INNER/LEFT JOIN` + inline `CASE` / `GROUP BY`.
- Wraps each worker submission with `contextvars.copy_context().run(...)` so user name/email logging propagates cleanly into every thread.

#### Node 3: `ast_guardrail`
Deterministic multi-layer security & semantic verification via `validate_sql_ast` (`sqlglot.parse(..., read="duckdb")`):
1. **Single Statement**: Rejects empty or multi-statement (`; DROP ...`) SQL.
2. **Read-Only Root & AST Walk**: Requires root node in `(Select, Union, Intersect, Except, Subquery)` and walks every child AST node rejecting `_FORBIDDEN_AST_NODES` (`Drop`, `Delete`, `Update`, `Insert`, `Alter`, `Attach`, `Detach`, `Copy`, `Create`, `Command`, `Pragma`, `Merge`, `Set`, `Commit`, `Rollback`, `Transaction`, `LoadData`).
3. **Scope & Table Catalog Check**: Calls `sqlglot.optimizer.scope.build_scope` to separate CTE aliases from physical `exp.Table` nodes, rejecting any table outside `pruned_schema_map` or prefixed with unauthorized catalogs (`db != "attached_db"`).
4. **Column Qualification**: Runs `sqlglot.optimizer.qualify(..., dialect="duckdb", validate_qualify_columns=True)` to catch hallucinated columns before touching any database file.

#### Node 4: `execution_repair`
Executes all AST-approved candidates in parallel (`ThreadPoolExecutor(max_workers=3)`):
1. **Sandboxed Execution (`execute_readonly_duckdb`)**:
   - Opens read-only connection, spawns a daemon `threading.Timer(settings.query_timeout_seconds, con.interrupt)` (default `5.0s`), caps returned rows at `MAX_RESULT_ROWS = 2000` (and UI telemetry at `MAX_UI_ROWS = 200`).
   - Serializes values safely (`Decimal -> float`, `date/datetime -> ISO`, `bytes -> hex/str`).
2. **Targeted Self-Repair Loop (max `settings.max_repair_retries = 2` per candidate)**:
   - Triggers LLM debugging (`_repair_candidate_sql`) **only** when:
     - DuckDB raises an execution/timeout error, **OR**
     - `row_count == 0` **AND** `_has_string_literal_in_where(sql)` is `True` (AST inspection finding `exp.Where` with `lit.is_string`). *Numeric threshold queries returning 0 rows are NOT repaired, avoiding fabricated rows.*
   - Re-audits every repaired query with `validate_sql_ast` before re-executing and records unified SQL diffs (`unified_diff`).

#### Node 5: `consensus_selector`
1. Prioritizes candidates with `status == "success"` and `row_count > 0` (falls back to `zero_rows` only if all failed).
2. Canonicalizes result cells (`_canonical_cell`: floats rounded to `6` decimal places, `NULL` normalized, stripped strings).
3. Checks `_has_top_level_order_by(sql)`: preserves row order when `ORDER BY` is present; otherwise sorts both cells within each row and rows across the result set so semantically equivalent queries with reordered columns/rows cluster identically.
4. Selects the largest consensus cluster (`vote_count`), breaking ties by un-repaired candidates (`retries_used == 0`).

---

### 3.3 Intelligent Client-Side Visualization (`frontend/src/components/SqlAndChart.jsx`)

Zero extra LLM latency — runs deterministically on `(columns, rows, question)`:

- **Column Profiler ([`profileColumns`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L243))**: Parses formatted numeric strings ([`toFiniteNumber`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L166)), separates `id`/`code`/`zip` integers from analytical metrics, recognizes dates/years/months/quarters (`parseTemporalSortKey`), and flags rate/average/percentage columns (`isRateLike`).
- **Question Intent ([`inferQuestionIntent`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L290))**: Detects `share`/`proportion`, `trend`/`over time`, `correlation`/`vs`, `top`/`ranking`, and `distribution` intent.
- **2D Auto-Pivoting ([`detectPivotOption`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L301))**: Detects `(x_dim, series_dim, metric)` shapes (`2 <= series_dim <= 6`, `>= 85%` unique `(x, series)` cells, preferring temporal X-axis) and pivots into multi-line or grouped bar series automatically.
- **8 Adaptive Views**:
  1. `kpi` (`rows.length === 1` with numeric metric) — Hero KPI cards + context badges
  2. `histogram` (`1` numeric column, `>= 6` rows) — Sturges-binned bar chart + Min/Median/Mean/Max
  3. `scatter` (2+ numeric cols + correlation intent or unique observations) — Numeric axes + OLS regression line + Pearson `r`
  4. `line` (temporal dimension / trend intent) — Area gradient fill, chronological sort, optional multi-line + `Avg` line
  5. `donut` (`2..7` non-negative categories, share intent or non-rate counts) — Slice `% share`, center readout, top-6 + `Other` grouping
  6. `grouped_bar` (2–3 metrics or pivoted series, `<= 20` rows) — Clustered side-by-side series bars
  7. `hbar` (`> 8` rows, long labels `> 14` chars, or rankings) — Dynamic left margin + multi-series support + `%` share on hover
  8. `bar` (compact categories) — Dynamic rotated tick layout + `1/2/5` rounded axis steps ([`niceAxisBounds`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L216)) + Top-20 default cap on `> 20`-row queries
- Interactive **Axes / Sort / Limit / Avg Line** controls + **SVG export**.

---

### 3.4 Multi-Layer Audit Logging & Neon Tracking (`backend/config.py` & `backend/activity_store.py`)

1. **LLM Call Audit Files (`logs/YYYY-MM-DD/<ts>_<seq>_<stage>_<db_id>.md`)**:
   - [`chat_completion`](file:///d:/text2sql/backend/config.py#L273) writes a pending log before calling the LLM API and updates it in `finally` with status, retry attempts, latency, token usage, full system/user messages, raw response, and **`User Name` + `User Email`**.
   - [`log_user_context`](file:///d:/text2sql/backend/config.py#L154) (`ContextVar`) + `contextvars.copy_context().run` guarantees parallel worker threads preserve visitor identity.
2. **Structured Query Telemetry (`logs/YYYY-MM-DD/query_metrics.jsonl`)**:
   - [`record_query_metrics_log`](file:///d:/text2sql/backend/config.py#L360) appends JSON lines containing `timestamp`, `user_name`, `user_email`, `db_id`, `question`, `final_sql`, `row_count`, `consensus_ratio`, KPI summary, and per-node durations.
3. **Persistent Database Tracking (`backend/activity_store.py`)**:
   - Uses **Neon / Vercel Postgres** via `psycopg` when `DATABASE_URL` (or `POSTGRES_URL` / `POSTGRES_PRISMA_URL`) is set, or automatic local SQLite (`data/activity.sqlite`) otherwise.
   - Tables auto-created via `init_activity_store()`:
     - `sqlmind_users`: `(id, name, email UNIQUE, first_seen_at, last_seen_at)`
     - `sqlmind_activity`: `(id, created_at, user_name, user_email, event_type ['session'|'upload'|'delete'|'query'], db_id, question, evidence, generated_sql, row_count, status, error_message, latency_ms, details_json)`
   - *Important Deployment Note*: `sqlmind_users` and `sqlmind_activity` persist in **Neon Postgres**, while `logs/YYYY-MM-DD/*.md` and `query_metrics.jsonl` write to local disk (persistent on a VM/container volume, ephemeral on serverless hosts unless stored in DB/object storage).

---

## 4. API & CLI Reference

### FastAPI Endpoints (`backend/main.py`)

| Method & Path | Purpose |
|---|---|
| `GET /api/health` | Health check returning status & active model |
| `POST /api/session` | Validate email, upsert `sqlmind_users`, log `session` event |
| `GET /api/activity?limit=50` | Inspect active backend (`postgres` / `sqlite`), visitor count, and latest events |
| `GET /api/databases` | List indexed/discovered DBs, schema previews, FK edges, and 5 sample/suggested queries |
| `GET /api/databases/{db_id}/preview?table=...&limit=5` | Execute read-only `LIMIT N` preview (capped `1..20`) for ER Table Head preview |
| `POST /api/upload` | Ingest `.csv`/`.xlsx`/`.sqlite`/`.db`, index vectors + FK graph, enrich schema, record `upload` event |
| `DELETE /api/databases/{db_id}` | Delete uploaded DB file, Qdrant vectors (by `db_id`), and `fk_graphs.json` entry; log `delete` event |
| `POST /api/query` | Run 5-node LangGraph pipeline, write audit/metrics logs, save `query` event, return SQL + result + trace |
| `GET /api/benchmark-results` | Serve `data/benchmark_results.json` if present (hidden in UI unless generated) |

### CLI Commands

```bash
# Index all discovered databases (uses LLM enrichment + BAAI/bge-small-en-v1.5)
python -m backend.indexer

# Index specific databases
python -m backend.indexer --db california_schools formula_1

# Run benchmark comparison (Naive Full-Schema vs. 5-Node LangGraph Pipeline)
python -m backend.benchmark -n 20 --db california_schools financial formula_1
```

---

## 5. Production Deployment Guide (Modal + Neon + Qdrant Cloud + Vercel)

Because the Python backend uses `sentence-transformers` (PyTorch), `duckdb`, and `qdrant-client` (which exceed Vercel's 250 MB serverless bundle limit and need >512 MB RAM), the cleanest **$0/month (no credit card required)** production architecture is:

1. **Neon Serverless Postgres (`neon.tech`)**: Hosts `sqlmind_users` and `sqlmind_activity` (`DATABASE_URL`).
2. **Qdrant Cloud (`cloud.qdrant.io`, Free 1 GB)**: Hosts persistent `schema_index` and `value_index` vector collections (`QDRANT_URL`, `QDRANT_API_KEY`).
3. **Modal (`modal.com`, Free $30/mo Starter Credits)**: Hosts [`backend/modal_app.py`](file:///d:/text2sql/backend/modal_app.py) (`@modal.asgi_app()` wrapping `backend.main:app`, 2 GB RAM, scale-to-zero `min_containers=0`, persistent `modal.Volume` `sqlmind-data` mounted at `/app/data`).
4. **Vercel (`vercel.com`)**: Serves `frontend/` (`npm run build` -> `dist`) calling Modal cleanly via `VITE_API_BASE` (or [`frontend/vercel.json`](file:///d:/text2sql/frontend/vercel.json)).

### Step-by-Step Deployment

1. **Neon Postgres Setup**:
   - Create a project on `neon.tech` and copy `postgresql://...?sslmode=require`.
   - Zero manual migrations needed: [`init_activity_store`](file:///d:/text2sql/backend/activity_store.py#L79) creates `sqlmind_users` and `sqlmind_activity` automatically at startup.
2. **Qdrant Cloud Setup**:
   - Create a free 1 GB cluster on `cloud.qdrant.io` and copy `QDRANT_URL` + `QDRANT_API_KEY`.
   - Collections and `"db_id"` keyword payload indexes are created automatically via [`_ensure_collection`](file:///d:/text2sql/backend/indexer.py#L712-L729).
3. **Modal Backend Deployment**:
   - Install Modal CLI and authenticate (GitHub sign-in, no credit card):
     ```bash
     pip install modal
     modal setup
     ```
   - Create the Modal Secret `sqlmind-secrets`:
     ```bash
     modal secret create sqlmind-secrets \
       LLM_API_KEY="<your-gemini-api-key>" \
       DATABASE_URL="<your-neon-postgres-url>" \
       QDRANT_URL="<your-qdrant-cloud-url>" \
       QDRANT_API_KEY="<your-qdrant-api-key>"
     ```
   - Deploy from repo root:
     ```bash
     modal deploy backend/modal_app.py
     ```
   - Modal prints your live backend URL (e.g., `https://<workspace>--sqlmind-api-fastapi-app.modal.run`). On first boot, [`run_bootstrap`](file:///d:/text2sql/backend/bootstrap.py) seeds the starter DBs (`bollywood_movies`, `bollywood_full_github`, `student_club`, `superhero`) into `/app/data`, indexes them, and commits the `sqlmind-data` volume; any future `/api/upload` or `DELETE` commits `data_volume` automatically.
   - Verify `https://<workspace>--sqlmind-api-fastapi-app.modal.run/api/health` and `/api/activity`.
4. **Vercel Frontend Deployment**:
   - Push to GitHub ([`.gitignore`](file:///d:/text2sql/.gitignore) excludes `.env`, `logs/`, `node_modules/`, `data/qdrant/`, and >100 MB BIRD SQLite files cleanly).
   - Import repo in Vercel with **Root Directory: `frontend`**, Framework **Vite**, Build `npm run build`, Output `dist`.
   - Set Vercel Environment Variable `VITE_API_BASE=https://<workspace>--sqlmind-api-fastapi-app.modal.run` (recommended over Vercel rewrites so longer SQL generation + repair queries never hit Vercel Hobby proxy timeouts), then deploy.
