# SQLMind — Complete Interview Playbook & Engineering Deep-Dive (`dev_ref.md`)

> Read [`ref.md`](ref.md) for the exact architecture & code map, then use this guide to master every interview question, design trade-off, security boundary, and scaling discussion around **SQLMind**.

---

## 1. How to Pitch This Project in an Interview

### 30-Second Pitch
> "I built **SQLMind**, an end-to-end Text-to-SQL engine where users can upload raw CSVs, multi-sheet Excel workbooks, or SQLite databases, automatically discover schema relationships and starter questions, and query their data in natural language with real-time interactive visualizations. Under the hood, it combines scoped vector search in Qdrant with bounded NetworkX graph pruning, generates 3 diverse SQL strategies in parallel via LangGraph, enforces read-only safety with `sqlglot` AST qualification, self-repairs failed or empty queries deterministically, selects the winner via result consensus clustering, and tracks full user & prompt observability in Neon Postgres and structured logs."

### 2-Minute Deep-Dive Story (Problem -> Engineering -> Result)
1. **The Problem with Naive Text-to-SQL**: Dumping an entire schema into an LLM wastes tokens, confuses the model across 10+ tables, guesses exact cell spellings (`'CA'` vs `'California'`), risks destructive SQL injection, and fails silently on subtle syntax or dialect errors. Also, normal CSV/Excel files don't declare foreign keys.
2. **My Indexing Solution (`backend/indexer.py`)**: I unified `.csv`, `.xlsx`, and `.sqlite`/`.db` under one analytical SQL engine (DuckDB attaching SQLite read-only). At upload time, it infers implicit foreign keys using value-set overlap (`>75%`), runs one LLM enrichment pass to generate descriptions + 5 starter questions, and embeds both schema docs and strictly bounded categorical values (`2..500` cardinality, `<50` chars) into `db_id`-scoped Qdrant collections.
3. **My Verified Query Pipeline (`backend/pipeline.py`)**: A 5-node LangGraph `StateGraph`:
   - `schema_linker`: RAG entity + table linking plus bounded NetworkX shortest-path join discovery (`cutoff=2`, `max 10 tables`), cutting prompt schema tokens significantly.
   - `sql_generator`: 3 diverse SQL architectures (`CTE-first`, `Subquery-first`, `Direct Join`) generated in parallel.
   - `ast_guardrail`: `sqlglot` AST parsing, forbidden statement blocking, scope resolution, and full column qualification against the pruned schema before execution.
   - `execution_repair`: Read-only sandboxed execution with a 5-second `Timer.interrupt` and up to 2 targeted LLM repairs—triggered **only** on runtime errors or 0-row results that contain a hardcoded string literal in `WHERE`.
   - `consensus_selector`: Canonical result normalization & clustering (handling unordered queries and float precision) to pick the majority-validated SQL.
4. **Full-Stack UX & Observability**: React UI with interactive ER diagram, `LIMIT 5` table previews, a deterministic 8-mode intelligent SVG chart engine (zero extra LLM latency), Neon Postgres visitor/activity tracking, and thread-safe `ContextVar` logging saving every exact prompt/response by user & timestamp.

---

## 2. Quick Cheat Sheet of Exact Numbers & Constants

Memorize these numbers — quoting real thresholds makes answers unmistakably authentic:

