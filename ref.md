# SQLMind — System Architecture, Design Decisions & Deployment Reference (`ref.md`)

> **One-stop end-to-end technical reference** covering system architecture, design decisions & trade-offs, backend RAG/LangGraph pipeline internals, frontend UX & visualization rules, API/env contracts, and the exact **Vercel + Modal + Qdrant Cloud + Neon** production deployment playbook for **SQLMind** (*"Your Data. Your Questions. Instant SQL."*).

- **Live Frontend (Vercel):** `https://sql-mind-ecru.vercel.app/`
- **Live Backend API (Modal):** `https://rushikeshsk2105--sqlmind-api-fastapi-app.modal.run`

---

## 1. End-to-End Architecture & Cloud Topology

```mermaid
flowchart TD
    Visitor[User Browser React 18 + Tailwind SPA\nVercel: sql-mind-ecru.vercel.app] -->|VITE_API_BASE HTTPS| MODAL[Modal Serverless ASGI Container\nrushikeshsk2105--sqlmind-api-fastapi-app.modal.run\n2 GiB RAM, min=0, max=1, BAAI/bge-small-en-v1.5]

    MODAL -->|Cold-Start Seed & Index| BOOT[backend/bootstrap.py\n/app/starter_data -> /app/data]
    MODAL <-->|Persistent Disk + Middleware Commit| VOL[(Modal Volume: sqlmind-data\nuploads/, bird/, fk_graphs.json, logs/)]

    Visitor -->|1. Name + Email Welcome Modal| SESS[POST /api/session]
    SESS --> STORE[(Neon Serverless Postgres\nsqlmind_users + sqlmind_activity\nLocal fallback: data/activity.sqlite)]

    Visitor -->|2. Upload .csv / .xlsx / .sqlite / .db| UP[POST /api/upload]
    UP -->|with log_user_context| ING[backend/indexer.py]
    ING -->|.csv/.xlsx -> snake_case| DUCKDB[(data/uploads/db_id.duckdb)]
    ING -->|.sqlite/.db| UP_SQL[(data/uploads/db_id.sqlite)]
    ING -->|Schema + 2..500 Categorical Values| QDRANT[(Qdrant Cloud or Local Qdrant\nschema_index + value_index\nFiltered by db_id KEYWORD index)]
    ING -->|Explicit + Inferred >75% FKs + 5 Suggested Qs| VOL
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
    N1 <--> VOL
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

## 2. User Journey & Frontend Architecture (`frontend/src/App.jsx`)

1. **Welcome Gate (Zero-Authentication Visitor Capture)**:
   - On initial load without saved visitor metadata (`localStorage` key `sqlmind_visitor`), a modal prompts for **Name** and **Email**.
   - Calls `POST /api/session` via [`apiUrl`](file:///d:/text2sql/frontend/src/App.jsx#L40) (`VITE_API_BASE` in production, relative `/api/*` via [`vite.config.js`](file:///d:/text2sql/frontend/vite.config.js) locally) -> upserts `sqlmind_users` and records a `session` event in `sqlmind_activity`.
   - Top bar displays `<SqlMindLogo />`, **"Hey {Name}"** badge (clickable to switch user), and a **"How Indexing Works"** modal ([`INGESTION_STAGES`](file:///d:/text2sql/frontend/src/App.jsx#L50)).
2. **Data Hub & Default Dataset (`bollywood_movies`)**:
   - [`fetchDatabases`](file:///d:/text2sql/frontend/src/App.jsx#L896) selects `bollywood_movies` (fallback `bollywood_full_github`) by default and syncs `sourceScope` (`Ingested DB` vs `Uploads`) on initial load.
   - **Drag-and-Drop Multi-Format Uploader**: Accepts `.csv` (multiple CSVs combined into one relational database), multi-sheet `.xlsx`, `.sqlite`, `.db`, and `.sqlite3`. Displays ingestion stats (tables, schema/value vector counts, explicit vs. inferred FK edges) and supports deleting uploaded DBs (`DELETE /api/databases/{db_id}`).
   - **Dataset Explorer, Schema Viewer & ER Diagram**:
     - Interactive [`ErSchemaDiagram`](file:///d:/text2sql/frontend/src/App.jsx#L381) rendering up to 12 tables with `PK`/`FK` badges, solid cyan explicit join edges, and dashed amber inferred join edges.
     - Clicking any table fetches live `SELECT * FROM <table> LIMIT 5` via `GET /api/databases/{db_id}/preview`.
     - Dedicated **View Schema** button (in both **Selected Dataset Details** and the collapsed **Active Dataset** strip) opens the **Schema Explorer Modal** ([`formatTableDdl`](file:///d:/text2sql/frontend/src/App.jsx#L83)) with searchable columns, SQL types, `PK`/`FK` badges, semantic descriptions, sample values, detected join paths, and one-click `CREATE TABLE` DDL copy (`CopySqlButton` / `SqlCodeBlock`).
   - **5 Suggested / Sample Question Cards & Command Bar Chips**: `slice(0, 5)` cards and quick chips execute or populate grounded analytical queries cleanly.
3. **Query Command Bar, State Reset & Latency Strip**:
   - Running a new query resets prior `traceData`, `rowFilter`, and `pipelineInspectorOpen` cleanly so stale plots/results never linger while the next query runs.
   - Displays a live elapsed progress bar (`estimatedQuerySec`), **Latency Bar** (`total_latency_ms` + Retrieval / LLM / Execution split), and **`Inspect Backend Steps (5)`** modal showing matched values, NetworkX subgraph, pruned vs. full DDL token savings, all 3 parallel candidates, AST verdicts, repair diffs, and consensus clusters.
4. **Query & Visual Output**:
   - Syntax-highlighted [`SqlCodeBlock`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L85) + [`AutoChart`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L1244) (`Plot + Table` / `Plot` / `Table` toggle, interactive Axes/Sort/Limit/Avg Line controls, SVG & CSV exports) + filterable data grid.

---

## 3. Deep Dive: Backend Subsystems

### 3.1 Multi-Format Ingestion & Indexing (`backend/indexer.py`)

1. **Unified Analytical Engine (`ingest_uploaded_files`)**:
   - `.sqlite` / `.sqlite3` / `.db`: Validates the 16-byte SQLite header (`b"SQLite format 3\x00"`), rejects empty DBs, stores `uploads/{db_id}.{ext}`, and queries zero-copy via DuckDB `ATTACH '<path>' AS attached_db (TYPE sqlite, READ_ONLY)`.
   - `.xlsx` (`openpyxl` + `pandas.ExcelFile`) & `.csv` (multi-encoding fallback `utf-8`, `utf-8-sig`, `latin1`): Normalizes sheet/file/column names with [`to_snake_case`](file:///d:/text2sql/backend/indexer.py#L43), deduplicates column collisions (`col_2`), and materializes tables inside `uploads/{db_id}.duckdb`.
2. **Schema & Value Profiling (`introspect_database`)**:
   - Collects column names, types, row counts, and up to `SAMPLE_VALUES_PER_COL = 5` non-null samples across at most `SAMPLE_SCAN_LIMIT = 10000` rows per table.
   - **Categorical Value Extraction ([`_extract_categorical_values`](file:///d:/text2sql/backend/indexer.py#L206))**: Indexes string values strictly when distinct cardinality is `2 <= count <= 500` (`LIMIT 501` early stop) and string length `< 50` chars, indexing discriminative filter entities (`"Shah Rukh Khan"`, `"Charter"`, `"Paid"`) while blocking UUIDs, timestamps, URLs, and long overviews.
3. **Explicit & Implicit Foreign-Key Graph ([`_extract_explicit_fks`](file:///d:/text2sql/backend/indexer.py#L239) + [`_infer_implicit_fks`](file:///d:/text2sql/backend/indexer.py#L317))**:
   - Reads declared FKs (`PRAGMA foreign_key_list` for SQLite; `duckdb_constraints()` for DuckDB).
   - For table pairs lacking an explicit edge, [`_is_candidate_join_pair`](file:///d:/text2sql/backend/indexer.py#L297) pairs type-compatible keys (int-with-int or text-with-text; blocking floats, booleans, and `_GENERIC_COL_NAMES` like `status`, `date`, `type`, `amount`) where column names match, end in `_id`, or match `id <-> <singular_table>_id`.
   - Computes distinct overlap across up to `FK_OVERLAP_SCAN_LIMIT = 50000` rows (`LIMIT 5000` distincts): creates an `inferred` NetworkX edge whenever `len(S1 & S2) / min(len(S1), len(S2)) > 0.75` and both columns have `>= 2` distinct values. Persists graph + metadata + cached `suggested_questions` into `fk_graphs.json`.
4. **LLM Enrichment & 5 Suggested Questions ([`_enrich_schema_with_llm`](file:///d:/text2sql/backend/indexer.py#L385))**:
   - Makes 1 structured JSON call per indexed database (`stage: "indexer_schema_enrichment"`) passing compact schemas, up to 3 samples/col, and join edges; returns `table_summary`, per-column descriptions, and **5 grounded analytical `suggested_questions`** cached in `fk_graphs.json` (benchmark datasets with entries in `dev.json` merge sample questions via [`_load_sample_questions_by_db`](file:///d:/text2sql/backend/main.py#L74)).
5. **Embeddings & Dual-Mode Qdrant Client (`BAAI/bge-small-en-v1.5` + [`create_qdrant_client`](file:///d:/text2sql/backend/indexer.py#L889))**:
   - [`get_embedder`](file:///d:/text2sql/backend/indexer.py#L54) caches `SentenceTransformer("BAAI/bge-small-en-v1.5")` (`~33M` params, **384-dim** unit L2 vectors, `512` max tokens, Cosine similarity, `EMBED_BATCH_SIZE = 128`).
   - [`create_qdrant_client`](file:///d:/text2sql/backend/indexer.py#L889) connects to **Qdrant Cloud** (`QdrantClient(url=settings.qdrant_url, api_key=settings.qdrant_api_key)`) when `QDRANT_URL` is configured, or falls back seamlessly to embedded local storage (`QdrantClient(path=str(settings.qdrant_path))`).
   - [`_ensure_collection`](file:///d:/text2sql/backend/indexer.py#L712) automatically creates a **`PayloadSchemaType.KEYWORD` index on `"db_id"`** whenever `QDRANT_URL` is active, preventing Qdrant Server HTTP 400 errors on filtered deletes/queries.

### 3.2 Five-Node LangGraph Pipeline (`backend/pipeline.py`)

Compiled once into `pipeline_app = build_pipeline()` ([`build_pipeline`](file:///d:/text2sql/backend/pipeline.py#L1297)):

1. **`schema_linker` ([L465](file:///d:/text2sql/backend/pipeline.py#L465))**:
   - [`_extract_value_query_phrases`](file:///d:/text2sql/backend/pipeline.py#L159) extracts quoted strings, capitalized spans, numbers, and 1..3-word n-grams.
   - Queries `value_index` (cosine `>= 0.78` or case-insensitive exact substring match boosted to `0.99`, top 12 hits) and `schema_index` (top 18 docs; top schema seeds `>= max(0.58, top - 0.10)`).
   - Expands join paths using bounded NetworkX `nx.single_source_shortest_path(G, src, cutoff=2)` capped at `MAX_PRUNED_TABLES = 10`.
   - Formats `pruned_ddl` vs `full_ddl`, counting `tiktoken` (`cl100k_base`) tokens: removing irrelevant tables cuts DDL tokens by up to **76.2%–92.3%** (`3x–9x` compounding LLM input token savings across parallel generators + repair calls).
2. **`sql_generator` ([L694](file:///d:/text2sql/backend/pipeline.py#L694))**:
   - Launches **3 parallel LLM calls** via `ThreadPoolExecutor(max_workers=3)` across 3 architectural patterns (`cte_first`, `subquery_first`, `direct_join`), copying Python `ContextVar` state with `contextvars.copy_context().run(...)` so per-thread prompt logs record visitor identity cleanly.
3. **`ast_guardrail` ([L826](file:///d:/text2sql/backend/pipeline.py#L826))**:
   - [`validate_sql_ast`](file:///d:/text2sql/backend/pipeline.py#L186) parses with `sqlglot(..., read="duckdb")`: enforces single statement, read-only root (`Select`/`Union`/`Intersect`/`Except`/`Subquery`), zero forbidden AST mutations (`Drop`/`Delete`/`Insert`/`Update`/`Alter`/`Attach`/`Create`/`Pragma`/`Copy`, etc.), `build_scope` catalog/table membership check against `pruned_schema_map`, and `sqlglot.optimizer.qualify(..., validate_qualify_columns=True)`.
4. **`execution_repair` ([L947](file:///d:/text2sql/backend/pipeline.py#L947))**:
   - [`execute_readonly_duckdb`](file:///d:/text2sql/backend/pipeline.py#L335) runs AST-approved candidates in parallel on read-only connections with a daemon `threading.Timer(5.0, con.interrupt)` timeout and `MAX_RESULT_ROWS = 2000` (`MAX_UI_ROWS = 200` for UI telemetry).
   - Targeted LLM self-repair (`max_repair_retries = 2`) fires **only** on runtime/timeout errors OR `row_count == 0` paired with a string literal in `WHERE` ([`_has_string_literal_in_where`](file:///d:/text2sql/backend/pipeline.py#L305)), then re-audits via `validate_sql_ast` and records unified SQL diffs ([`_build_sql_diff`](file:///d:/text2sql/backend/pipeline.py#L933)).
5. **`consensus_selector` ([L1206](file:///d:/text2sql/backend/pipeline.py#L1206))**:
   - Clusters execution results by canonicalized normalized signatures ([`_canonical_cell`](file:///d:/text2sql/backend/pipeline.py#L1181) rounds floats to `6` decimals; [`_has_top_level_order_by`](file:///d:/text2sql/backend/pipeline.py#L317) decides whether row order is significant vs canonical multiset sorting). Picks the largest consensus cluster, preferring un-repaired (`retries_used == 0`) candidates on ties.

### 3.3 Intelligent Client-Side Visualization (`frontend/src/components/SqlAndChart.jsx`)

Zero extra LLM latency — [`detectChartConfig`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L332) deterministically inspects `(columns, rows, question)`:
- [`profileColumns`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L243) filters ID/code integers, parses formatted numeric strings ([`toFiniteNumber`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L166)), detects temporal sort keys (`parseTemporalSortKey`), and flags rates/averages (`isRateLike`) so averages never render as percentage Donuts.
- [`inferQuestionIntent`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L290) + [`detectPivotOption`](file:///d:/text2sql/frontend/src/components/SqlAndChart.jsx#L301) routes across **8 views**: `kpi`, `histogram` (Sturges binning), `scatter` (OLS regression + Pearson `r`), `line` (area fill + optional `Avg`), `donut` (`2..7` positive sums), `grouped_bar` (clustered/pivoted series), `hbar` (long labels/rankings), and `bar` (`1/2/5` nice ticks + Top-20 default cap on `> 20`-row queries).

### 3.4 Multi-Layer Audit Logging & Neon Persistence (`backend/config.py` & `backend/activity_store.py`)

1. **Per-LLM Call Markdown Logs (`logs/YYYY-MM-DD/<ts>_<seq>_<stage>_<db_id>.md`)**: [`chat_completion`](file:///d:/text2sql/backend/config.py#L271) writes a pending audit file before calling the LLM and updates it in `finally` with token usage, latency, full prompt/response, and **`User Name` + `User Email`** propagated via [`log_user_context`](file:///d:/text2sql/backend/config.py#L158).
2. **Query Metrics JSONL (`logs/YYYY-MM-DD/query_metrics.jsonl`)**: [`record_query_metrics_log`](file:///d:/text2sql/backend/config.py#L364) captures latency splits, consensus ratio, and final SQL.
3. **Neon Postgres Tracking ([`activity_store.py`](file:///d:/text2sql/backend/activity_store.py#L79-L216))**: When `DATABASE_URL` (or `POSTGRES_URL` / `POSTGRES_PRISMA_URL`) is set, [`init_activity_store`](file:///d:/text2sql/backend/activity_store.py#L79) creates and writes to `sqlmind_users` (`ON CONFLICT (email) DO UPDATE`) and `sqlmind_activity` (`session`, `upload`, `delete`, `query`), falling back automatically to `data/activity.sqlite` in local/offline mode.

### 3.5 Container Bootstrap & Modal ASGI Hosting (`backend/bootstrap.py` & `backend/modal_app.py`)

- [`run_bootstrap`](file:///d:/text2sql/backend/bootstrap.py#L41): Idempotently copies missing starter assets from `STARTER_DATA_DIR` (`/app/starter_data`) into `/app/data` (without overwriting user uploads), then indexes any starter DB missing from `fk_graphs.json` into Qdrant before ASGI serving starts.
- [`modal_app.py`](file:///d:/text2sql/backend/modal_app.py#L80): Packages the backend with CPU-only PyTorch + pre-baked `BAAI/bge-small-en-v1.5`, mounts `modal.Volume("sqlmind-data")` at `/app/data`, attaches `sqlmind-secrets`, runs `run_bootstrap()` cleanly on cold start, and commits `data_volume` automatically via HTTP middleware after `POST /api/upload` and `DELETE /api/databases/...` while keeping [`main.py`](file:///d:/text2sql/backend/main.py) decoupled from `modal`.

---

## 4. System Design & Key Engineering Decisions

| Decision | Problem Solved | Alternative Rejected & Trade-Off |
|---|---|---|
| **Unified DuckDB + Zero-Copy SQLite `ATTACH`** | Avoids maintaining two SQL dialects, prompt rules, and AST validators across `.csv`/`.xlsx` and `.sqlite`/`.db`. | Dual execution engines (SQLite vs DuckDB/Pandas) cause syntax drift (`STRFTIME`, `TRY_CAST`) and complicate timeout interrupts. |
| **Shared 2-Collection Qdrant (`db_id` filter) + `2..500` Value Gate** | Prevents per-dataset collection explosion while avoiding indexing millions of noisy IDs/timestamps/prose columns. | Unfiltered cell indexing blows up Qdrant storage & latency; per-DB collections make SaaS multi-tenancy harder to manage. |
| **`BAAI/bge-small-en-v1.5` (384d, CPU-cached)** | High English schema/entity retrieval precision at ~33M params with zero embedding API cost or network hop per query n-gram. | 1024d models triple Qdrant RAM/search overhead; remote embedding APIs add per-phrase latency/cost on every query. |
| **Bounded Graph Pruning (`cutoff=2`, `max=10`)** | Captures bridging junction tables without pulling an entire 20+ table schema into context, compounding DDL token savings `3x–9x`. | Vector-only table retrieval misses intermediate join tables; unbounded shortest paths drag in irrelevant tables. |
| **3 Structural Prompt Strategies + `sqlglot` AST + Targeted Repair** | Structural diversity (`CTE`, `Subquery`, `Join`) outperforms high-temp sampling; AST qualification blocks DDL/DML/hallucinated columns pre-execution; repairing 0-row queries only on `WHERE` string literals prevents predicate relaxation hallucinations. | Blind regex filtering (`DROP|DELETE`) has bypasses/false positives; repairing every 0-row query makes LLMs drop filters to fake results. |
| **Client-Side Deterministic `AutoChart` Engine** | Instant chart switching, 2D auto-pivoting, OLS regression, and SVG/CSV export at 0ms extra LLM latency and $0 cost. | LLM-generated Vega/Chart JSON adds 1–2s latency, token cost, and broken spec risk. |
| **4-Platform Split (Vercel + Modal + Qdrant Cloud + Neon)** | Stays **$0/month with no credit card** while giving Python backend 2 GiB RAM, persistent `modal.Volume` disk, and zero cold-start weight downloads. | Vercel Serverless caps unzipped bundles at 250 MB (too small for PyTorch+DuckDB); Render/Koyeb Free cap RAM at 512 MB (PyTorch OOMs); Hugging Face gated new Docker Spaces behind PRO ($9/mo). |

---

## 5. API, CLI & Environment Variables Reference

### FastAPI Endpoints ([`backend/main.py`](file:///d:/text2sql/backend/main.py))

| Method & Path | Purpose |
|---|---|
| `GET /api/health` | Health check returning status & active LLM model |
| `POST /api/session` | Validate email, upsert `sqlmind_users`, log `session` event |
| `GET /api/activity?limit=50` | Inspect active tracking backend (`postgres`/`sqlite`), user count, and recent activity |
| `GET /api/databases` | List databases, table counts, FK edges, enriched `schema_preview` (`description`, `sample_values`), and 5 sample/suggested queries |
| `GET /api/databases/{db_id}/preview?table=...&limit=5` | Read-only `LIMIT N` preview (`1..20`) for Table Head inspection |
| `POST /api/upload` | Ingest `.csv`/`.xlsx`/`.sqlite`/`.db`, index vectors + FK graph, enrich schema, record `upload` event |
| `DELETE /api/databases/{db_id}` | Delete uploaded DB file, Qdrant vectors (`db_id`), and `fk_graphs.json` entry; record `delete` event |
| `POST /api/query` | Run 5-node LangGraph pipeline, write markdown/JSONL audit logs, persist `query` event, return SQL + data + full trace |
| `GET /api/benchmark-results` | Serve `data/benchmark_results.json` if present |

### CLI & Deploy Commands

```bash
# Local indexing (uses BAAI/bge-small-en-v1.5 + schema enrichment)
python -m backend.indexer
python -m backend.indexer --db bollywood_movies student_club

# Run BIRD accuracy & token-reduction benchmark
python -m backend.benchmark -n 20 --db california_schools financial formula_1

# Deploy backend to Modal
modal deploy backend/modal_app.py
```

### Environment Variables ([`backend/config.py`](file:///d:/text2sql/backend/config.py#L54-L115), [`.env.example`](file:///d:/text2sql/.env.example))

| Variable | Scope | Default / Example |
|---|---|---|
| `LLM_API_KEY` | Modal Secret / `.env` | Required Gemini (or OpenAI-compatible) API key |
| `LLM_BASE_URL` | Modal Env / `.env` | `https://generativelanguage.googleapis.com/v1beta/openai/` |
| `LLM_MODEL` | Modal Env / `.env` | `gemini-3.5-flash-lite` |
| `LLM_TEMPERATURE` / `LLM_TIMEOUT` | Modal Env / `.env` | `0.2` / `60.0` |
| `DATABASE_URL` | Modal Secret / `.env` | Neon `postgresql://...?sslmode=require` (empty -> local `data/activity.sqlite`) |
| `QDRANT_URL` / `QDRANT_API_KEY` | Modal Secret / `.env` | Qdrant Cloud cluster URL + key (empty -> local `QDRANT_PATH`) |
| `QDRANT_PATH` / `QDRANT_*_COLLECTION` | Modal Env / `.env` | `/app/data/qdrant`, `schema_index`, `value_index` |
| `EMBEDDING_MODEL` | Modal Env / `.env` | `BAAI/bge-small-en-v1.5` |
| `AUTO_INDEX_STARTERS` | Modal Env / `.env` | `true` (seeds & indexes missing starter DBs on cold boot) |
| `DUCKDB_TIMEOUT_SECONDS` / `MAX_REPAIR_RETRIES` / `MAX_UPLOAD_MB` | Modal Env / `.env` | `5.0` / `2` / `25` |
| `VITE_API_BASE` | Vercel Production Env | `https://rushikeshsk2105--sqlmind-api-fastapi-app.modal.run` (unset locally) |

---

## 6. Production Deployment Record & Troubleshooting Log (Vercel + Modal + Qdrant + Neon)

Exact steps executed to take SQLMind from local development to live production at zero monthly cost:

1. **Repository & Dataset Hygiene ([`.gitignore`](file:///d:/text2sql/.gitignore))**:
   - Protected secrets (`.env`), runtime logs (`logs/`), `node_modules/`, `data/qdrant/`, and oversized BIRD SQLite files exceeding GitHub's 100 MB file limit (`european_football_2` `570.06 MB`, `codebase_community` `459.12 MB`, `card_games` `249.69 MB`, local Qdrant `value_index/storage.sqlite` `111.72 MB`).
   - Kept ~5.4 MB of clean starter assets (`bollywood_movies.sqlite`, `student_club.sqlite`, `superhero.sqlite`, `bollywood_full_github.duckdb`, `data/bird/dev.json`).
2. **Neon Serverless Postgres (`neon.tech`)**:
   - Created Neon project and supplied `DATABASE_URL` (`?sslmode=require`). Verified `init_activity_store()` auto-created `sqlmind_users` and `sqlmind_activity`, and `GET /api/activity` reports `"backend": "postgres"`.
3. **Qdrant Cloud (`cloud.qdrant.io`) & Keep-Alive Cron**:
   - Provisioned a 1 GB Free Tier cluster (`QDRANT_URL`, `QDRANT_API_KEY`).
   - Added [`create_qdrant_client`](file:///d:/text2sql/backend/indexer.py#L889) + explicit `PayloadSchemaType.KEYWORD` payload indexing on `"db_id"` inside [`_ensure_collection`](file:///d:/text2sql/backend/indexer.py#L712-L729) so remote Qdrant Server filter deletes and scoped RAG searches succeed without HTTP 400 schema-index errors.
   - Added [`.github/workflows/keep-qdrant-alive.yml`](file:///d:/text2sql/.github/workflows/keep-qdrant-alive.yml) (`runs-on: ubuntu-24.04`, `cron: '15 9 */3 * *'`, plus manual `workflow_dispatch`):
     - Reads GitHub Repository Secrets (`QDRANT_URL`, `QDRANT_API_KEY`), sanitizes quotes/whitespace/`KEY=` prefixes via Python `urllib.request` (eliminating `curl` exit code `3` malformed-URL errors), and pings `GET $QDRANT_URL/collections` directly every 3 days.
     - Verified live via GitHub Actions (`Qdrant status: HTTP 200`), preventing Qdrant Cloud's 7-day suspension and 28-day deletion without waking Modal or Neon.
