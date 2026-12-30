# DocuWise

**AI-Powered Document Management, Hybrid Search, and RAG Assistant**

DocuWise lets users upload PDFs, Word files, text notes, and scanned images (in English and Hindi), organizes them into a private searchable vault, and answers questions with page-level citations.

It is built as a three-tier application: a React frontend, a Node.js/Express API gateway backed by MongoDB, and a Python FastAPI service handling OCR, embeddings, hybrid retrieval, and LLM orchestration.

---

## Key Features

- **Document Vault & Workspace:** Guided onboarding, analytics dashboard, grid/list document views, live ingestion status, previews, summarization, and bulk management.
- **Light & Dark Themes:** Warm paper light mode and dark navy mode persisted across browser sessions.
- **Multi-Format Parsing & Bilingual OCR:** Supports PDF, DOCX, TXT, JPEG, and PNG files (up to 50 MB) with grayscale-preserving English and Hindi (`hin+eng`) Tesseract 5 OCR and low-confidence warnings on noisy scans.
- **Hybrid Search:** Combines keyword matching (BM25) and semantic vector search (Qdrant + FastEmbed) using Reciprocal Rank Fusion, with date, category, and file-type filters, saved searches, and owner-scoped typo tolerance.
- **Time-Aware RAG Chat:** Answers questions over your files using clickable page citations, resolves relative date queries (*"files uploaded yesterday"*), asks for clarification when queries are ambiguous, and avoids saving broken turns if the LLM fails.
- **User Isolation & Admin Controls:** JWT access/refresh auth, role-based access, per-owner isolation across MongoDB, disk storage, and vector indices, plus safe cascade deletion, notifications, and feedback triage.

---

## Architecture

DocuWise separates user-facing API control from AI computation. Browser traffic communicates strictly with the **Express API Gateway**, while the **FastAPI AI Service** stays internal-only behind a shared `X-Internal-API-Key` header.

```mermaid
flowchart LR
    Client["React + Vite<br/>(:5173)"]
    Express["Express Gateway<br/>(:5000 · JWT & RBAC)"]

    Mongo[("MongoDB<br/>Users, Docs, Chats")]
    Disk[("Disk Uploads<br/>server/uploads")]
    FastAPI["FastAPI AI Service (:8000)<br/>OCR · Chunking · Search · RAG"]

    Qdrant[("Qdrant + RAM BM25<br/>FastEmbed 384-d · RRF")]
    LLM["LLM Provider<br/>Gemini 2.0 / Groq / Ollama"]

    Client -->|"REST / Multipart + JWT"| Express
    Express -->|"Metadata & Chats"| Mongo
    Express -->|"Save / Delete"| Disk
    Express -->|"X-Internal-API-Key"| FastAPI
    Disk -.->|"file_path"| FastAPI
    FastAPI <-->|"Index & Retrieve"| Qdrant
    FastAPI -->|"Grounded Prompts"| LLM
```

**Core Runtime Flows:**

- **Security & Scoping Boundary:** Express validates JWTs, checks document ownership in MongoDB, and passes only scoped `allowed_document_ids` to FastAPI—never exposing the AI service directly to clients.
- **Async Ingestion & Hybrid Search:** Uploads save to `server/uploads` and create a `pending` MongoDB record first, then run asynchronously through text extraction/`hin+eng` OCR, chunking, FastEmbed vector storage in Qdrant, and RAM BM25 indexing fused with RRF at query time.
- **Startup & Deletion Sync:** FastAPI automatically rebuilds its in-memory BM25 index from persisted Qdrant payloads on startup. Document and account deletions coordinate cleanup across MongoDB, disk uploads, Qdrant, and BM25.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 18, Vite, Tailwind CSS 4, React Router, Axios, Lucide Icons, Recharts, `react-markdown` |
| **Backend** | Node.js, Express, Mongoose, MongoDB, Joi, JWT, bcryptjs, Multer, Helmet, Winston |
| **AI Service** | Python 3.10–3.12, FastAPI, Pydantic, Uvicorn, Qdrant, FastEmbed, `rank-bm25`, NumPy |
| **OCR & Parsing** | PyMuPDF (`fitz`), `python-docx`, Tesseract 5 (`pytesseract`), Pillow |
| **LLM Providers** | Google Gemini (`gemini-2.0-flash`), Groq, Ollama |