| Mechanism | Constant / Rule | Value in Code |
|---|---|---|
| **Value Index Cardinality** | `MIN_..` / `MAX_CATEGORICAL_CARDINALITY` | `2` to `500` unique values (`LIMIT 501`) |
| **Value Index Max String** | `MAX_CATEGORICAL_STR_LEN` | `< 50` characters |
| **Sample Scan Limit** | `SAMPLE_SCAN_LIMIT` / `SAMPLE_VALUES_PER_COL` | `10,000` rows, `5` samples/col |
| **Implicit FK Overlap** | `FK_OVERLAP_THRESHOLD` / `FK_OVERLAP_SCAN_LIMIT` | `> 75%` overlap over up to `50,000` rows (`LIMIT 5000` distincts) |
| **Value RAG Score Cutoff** | Cosine match or exact substring boost | `>= 0.78` cosine (or `0.99` exact substring), top `12` hits |
| **Schema Graph Pruning** | `SHORTEST_PATH_CUTOFF` / `MAX_PRUNED_TABLES` | Max `2` hops (`cutoff=2`), hard cap `10` tables |
| **Parallel SQL Strategies** | `_STRATEGIES` | `3` parallel (`cte_first`, `subquery_first`, `direct_join`) |
| **Execution Timeout & Cap** | `query_timeout_seconds` / `MAX_RESULT_ROWS` | `5.0s` via `threading.Timer(..., con.interrupt)`, `2000` rows max (`200` in UI telemetry) |
| **Self-Repair Cap** | `max_repair_retries` | Max `2` retries per candidate |
| **Consensus Float Tolerance** | `_canonical_cell` | `round(float(val), 6)` |
| **2D Chart Auto-Pivot** | `detectPivotOption` | Series col `2..6` distinct, `>= 85%` unique `(x, series)` pairs |
| **Embedding Model & Tokenizer** | `EMBEDDING_MODEL` / `_tiktoken_enc` | `BAAI/bge-small-en-v1.5`, `cl100k_base` |

---

## 3. Core Interview Questions & Model Answers

### Round A: Data Engineering & Ingestion (`backend/indexer.py`)

#### Q1. Why unify `.sqlite`, `.db`, `.xlsx`, and `.csv` under DuckDB instead of running SQLite for `.sqlite` and Pandas/SQLite for CSVs?
- **Headline Answer**: Using DuckDB as one unified analytical layer means the entire downstream pipeline—SQL dialect prompting, `sqlglot` AST checking (`read="duckdb"`), execution timeouts, and type serialization—uses **one consistent SQL dialect** regardless of file format.
- **Technical Detail**:
  - `.sqlite`/`.db` files aren't copied or rewritten; DuckDB loads its `sqlite` extension and attaches them zero-copy read-only (`ATTACH '...' AS attached_db (TYPE sqlite, READ_ONLY)`).
  - `.csv` and multi-sheet `.xlsx` (`openpyxl` + `pandas`) normalize sheet/column identifiers into `snake_case` tables materialized inside `uploads/{db_id}.duckdb`.
- **Trade-off**: Attaching SQLite through DuckDB preserves native `.sqlite` files untouched and unlocks richer analytical SQL (CTEs, window functions, `TRY_CAST`), while keeping query timeout enforcement uniform via `con.interrupt()`.

#### Q2. CSVs and Excel workbooks don't have foreign keys. How do you infer joins without generating noisy false positives?
- **Headline Answer**: We run a guarded 3-stage heuristic inside `_infer_implicit_fks`: schema name/type compatibility, generic column filtering, and bounded set-overlap validation above **75%**.
- **Technical Detail**:
  1. Skip pairs that already have explicit FKs (`PRAGMA foreign_key_list` or `duckdb_constraints()`).
  2. `_is_candidate_join_pair` requires compatible coarse types (both integer-like OR both string-like—never joining floats or booleans), rejects generic metrics/metadata columns (`_GENERIC_COL_NAMES` like `status`, `date`, `type`, `amount`, `score`), and checks key naming patterns (`*_id`, identical key names, or `id <-> <singular_table>_id`).
  3. Compute distinct sets (capped at `50,000` scanned rows / `5,000` distincts) and require `len(S1 & S2) / min(len(S1), len(S2)) > 0.75` with at least 2 distinct values in each column.
- **Follow-up Ready**: *"What if two unrelated boolean or low-cardinality status columns overlap 100%?"* -> That's why we exclude booleans/floats, exclude `_GENERIC_COL_NAMES`, and enforce key-naming checks before testing overlap.