4. **Modal Backend ([`backend/modal_app.py`](file:///d:/text2sql/backend/modal_app.py) + [`backend/bootstrap.py`](file:///d:/text2sql/backend/bootstrap.py))**:
   - Installed & authenticated Modal CLI (`pip install modal && modal setup`, GitHub sign-in, no credit card).
   - Stored `LLM_API_KEY`, `DATABASE_URL`, `QDRANT_URL`, and `QDRANT_API_KEY` in Modal Secret `sqlmind-secrets`.
   - Deployed via `modal deploy backend/modal_app.py` (`memory=1536`, `cpu=0.125`, `min_containers=0`, `max_containers=1`, `scaledown_window=30`, `timeout=300`, `MAX_UPLOAD_MB=25`). Setting `cpu=0.125` (burst-capable up to 16+ cores when active), `memory=1536` (headroom above ~1.3 GB PyTorch+embedder footprint), and `scaledown_window=30` keeps idle cost minimal (`~$0.018/hr`) so thousands of visits fit inside Modal's `$1.00/mo` no-card credit cap. On initial wake, `bootstrap.py` seeded the starter databases into `/app/data`, indexed all 4 DBs with **5 suggested queries each** into Qdrant Cloud + `fk_graphs.json`, and committed `sqlmind-data` volume cleanly.
   - Live API verified at `https://rushikeshsk2105--sqlmind-api-fastapi-app.modal.run/api/health`, `/api/activity`, and `/api/databases`.
5. **Vercel Frontend (`https://sql-mind-ecru.vercel.app/`) & CORS Resolution**:
   - Connected GitHub repository to Vercel with **Root Directory: `frontend`**, Framework **Vite**, Build `npm run build`, Output `dist`.
   - Set **Production** env var `VITE_API_BASE=https://rushikeshsk2105--sqlmind-api-fastapi-app.modal.run` (used directly by [`apiUrl`](file:///d:/text2sql/frontend/src/App.jsx#L40) to bypass Vercel Hobby proxy timeouts via FastAPI `CORSMiddleware`).
   - **Real Production Issue Resolved During Deploy**:
     - *Symptom*: Submitting the Welcome modal on `https://sql-mind-ecru.vercel.app/` failed with a browser CORS error on `POST /api/session`.
     - *Diagnosis*: Inspecting the served Vite bundle (`index-DtZ-v-p1.js` -> `index-R-5f4Zg0.js`) revealed `VITE_API_BASE` had been set to the Modal **dashboard UI URL** (`https://modal.com/apps/rushikeshsk2105/main/deployed/sqlmind-api`) instead of the ASGI runtime endpoint (`*.modal.run`). Additionally, [`vercel.json`](file:///d:/text2sql/frontend/vercel.json) rewrites still had the placeholder hostname (`502 DNS_HOSTNAME_EMPTY` on `/api/health`), and Vercel's build cache needed to be disabled on redeploy because Vite inlines `VITE_*` variables at build time.
     - *Resolution*: Verified `OPTIONS` and `POST /api/session` returned HTTP `200` with `Access-Control-Allow-Origin: https://sql-mind-ecru.vercel.app` against `https://rushikeshsk2105--sqlmind-api-fastapi-app.modal.run`, updated **Production `VITE_API_BASE`** on Vercel, redeployed without build cache (`index-CUQAQVUQ.js`), and verified end-to-end session logging into Neon Postgres and live natural-language queries in production.

### Free-Tier Safeguards Summary

- **Modal (`$1/mo` no-card cap / `$30/mo` w/ card):** `min_containers=0`, `cpu=0.125` (burst-capable), `memory=1536`, `scaledown_window=30`, and **no** HTTP keep-alive pings to Modal so idle time costs `$0`.
- **Qdrant Cloud (`1 GB` free cluster):** Direct 3-day GitHub Actions cron ([`.github/workflows/keep-qdrant-alive.yml`](file:///d:/text2sql/.github/workflows/keep-qdrant-alive.yml)) keeps cluster active (`0` compute used on Modal/Neon) + `MAX_UPLOAD_MB=25` protects storage.
- **Neon Postgres (`100 CU-hrs/mo`, `1 GB`):** Auto-suspends after 5 minutes idle; `/api/health` intentionally skips Postgres queries.
- **Vercel (`100 GB` bandwidth):** Direct `VITE_API_BASE` routing sends all `/api/*` payloads directly to Modal, using zero Vercel proxy/serverless minutes.