---

## How Retrieval & RAG Work

1. **Ingestion & OCR:** Uploaded files are validated, stored per user, and processed asynchronously. Digital PDFs, DOCX, and TXT files have their text extracted directly; images and image-heavy PDF pages run through Tesseract 5 (`hin+eng`) using contrast-preserving grayscale preprocessing so Devanagari script stays legible.
2. **Indexing:** Cleaned text is split into overlapping page-aware chunks, embedded locally via FastEmbed (`sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`, 384-d ONNX by default, configurable via `EMBEDDING_MODEL`/`EMBEDDING_DIMENSIONS`), stored in versioned Qdrant collections (aliased to `QDRANT_COLLECTION`) with embedding version metadata, and indexed for BM25 keyword retrieval.
3. **Hybrid Search:** Queries run through both BM25 (handling exact IDs, course codes, and owner-scoped spelling corrections) and Qdrant vector similarity, then fuse via Reciprocal Rank Fusion (RRF). An optional neural CrossEncoder reranker runs when installed and falls back cleanly to RRF order otherwise.
4. **Grounded Chat:** On each turn, the backend attaches server timezone context, the user's recent upload catalog, and recent conversation history. The AI service builds a grounded prompt from retrieved chunks, enforces `[Source N]` citations, and returns structured error codes without polluting chat history if an upstream call fails.

---

## Project Structure

```text
docuwise/
├── client/        # React + Vite frontend
├── server/        # Express API gateway & Mongoose models
├── ai-service/    # FastAPI service (OCR, Qdrant, BM25, RAG) & bundled tessdata
├── scripts/       # Admin CLI utilities (seed-admin, password reset)
└── tests/         # Isolated Node/Vite test suites & legacy integration scripts
```

---

## Getting Started

### Prerequisites