#### Q3. Why index categorical values ONLY when cardinality is `2..500` and string length `< 50`?
- **Headline Answer**: It captures high-signal filter literals while keeping vector storage compact and retrieval fast.
- **Technical Detail**:
  - `< 2`: Constant single-value columns provide zero filter discrimination.
  - `> 500`: Usernames, UUIDs, addresses, or numeric timestamps bloat Qdrant and embeddings; running `LIMIT 501` lets DuckDB short-circuit scanning early instead of sorting millions of strings.
  - `>= 50` chars: Long comments/descriptions aren't exact SQL `WHERE col = '...'` filter entities.

#### Q4. Why run LLM schema enrichment (`_enrich_schema_with_llm`) once at index time, and how do suggested queries get generated?
- **Headline Answer**: Raw spreadsheet/database column names (`FRPM`, `A1`, `k_symbol`) cause vocabulary mismatches with plain English. One index-time LLM call builds rich semantic metadata and starter questions once, amortized across all future queries.
- **Technical Detail**: `_enrich_schema_with_llm` sends column names, types, 3 sample values per column, and discovered FK edges in a single JSON prompt, caching table/column summaries into `schema_index` and **5 analytical `suggested_questions`** onto `graph.graph["suggested_questions"]` in `fk_graphs.json` (while pre-loaded benchmark DBs use `dev.json` samples).

---

### Round B: RAG, Schema Linking & Graph Algorithms (`backend/pipeline.py`)

#### Q5. Explain your two-stage retrieval in `schema_linker`. Why query BOTH `value_index` and `schema_index`?
- **Headline Answer**: Knowing *which table* holds `Enrollment` isn't enough if the user asks `"schools in Alameda Unified"`—the SQL engine needs to know `"Alameda Unified"` lives in `schools.District` with that exact capitalization/spelling.
- **Technical Detail**:
  1. `_extract_value_query_phrases` generates quoted strings, capitalized multi-word spans, numbers, and 1..3-gram sliding phrases (ignoring `_STOPWORDS`).
  2. `value_index` matches exact substrings (`score` boosted to `0.99`) or dense embeddings (`score >= 0.78`), surfacing grounded `"Table.Column = 'Value'"` hints injected into the prompt and seeding the owning tables.
  3. `schema_index` pulls top column/table semantic hits to seed tables not referenced by string literals (e.g., numeric aggregations).

#### Q6. Why use `BAAI/bge-small-en-v1.5` for embeddings instead of an external embedding API or larger 1024d+ models?
- **Headline Answer**: `BAAI/bge-small-en-v1.5` gives an ideal accuracy-to-latency/footprint balance for structured schema & entity RAG: **384 dimensions**, **512-token context**, contrastive bi-encoder training, local CPU execution with zero API cost, and single-model reuse across both `schema_index` and `value_index`.
- **Technical Detail**:
  - **Model specs**: ~33M parameter BERT-based bi-encoder trained with RetroMAE + multi-task contrastive pairs; we load it once via `@lru_cache(maxsize=2)` (`get_embedder`) and encode with `normalize_embeddings=True` (unit L2 norm) matching Qdrant's `Distance.COSINE` metric cleanly.
  - **Why 384d small over `bge-large` (1024d) or API embeddings**: Schema chunks (1 table/column summary) and short filter entities (`< 50` chars) are short semantic spans—384d separates them accurately without paying 3x Qdrant memory, slower CPU HNSW search, or external network latency/billing on every n-gram phrase at query time.
- **Scale Upgrade**: If hosting purely serverless (250 MB bundle limit) or at massive scale, swap `get_embedder` cleanly for Qdrant Cloud + an Embeddings API (`text-embedding-3-small` / Gemini Embeddings) with batched `query_batch_points`.

#### Q7. How exactly are tokens saved in this architecture, and why does pruning compound across the pipeline?
- **Headline Answer**: `schema_linker` replaces full-database DDL prompts with a query-specific minimal subgraph DDL (`seed_tables` + bounded `cutoff=2` bridge tables capped at `MAX_PRUNED_TABLES = 10`), and that saving multiplies **3x to 9x** across parallel generation and repair calls!
- **Exact Calculation**:
  - Using `tiktoken`'s `cl100k_base` encoder (`count_tokens`), Node 1 tokenizes both `full_ddl` (all `N` tables with descriptions, sample values, and FK comments) and `pruned_ddl`, logging `token_reduction_pct = ((full_tokens - pruned_tokens) / full_tokens) * 100`.
  - On multi-table schemas (for example, `chinook_sqlite` with 11 tables = `3,183` DDL tokens), pruning to 2–4 tables reduces DDL to `244–757` tokens (**76.2%–92.3% saved**).
- **Compounding Savings & Accuracy Gain**:
  1. `sql_generator` sends `pruned_ddl` to **3 parallel LLM calls** (`cte_first`, `subquery_first`, `direct_join`), and `execution_repair` may re-send it up to **2 times** per candidate—so pruning 2,500 DDL tokens saves **7,500–22,500 LLM input tokens on a single user question**.
  2. Smaller, relevant DDLs reduce "lost-in-the-middle" attention dilution and prevent hallucinated joins to irrelevant tables.

#### Q8. Why use NetworkX shortest-path traversal capped at `cutoff=2` and `MAX_PRUNED_TABLES = 10`?
- **Headline Answer**: Pure top-K vector search misses *intermediate junction/bridge tables* required to join two seed tables, while unbounded graph traversal drags in the entire database on dense schemas.
- **Technical Detail**: Between every pair of `seed_tables`, we run `nx.single_source_shortest_path(G, src, cutoff=2)`. A cutoff of 2 catches direct FKs (1 hop) and many-to-many junction tables (2 hops) without walking 4 hops into unrelated sub-domains, keeping pruned schemas compact (`<= 10` tables) and saving substantial DDL tokens (`tiktoken` `cl100k_base`).

#### Q9. How do you avoid multi-collection bloat and local Qdrant `.lock` crashes on concurrent uploads/queries?
- **Headline Answer**: All datasets share two Qdrant collections (`schema_index`, `value_index`) logically partitioned by a payload filter (`db_id`), accessed through a process-wide singleton protected by an `RLock`.
- **Technical Detail**: Local file-backed Qdrant creates an exclusive `.lock`. If `/api/upload` instantiated its own `QdrantClient(path=...)` while queries held one open, Qdrant would raise a lock error. `qdrant_session()` synchronizes one shared client with `threading.RLock`, `/api/upload` passes `client=qdrant` directly into `index_single_database`, and `get_fk_graphs()` checks `fk_graphs.json` `mtime` to hot-reload immediately.

---

### Round C: SQL Generation & Security Guardrails (`ast_guardrail`)

#### Q10. Why generate 3 SQL candidates with *different structural strategies* in parallel instead of 3 random high-temperature samples?
- **Headline Answer**: Sampling the same prompt with high temperature increases variance and syntax mistakes, whereas prompting 3 structural idioms (`CTE-first`, `Subquery-first`, `Direct Join`) yields diverse execution plans at low `temperature=0.2` with no extra wall-clock penalty (runs concurrently via `ThreadPoolExecutor`).
- **Benefit**: If a nested subquery trips over an aggregation scope edge case, the CTE candidate often succeeds cleanly—and when all 3 arrive at identical result sets via different SQL, consensus confidence is very high.