- **Node.js** 18+ (tested on v22)
- **Python** 3.10–3.12
- **MongoDB** 7+ (local service or Docker)
- **Redis** 7+ (local service or Docker — required by BullMQ background ingestion)
- **Tesseract OCR 5.x** on system `PATH` ([UB Mannheim builds for Windows](https://github.com/UB-Mannheim/tesseract/wiki))
- **Gemini API key** from [Google AI Studio](https://aistudio.google.com/) (or Groq / Ollama)

### Installation

```bash
git clone https://github.com/Nilay718/DocuWise.git
cd DocuWise

# Backend dependencies
cd server && npm install

# Frontend dependencies
cd ../client && npm install

# Python AI service dependencies
cd ../ai-service
python -m venv venv
venv\Scripts\activate        # macOS/Linux: source venv/bin/activate
pip install -r requirements.txt
```

### Environment Variables

Copy the template files for each service and fill in your values:

```bash
cp server/.env.example server/.env
cp ai-service/.env.example ai-service/.env
cp client/.env.example client/.env
```

- **Production Secrets & Startup Fail-Closed Rules (`NODE_ENV=production`):**
  - `JWT_SECRET` and `JWT_REFRESH_SECRET` must be distinct strings of at least `32` characters.
  - `AI_SERVICE_API_KEY` must be a non-empty matching secret in both `server/.env` and `ai-service/.env` (blank values fail startup / reject requests fail-closed).
  - `CORS_ORIGIN` must explicitly list allowed `http://` or `https://` origins (wildcard `*` or empty values fail startup).
  - `TRUST_PROXY` defaults to `false`; set it to an explicit proxy hop count (e.g., `1`) when running behind a reverse proxy.
  - `QUEUE_DRIVER` must be `bullmq` and `REDIS_URL` must be a valid `redis://` or `rediss://` URL (setting `QUEUE_DRIVER=inline` or omitting `REDIS_URL` fails startup).
- **Redis & BullMQ Ingestion Configuration:** Configure `REDIS_URL`, `QUEUE_DRIVER` (`bullmq` in dev/prod; `inline` strictly for local Redis-less development/tests), `INGESTION_QUEUE_NAME` (default `docuwise-document-ingestion`), `INGESTION_WORKER_CONCURRENCY` (`2`), `INGESTION_JOB_ATTEMPTS` (`4`), `INGESTION_BACKOFF_MS` (`5000`), and `INGESTION_LOCK_DURATION_MS` (`180000`).
  - Transient network, timeout, and `5xx`/`429` AI errors retry with exponential backoff (`5s` base) while preserving `processing` status; deterministic `4xx` / validation errors fail immediately via `UnrecoverableError`. Documents transition to `failed` only on terminal errors or after final retry exhaustion.
- **Document Storage (`STORAGE_DRIVER=local | s3`):** Defaults to `local` (`UPLOAD_DIR`) so local dev works out of the box. Setting `STORAGE_DRIVER=s3` supports AWS S3, Cloudflare R2, and MinIO (`S3_BUCKET`, `S3_REGION`, optional `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `S3_KEY_PREFIX`). Uploaded files always pass magic-byte, MIME/extension, and DOCX ZIP-bomb checks before S3 persistence, and FastAPI enforces `MAX_FILE_SIZE`, revalidates signatures, and deletes temporary files in `finally`.
- **Shared Upload Storage (`UPLOAD_DIR` for local mode):** When `STORAGE_DRIVER=local` (or serving legacy un-migrated local documents), Express API, the ingestion worker process, and `ai-service` enforce strict `realpath` containment inside `UPLOAD_DIR` and must share access to the same directory.
- **Email Delivery (`EMAIL_PROVIDER`):** Only `none` (default dev/test; delivery skipped without logging tokens) and `webhook` (`EMAIL_WEBHOOK_URL`, optional `EMAIL_WEBHOOK_TOKEN`, `EMAIL_FROM`, `APP_BASE_URL`) are supported. Direct `smtp` is explicitly rejected because no SMTP client library is bundled. Enabling `REQUIRE_EMAIL_VERIFICATION=true` in production requires `EMAIL_PROVIDER=webhook`.
- **LLM Keys:** Add `GEMINI_API_KEY` (or switch `AI_PROVIDER` to `groq` / `ollama`) in `ai-service/.env`.
- Root [.env.example](.env.example) provides a combined reference across services.

### Production Migration Warnings

- **Existing Refresh Sessions Invalidated:** Refresh tokens are now stored as single-use rotated SHA-256 hashes in MongoDB. Pre-existing stateless refresh tokens issued before this upgrade cannot refresh and require users to sign in again.
- **Notification Index Migration:** Before creating the partial unique `uniq_recipient_eventKey_string` index on an existing database, deduplicate only historical records whose `eventKey` is a non-null string (`{ eventKey: { $type: 'string' } }`) — keeping one document per `(recipient, eventKey)` pair while **preserving all `eventKey: null` and non-string notifications** — then drop the legacy index:
  ```javascript
  // Verify duplicates strictly within string eventKeys (never match eventKey: null)
  db.notifications.aggregate([
    { $match: { eventKey: { $type: 'string' } } },
    { $group: { _id: { recipient: '$recipient', eventKey: '$eventKey' }, ids: { $push: '$_id' }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } }
  ]);
  // After removing only redundant string-key duplicates (keeping ids[0] per group):
  db.notifications.dropIndex("recipient_1_eventKey_1");
  ```

- **Previously Stuck Documents Recovery:** Any documents left in `uploaded` or `processing` from an earlier crash or pre-BullMQ deployment are not auto-requeued silently; re-enqueue them from the **Reprocess** button in the UI or via `POST /api/documents/:id/reprocess`.
- **Local-to-S3 Document Migration:** Existing `local` documents continue working alongside new `s3` documents without forced downtime. To migrate historical local uploads to S3/R2/MinIO safely, run `node scripts/migrate-local-to-s3.js --dry-run` first, then execute `node scripts/migrate-local-to-s3.js` (add `--delete-local` only after verifying objects in S3). Re-running the script is idempotent and adopts any already-uploaded matching S3 objects.
- **Multilingual Re-Indexing & Blue/Green Qdrant Alias Migration:** When upgrading `EMBEDDING_MODEL` (e.g., from `BAAI/bge-small-en-v1.5` to `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`), DocuWise isolates embeddings inside versioned collections (`<QDRANT_COLLECTION>__<model>_<dims>`) and blocks mixing incompatible vectors in one collection—even when both are 384 dimensions. Run:
  ```bash
  # 1. Preview pending documents to re-index into the versioned green collection
  node scripts/migrate-index-multilingual.js --dry-run

  # 2. Execute resumable BullMQ background re-indexing (keeps active blue collection online until verified)
  node scripts/migrate-index-multilingual.js            # add --drop-legacy if replacing an un-aliased legacy concrete collection

  # 3. Retry only failed items after resolving per-document errors:
  node scripts/migrate-index-multilingual.js --retry-failed
  ```
  The active `QDRANT_COLLECTION` alias stays on the blue collection until all documents succeed and target point counts are verified; partial/failed runs preserve live search & RAG and resume idempotently without re-processing completed documents.
- **Configurable OCR Languages (`OCR_LANGUAGES`):** Defaults to `hin+eng`. FastAPI validates requested Tesseract language packs on startup (`OCR_VALIDATE_ON_STARTUP=true`) against bundled `ai-service/tessdata/` / system `TESSDATA_PREFIX` and fails startup clearly if a requested `.traineddata` pack is unavailable.
- **Qdrant Server Deployment, Authentication & Snapshots (`APP_ENV=production`):**
  - Production (`APP_ENV=production`) fails closed unless `QDRANT_MODE=server`, `QDRANT_URL` is a valid HTTP(S) URL, and `QDRANT_API_KEY` is non-empty. Set `QDRANT_TIMEOUT` (default `15`s) and optional `QDRANT_PREFER_GRPC`.
  - When `QDRANT_MODE=server`, `ensure_collection()` enforces `keyword` payload indexes on `owner_id` and `document_id`, chunk IDs are deterministic UUIDv5 keys (`document_id:chunk_index`) with stale-chunk pruning on reprocess, and BM25 reads live scoped chunks directly from Qdrant (`BM25_BACKEND=auto`), removing single-worker RAM split-brain so `uvicorn` can run with multiple workers.
  - **Backup & Snapshot Restoration (Qdrant Server HTTP API):**
    ```bash
    # Start pinned Qdrant Server (v1.21.0) with API key auth
    docker run -d --name docuwise-qdrant -p 6333:6333 -p 6334:6334 ^
      -e QDRANT__SERVICE__API_KEY=your-strong-qdrant-api-key ^
      -v qdrant_storage:/qdrant/storage qdrant/qdrant:v1.21.0

    # Create a point-in-time collection snapshot
    curl -X POST "http://localhost:6333/collections/docuwise_chunks/snapshots" ^
      -H "api-key: your-strong-qdrant-api-key"

    # Restore from a snapshot file onto a Qdrant Server instance
    curl -X POST "http://localhost:6333/collections/docuwise_chunks/snapshots/upload" ^
      -H "api-key: your-strong-qdrant-api-key" ^
      -F "snapshot=@./docuwise_chunks.snapshot"
    ```

### Running with Docker Compose

DocuWise ships production-oriented container definitions ([server/Dockerfile](server/Dockerfile), [ai-service/Dockerfile](ai-service/Dockerfile), [docker-compose.yml](docker-compose.yml)) that run the Express API (`api`), standalone BullMQ worker (`worker`), FastAPI AI service (`ai-service`), MongoDB (`mongo:7`), Redis (`redis:7-alpine`), and authenticated Qdrant Server (pinned to `qdrant/qdrant:v1.21.0`) on an isolated bridge network (`docuwise-net`).

1. **Create your Docker environment file** (never commit `.env.docker`):

   ```bash
   cp .env.docker.example .env.docker
   # Replace JWT_SECRET, JWT_REFRESH_SECRET, AI_SERVICE_API_KEY, QDRANT_API_KEY, and GEMINI_API_KEY
   ```

2. **Build and start the stack:**

   ```bash
   docker compose --env-file .env.docker build
   docker compose --env-file .env.docker up -d
   ```

3. **Monitor status, health checks, and logs:**

   ```bash
   docker compose --env-file .env.docker ps
   docker compose --env-file .env.docker logs -f api worker ai-service
   curl http://localhost:5000/api/health
   ```

4. **Graceful shutdown and persistence:**

   ```bash
   # Graceful SIGTERM stop (drains HTTP requests & BullMQ worker locks, preserves volumes)
   docker compose --env-file .env.docker down
   ```

- **Networking & Service Addresses:** Inside Compose, Express/Worker reach MongoDB at `mongodb://mongodb:27017/docuwise`, Redis at `redis://redis:6379`, and FastAPI at `http://ai-service:8000`; FastAPI connects to Qdrant Server (`v1.21.0`) at `http://qdrant:6333` using `QDRANT_API_KEY`. Only `api` exposes port `${API_PORT:-5000}` on the host by default.
- **Graceful shutdown and persistence:** Data survives container restarts across five named volumes: `mongo_data`, `redis_data` (with AOF enabled), `qdrant_data`, `docuwise_uploads` (shared at `/app/uploads` across `api`, `worker`, and `ai-service` under UID/GID `10001`), and `ai_model_cache` (FastEmbed ONNX cache). Add `--volumes` only if you want to wipe persistent data (`docker compose down -v`).

#### Distributed Rate Limiting & Failure Policies

Express uses `express-rate-limit` backed by a shared Redis store (`rate-limit-redis` + single non-blocking `ioredis` client with `enableOfflineQueue: false`) when `RATE_LIMIT_STORE=redis` or `auto` with Redis enabled (`NODE_ENV=production` fails closed if `RATE_LIMIT_STORE=memory`, `REDIS_URL` is missing, or auth/AI policies are weakened):

- **Shared Replicas & Distinct Prefixes:** All `api` instances share counters via `${RATE_LIMIT_REDIS_PREFIX:-docuwise:rl:}{general,auth,ai}:`. `generalLimiter` and `authLimiter` key by `req.ip` governed strictly by `TRUST_PROXY` (`false` ignores spoofed `X-Forwarded-For`; set `1` when behind a single trusted reverse proxy). `aiLimiter` (uploads, search, summarize, reprocess, RAG chat) keys by authenticated user ID with client-IP fallback.
- **Per-Limiter Redis Failure Policy:**
  - `generalLimiter` (`RATE_LIMIT_GENERAL_FAILURE_POLICY=fail-open` default): Logs a throttled error and allows non-auth API/health traffic so transient Redis outages do not fail container health checks.
  - `authLimiter` & `aiLimiter` (`fail-closed` default): Fail fast and return HTTP `503` (`RATE_LIMIT_UNAVAILABLE` with `Retry-After`) during Redis outages so authentication and AI endpoints never silently become unrestricted. Both recover automatically when Redis reconnects.

#### Connecting & Deploying the Frontend

The React frontend is intentionally not containerized and is built into static assets using Vite:

- **Production Build Output:** Run `npm --prefix client run build` to generate the static bundle under `client/dist/` (HTML, JS/CSS bundles, and assets).
- **Static Hosting Requirements:** Serve `client/dist/` from any static host or reverse proxy (Nginx, Caddy, Cloudflare Pages, Netlify, Vercel, or S3 + CloudFront) configured with SPA history fallback (`try_files $uri /index.html;` or equivalent rewrite) so client-side routes (`/login`, `/documents`, `/chat`, `/search`, `/admin/*`) resolve on refresh.
- **API Base URL (`VITE_API_URL`):** Vite bakes `VITE_API_URL` into the bundle at build time (via `client/.env` or build environment variables):
  - For separate static-host deployment, set `VITE_API_URL` to the public URL of the Express API (for example, `https://api.example.com/api` or `http://localhost:5000/api` when testing locally against the Dockerized API).
  - When a reverse proxy serves both `client/dist/` and proxies `/api` on the same domain to the `api` container (`:5000`), `VITE_API_URL` can be `/api` (or omitted, defaulting to `/api` in `axiosClient.js`).
- **Dockerized API CORS & Proxy Alignment:** Ensure `CORS_ORIGIN` in `.env.docker` explicitly includes the exact scheme/host/port where users load the frontend (for example `http://localhost:5173` for `vite dev` / `vite preview`, or `https://app.example.com`), and set `TRUST_PROXY` to the proxy hop count (e.g., `1`) when TLS terminates in front of the `api` container.

### Running Locally

Start MongoDB and Redis first (e.g., via Docker), then launch the AI service, Express API, standalone BullMQ worker, and React frontend in separate terminals:

```bash
# Infrastructure
docker run -d --name docuwise-mongo -p 27017:27017 mongo:7
docker run -d --name docuwise-redis -p 6379:6379 redis:7-alpine

# 1. AI Service (:8000) — keep single worker when QDRANT_MODE=local
cd ai-service
venv\Scripts\activate
uvicorn main:app --port 8000

# 2. Express API Gateway (:5000) — HTTP producer only (runs no worker)
cd server
npm run dev                  # or: npm run dev:mem for in-memory MongoDB

# 3. Document Ingestion Worker (separate Node.js process consuming BullMQ jobs)
cd server
npm run worker               # or: npm run dev:worker for auto-reload

# 4. React Frontend (:5173)
cd client
npm run dev
```

#### OCR Language Data

English (`eng.traineddata`) and Hindi (`hin.traineddata`) Tesseract models are bundled in `ai-service/tessdata/` and loaded automatically. Both files come unmodified from [tesseract-ocr/tessdata](https://github.com/tesseract-ocr/tessdata) under the Apache License 2.0 ([ai-service/tessdata/LICENSE](ai-service/tessdata/LICENSE)). Additional languages can be enabled by placing their `.traineddata` files in `ai-service/tessdata/`.

#### Admin CLI Helpers

With `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` configured in `server/.env`:

```bash
node scripts/seed-admin.js
# or to reset an existing admin password:
npm --prefix server run reset-admin-password
```

---

## Testing & Verification

### Frontend Checks

```bash
npm --prefix client run lint
npm --prefix client run build
```

### Automated Test Suites (Isolated / In-Memory)

The repo includes 24 isolated automated suites covering backend APIs (`MongoMemoryServer`), FastAPI/Qdrant retrieval (`httpx` ASGI + temp Qdrant), and frontend SSR/UI flows using synthetic fixtures and mocked LLM calls:

<details>
<summary>View all 24 isolated test commands</summary>

```bash
# Node backend (from repo root)
node tests/auth_session_security_test.mjs
node tests/cross_user_isolation_test.mjs
node tests/document_deletion_cascade_test.mjs
node tests/document_processing_failure_test.mjs
node tests/node_chat_time_and_errors_test.mjs
node tests/chat_catalog_discovery_test.mjs
node tests/node_search_filters_test.mjs
node tests/search_fixes_regression.mjs
node tests/admin_rbac_feedback_test.mjs
node tests/admin_user_deletion_test.mjs
node tests/client_transport_resilience_test.mjs
node tests/phase2a_fixes_regression.mjs

# Vite SSR / UI flows (from repo root)
node tests/chat_page_ui_test.mjs
node tests/core_ui_flows_test.mjs
node tests/search_page_ui_test.mjs
node tests/admin_user_deletion_frontend_test.mjs

# Python AI service (from ai-service/ with venv active)
python test_internal_auth_validation.py
python test_document_deletion_regression.py
python test_extraction_chunking_unit.py
python test_rag_regression.py
python test_search_regression.py
python test_user_cleanup_regression.py
python test_startup_bm25_rebuild.py
python test_phase2a_regression.py
```

</details>

> **Note:** Legacy scripts inside `tests/` (such as `integration_test.mjs`, `reprocess_test.mjs`, and `*_regression.mjs`) connect directly to `localhost:5000` / local MongoDB and mutate live data—only run those against a disposable dev database. `ai-service/test_ocr_regression.py` calls a live LLM and expects a local `ai-service/test_fixtures/handwritten_declaration.jpeg` sample.
>
> **Live E2E & Staging Status:** Local full-stack browser end-to-end flows (six-service Docker Compose stack + live Vite frontend + MongoDB + Redis/BullMQ + Qdrant + OCR + live Gemini API chat/citations) and automated isolated suites are verified; external cloud staging integrations (live AWS S3, Cloudflare R2, and production email webhooks) remain unverified pending cloud credentials.

---

## Known Limitations

- **Direct SMTP Email Not Bundled:** Password reset and email verification support `EMAIL_PROVIDER=webhook` or `none`; direct SMTP requires adding an SMTP transport package and credentials.
- **Redis Test Mode Default:** Isolated unit/integration runs (`NODE_ENV=test` with `RATE_LIMIT_STORE=auto`) use `MemoryStore` unless `RATE_LIMIT_STORE=redis` is explicitly set, keeping CI Redis-free while production requires Redis.
- **Local Disk Mode Requires Shared `UPLOAD_DIR`:** While `STORAGE_DRIVER=s3` removes cross-service disk sharing for new/migrated documents via AWS S3, Cloudflare R2, or MinIO, running with `STORAGE_DRIVER=local` (or serving un-migrated legacy local documents) still requires Express API, worker, and FastAPI to share the `UPLOAD_DIR` path.
- **Single-Worker Embedded Qdrant (Default Local Dev):** When `QDRANT_MODE=local`, embedded Qdrant locks `./qdrant_data` and restricts Uvicorn to `workers=1`. Production deployments use `QDRANT_MODE=server` with `QDRANT_API_KEY`, payload indexes, and shared Qdrant-backed BM25 for multi-worker FastAPI scaling.
- **2,000-Document Request Cap:** Search allowlists and chat upload catalogs are capped at 2,000 document IDs per request.
- **No Neural CrossEncoder by Default:** `sentence-transformers` is left optional in `ai-service/requirements.txt` to keep setup lightweight; when absent, `RerankerService` uses a deterministic evidence-aware fallback reranker over upstream RRF candidates rather than neural cross-encoding.

---

## License & Credits

- **Project Code:** Published without an open-source license grant yet (all rights reserved pending team agreement).
- **Bundled Tesseract Models:** `eng.traineddata` and `hin.traineddata` are redistributed under the Apache License 2.0 ([ai-service/tessdata/LICENSE](ai-service/tessdata/LICENSE)).

Maintained as a portfolio project by **Nilay Ranjan** ([github.com/Nilay718/DocuWise](https://github.com/Nilay718/DocuWise)).