#### Q11. Why is regex validation (`DROP|DELETE`) insufficient for Text-to-SQL security, and how does `ast_guardrail` actually protect the database?
- **Headline Answer**: Regex can be bypassed with comments (`DR/**/OP`), CTE aliases, string literals (`WHERE name = 'DELETE'`), or stacked queries (`SELECT 1; DROP TABLE x`). Full AST validation via `sqlglot` eliminates false positives and closes injection bypasses cleanly.
- **5 Checks inside `validate_sql_ast`**:
  1. Parse with `sqlglot.parse(sql, read="duckdb")` and enforce **exactly 1 statement**.
  2. Enforce root expression in `(Select, Union, Intersect, Except, Subquery)`.
  3. Walk the entire AST tree and reject `_FORBIDDEN_AST_NODES` (`Drop`, `Delete`, `Insert`, `Update`, `Alter`, `Attach`, `Detach`, `Copy`, `Create`, `Pragma`, `Merge`, `Set`, `Commit`, `Rollback`, `Transaction`, `LoadData`).
  4. Resolve scopes via `sqlglot.optimizer.scope.build_scope` so CTE names aren't mistaken for physical tables, verifying every physical `exp.Table` exists in `pruned_schema_map` (and blocking unauthorized catalog prefixes).
  5. Run `sqlglot.optimizer.qualify(..., dialect="duckdb", validate_qualify_columns=True)` to catch hallucinated column names deterministically before executing anything.

#### Q12. How do you defend against denial-of-service queries (e.g., accidental Cartesian joins or infinite `WITH RECURSIVE`)?
- **Answer**: Three layers:
  1. Connection is strictly read-only (`read_only=True` / `ATTACH ... READ_ONLY`).
  2. `execute_readonly_duckdb` starts a daemon `threading.Timer(5.0, con.interrupt)` before `execute()` and cancels it in `finally`—interrupting DuckDB's native C++ engine safely if execution exceeds 5s.
  3. Result sets are fetched via `fetchmany(MAX_RESULT_ROWS + 1)` capped at `2,000` rows (`200` in UI telemetry) so a `SELECT *` cannot OOM the FastAPI worker.

---

### Round D: Targeted Self-Repair & Consensus (`execution_repair`, `consensus_selector`)

#### Q13. Why does 0-row self-repair trigger ONLY when `WHERE` contains a string literal?
- **Headline Answer**: Rewriting a query whenever `row_count == 0` is dangerous—if `"orders over $1,000,000"` genuinely returns 0 rows, asking an LLM to "fix zero rows" encourages predicate relaxation and hallucinated answers!
- **Technical Detail**: Using `sqlglot`, `_has_string_literal_in_where` checks specifically for `exp.Literal` with `lit.is_string` inside an `exp.Where` node. Zero rows alongside a string literal usually means a filter value mismatch (`'West'` vs `'Western'`), where showing the LLM `matched_values` + sample values accurately fixes the query. Every repaired query must re-pass `validate_sql_ast`, and we capture `unified_diff` for debugging transparency.

#### Q14. How does `consensus_selector` know two SQL queries produced the same answer if column aliases or row orders differ?
- **Headline Answer**: It compares canonicalized execution outputs rather than raw SQL text!
- **Technical Detail**:
  - `_canonical_cell` normalizes types: `None -> ("NULL", "")`, numbers/`Decimal -> ("NUM", round(float(v), 6))` (absorbing float drift), dates -> ISO strings.
  - `_has_top_level_order_by` inspects the AST: if `ORDER BY` exists, row order matters; if unordered, both cell order inside rows and row order across the result set are sorted canonically before hashing into consensus clusters.
  - Clusters rank by `(vote_count, count(retries_used == 0), row_count > 0)`, breaking ties in favor of queries that succeeded without repair.

---

### Round E: Full-Stack UX, Logging, Context Propagation & Visualization

#### Q15. Explain a subtle concurrency bug when logging user metadata in a parallel LLM pipeline (`log_user_context`).
- **Headline Answer**: FastAPI async endpoints propagate Python `contextvars` into `run_in_threadpool`, **but** standard `concurrent.futures.ThreadPoolExecutor` does *not* automatically copy `ContextVar` state to worker threads!
- **Technical Detail**: To make sure every per-call `.md` prompt log generated inside `sql_generator` (3 parallel threads) and `execution_repair` (3 parallel threads) still records `- **User Name:**` and `- **User Email:**`, we combine:
  1. Request-scoped `ContextVar` via `log_user_context(user_name, user_email)` in [`backend/config.py`](backend/config.py).
  2. Explicit `contextvars.copy_context().run(...)` around every `pool.submit(...)` in [`backend/pipeline.py`](backend/pipeline.py) plus explicit `user_name`/`user_email` propagation in `PipelineState`.
  - Writing pending logs *before* the API call and finalizing in `finally` ensures failed or timed-out LLM calls are also audited.

#### Q16. Why build a deterministic intelligent chart engine on the client instead of using an LLM call to pick charts?
- **Headline Answer**: An LLM chart-picker adds 1–2s extra latency per query, extra cost, and risks hallucinated column specs—whereas 95% of tabular SQL results follow deterministic data shapes + explicit user intent keywords!
- **Intelligent Rules in [`SqlAndChart.jsx`](frontend/src/components/SqlAndChart.jsx)**:
  - **Column Profiling**: Filters ID-like integers (`school_id`, `zip`), handles numeric strings (`"1,234.50"`), parses date/year/month/quarter sort keys, and detects rate/average columns (`avg_score`, `pct`) so averages are **never** plotted as sum-to-100% Donuts.
  - **2D Auto-Pivoting**: Automatically pivots `(x, series, value)` SQL rows into multi-line or grouped bars.
  - **Question Intent + Result Shape**: Routes 1-row outputs -> KPI cards, 1-col numbers -> Sturges Histogram, temporal -> Area/Trend Line, 2+ metrics + correlation intent -> Scatter with OLS regression + Pearson `r`, long labels / rankings -> Horizontal Bar, and `>20` rows -> default Top-20 cap instead of hiding charts.

#### Q17. How does visitor tracking work seamlessly without login friction, supporting both local dev and Neon Postgres?
- **Answer**: On initial visit (`localStorage` empty), a modal collects `Name` + `Email` -> `POST /api/session`. [`backend/activity_store.py`](backend/activity_store.py) inspects `DATABASE_URL` / `POSTGRES_URL`: if set, it initializes `sqlmind_users` (`ON CONFLICT (email) DO UPDATE`) and `sqlmind_activity` in **Neon Postgres** via `psycopg`; otherwise it falls back seamlessly to local `data/activity.sqlite` using the identical schema and `RLock` safety.

---

## 4. Production Hosting & Scaling System Design Questions

#### Q18. Can you host the entire Python + React + Vector + SQL stack solely on Vercel Serverless + Neon? Why use Modal + Qdrant Cloud + Neon + Vercel, and what cloud gotchas did you solve?
- **Honest Staff-Engineer Answer**:
  - **Frontend (`frontend/`)**: Yes — pure Vite static build deploys cleanly on **Vercel**, with `VITE_API_BASE` in [`App.jsx`](frontend/src/App.jsx) (or [`frontend/vercel.json`](frontend/vercel.json) rewrites; `VITE_API_BASE` hits Modal directly via CORS, avoiding Vercel Hobby proxy timeouts on multi-repair queries).
  - **Tracking DB (`activity_store`)**: Yes — **Neon Serverless Postgres** (`psycopg`) handles visitors & query/upload logs out of the box via `DATABASE_URL`.
  - **Python Backend (`backend/`)**: **No on Vercel Serverless**, because:
    1. **250 MB Unzipped Bundle Limit**: `sentence-transformers` + PyTorch + `duckdb` + `pandas` + `qdrant-client` exceeds Vercel's 250 MB Lambda ceiling.
    2. **RAM & Filesystem**: Local embedder + DuckDB needs **~700 MB–1.2 GB RAM** (which OOMs 512 MB free tiers like Render Free), and Hugging Face Spaces now requires a paid PRO plan for Docker compute.
  - **Why Modal (`@modal.asgi_app()`) + Qdrant Cloud + Neon + Vercel works so well**:
    - Modal gives free serverless compute credits (`$1/mo` without card, `$30/mo` with card), enough RAM (`memory=1536`) for PyTorch + `BAAI/bge-small-en-v1.5`, burst-capable minimum CPU floor (`cpu=0.125`), fast scale-to-zero (`min_containers=0`, `scaledown_window=30`), and persistent `modal.Volume` storage.
    - **Four engineering gotchas solved in our deployment files**:
      1. **CPU PyTorch image caching ([`backend/modal_app.py`](backend/modal_app.py) & [`Dockerfile`](Dockerfile))**: Installing CPU-only `torch` before `requirements.txt` trims CUDA bloat, and pre-caching `BAAI/bge-small-en-v1.5` during the Modal image build avoids cold-start model downloads.
      2. **Volume Mount Masking, Concurrency & Explicit Commit ([`backend/bootstrap.py`](backend/bootstrap.py) & [`backend/modal_app.py`](backend/modal_app.py))**: Mounting `modal.Volume` at `/app/data` hides baked `/app/data`, so starter files live in `/app/starter_data` and sync/auto-index on boot; `max_containers=1` serializes local DuckDB/`fk_graphs.json` access, and HTTP middleware calls `data_volume.commit()` after `POST /api/upload` and `DELETE /api/databases/...` while keeping `backend/main.py` free of any `modal` SDK dependency.
      3. **Qdrant Cloud Payload Index Requirement ([`backend/indexer.py`](backend/indexer.py))**: Local disk Qdrant filters `db_id` without a schema index, whereas remote Qdrant Server (`QDRANT_URL`) rejects `FieldCondition(key="db_id")` with HTTP 400 unless `create_payload_index(..., field_name="db_id", field_schema=PayloadSchemaType.KEYWORD)` is called in `_ensure_collection`.
      4. **GitHub 100 MB File Limit & Selective Local Bundling ([`.gitignore`](.gitignore))**: Raw BIRD datasets exceed 1.4 GB (`european_football_2` 570 MB, `codebase_community` 459 MB, `card_games` 250 MB, `value_index` 112 MB); `.gitignore` and `modal_app.py`'s explicit `.add_local_file(...)` calls bundle only the ~5 MB starter DBs and exclude `.env`/logs.

#### Q19. Latency is ~15–25s end-to-end today. Where does that time go and how would you cut it to < 4s?
- **Measured Bottlenecks** (visible in `query_metrics.jsonl` node timings):
  1. **`schema_linker` (~9–12s)**: Embedding n-grams on CPU (`BAAI/bge-small-en-v1.5`) + sequential Qdrant phrase loops (`for phrase, vec in zip(phrases, phrase_vecs)`).
     - *Fix*: Batch phrase embedding + Qdrant `query_batch_points` in a single batch call (cuts retrieval from ~10s to <300ms!), plus pre-warm the embedder at FastAPI `lifespan` startup.
  2. **`sql_generator` (~3–7s)**: Three parallel LLM calls with stagger delays (`time.sleep(0.35 * idx)`).
     - *Fix*: Use fast speculative decoding / semantic query cache in Postgres/Redis (hit returns in <100ms), or run 1 primary candidate + only fall back to parallel 3-strategy consensus when confidence/AST/execution fails!
  3. **LLM Enrichment on Upload**: Cache schema enrichments by schema fingerprint hash so re-uploading unchanged schemas skips LLM calls entirely.

#### Q20. How would you prevent a bad user SQL upload or malformed CSV from breaking the system?
- **Existing Protections in Code**:
  - Upload requires valid `.sqlite` binary header check (`b"SQLite format 3\x00"`) and at least 1 table.
  - Multi-encoding CSV fallback (`utf-8`, `utf-8-sig`, `latin1`), `to_snake_case` identifier normalization + collision suffixing (`col_2`).
  - `db_id` sanitization preventing path traversal (`Path(clean_db_id)` inside `uploads_dir`).
  - Read-only DuckDB connections + 5s interrupt timer + AST allowlist ensure neither uploads nor generated queries can mutate catalog metadata or run system commands.

#### Q21. Walk through a real production issue you debugged during your Vercel + Modal deployment.
- **Scenario**: After deploying the frontend (`https://sql-mind-ecru.vercel.app/`) and Modal backend, entering Name + Email on the Welcome modal failed with a browser CORS error on `POST /api/session`.
- **Root-Cause Diagnosis**:
  1. Instead of guessing at FastAPI's `CORSMiddleware`, we inspected the production compiled JS bundle served by Vercel and found `VITE_API_BASE` had been set to the **Modal web dashboard URL** (`https://modal.com/apps/<user>/main/deployed/sqlmind-api`) instead of the **Modal ASGI endpoint** (`https://<user>--sqlmind-api-fastapi-app.modal.run`). Calling the dashboard UI triggered cross-origin rejection with no `Access-Control-Allow-Origin` header.
  2. Probing `OPTIONS` and `POST /api/session` directly against the `.modal.run` endpoint with `Origin: https://sql-mind-ecru.vercel.app` proved FastAPI CORS already returned HTTP `200` + `Access-Control-Allow-Origin`.
  3. On the first Vercel redeploy, Vite's build cache/environment scope kept serving the old URL until **Production** `VITE_API_BASE` was updated cleanly and redeployed **without Build Cache** (because Vite inlines `import.meta.env.VITE_*` at build time, not runtime).
- **Takeaway**: Always verify compiled frontend bundles + preflight `OPTIONS` headers directly when debugging CORS, keep environment scopes (`Production` vs `Preview`) clean, and bypass proxy timeouts (`VITE_API_BASE`) rather than routing long AI calls through serverless frontend rewrites.

#### Q22. How do you keep this multi-platform free tier alive indefinitely without hitting compute caps or silent vector database deletions?
- **The Silent Free-Tier Traps & How We Engineered Around Them**:
  1. **Qdrant Cloud 7-Day Sleep / 28-Day Deletion Trap**: Free Qdrant Cloud clusters auto-suspend after 7 days of zero requests and are permanently deleted after 28 days.
     - *Solution*: Added [`.github/workflows/keep-qdrant-alive.yml`](.github/workflows/keep-qdrant-alive.yml) (`runs-on: ubuntu-24.04`, `cron: '15 9 */3 * *'`, plus `workflow_dispatch`) calling `GET $QDRANT_URL/collections` with `api-key` directly. Because it pings Qdrant directly instead of the Modal backend, it keeps Qdrant alive while keeping **Modal (`$0.00`) and Neon (`0 CU-hours`) asleep**. We sanitized GitHub Secret values in Python (`strip`, surrounding quote removal, `KEY=` prefix strip, `https://` check) after diagnosing `curl` exit code `3` (malformed URL) from copy-pasted secret formatting.
  2. **Modal Idle Keep-Alive Burn**: Modal bills per second (`max(request, actual)`) for `cpu` + `memory` throughout `scaledown_window` and LLM I/O wait, while allowing CPU bursting up to `+16` cores above `cpu=`. Setting **`cpu=0.125`**, **`memory=1536`** (measured ~1.30 GB Private Memory with PyTorch+embedder+DuckDB so `1024 MiB` would risk OOM), and **`scaledown_window=30`** (`min_containers=0`) brings idle/LLM-wait burn down to `~$0.018/hr`—supporting thousands of sessions within the `$1.00/mo` card-less ceiling.
  3. **Upload & Storage Guardrail (`MAX_UPLOAD_MB=25`)**: Added total request byte enforcement in [`upload_database`](backend/main.py) returning HTTP `413` above `25 MB` (combined with categorical cardinality `2..500` filtering) so public uploads cannot exhaust Qdrant's 1 GB free limit or container RAM.
  4. **Neon Compute Isolation**: `/api/health` avoids touching Postgres so Neon's 5-minute auto-suspend keeps idle usage at `0 CU-hours`.
