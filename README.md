# DocuWise

**AI-Powered Personal Document Workspace, Document Studio, Hybrid Search & Grounded RAG Assistant**

DocuWise helps students, researchers, professionals, freelancers, and business teams organize files into a private workspace vault, create and annotate documents directly in the browser, search across bilingual archives with hybrid retrieval, and get verifiable AI answers backed by clickable page citations.

It is designed around strict tenant isolation, resilient async processing, and verifiable evidence—solving the core failures of naive file-chat wrappers (ungrounded hallucinations, mixed tenant indexes, dropped background jobs, and brittle LLM error handling).

---

## Key Features

- **Personal Workspaces & Auth Isolation:** Every user operates inside an isolated Personal Workspace (`Workspace` + `WorkspaceMember`), protected by HS256 JWT access tokens, single-use rotated SHA-256 refresh tokens with family reuse detection, RBAC, optional webhook email verification/password reset, and server-side ownership scoping across MongoDB, storage, BullMQ, and Qdrant.
- **Upload Validation, Deduplication & Async Ingestion:** Multi-file uploads up to 50 MB pass magic-byte, MIME/extension, and Office ZIP-bomb inspection before persistence, detect per-workspace SHA-256 duplicates, and process reliably through Redis + BullMQ workers with stage telemetry (`queued`, `extracting`, `embedding`, `indexing`, `completed`), deletion tombstones, and safe reprocessing.
- **Multi-Format Parsing & Bilingual OCR:** Supports **PDF, DOCX, XLSX, PPTX, MD, CSV, TXT, JPG, JPEG, and PNG** with layout-aware text extraction and grayscale-preserving English + Hindi (`hin+eng`) Tesseract 5 OCR with low-confidence warnings on noisy or handwritten scans.
- **Organization & Discovery:** Workspace-scoped **Folders (Collections)** (non-empty delete safely unfiles docs), normalized **Custom Tags**, **Saved Searches** (including Unfiled filtering), **Bulk Operations** (bulk move, bulk tag, bulk delete), `Ctrl+K` **Global Quick Search**, and storage analytics tracking active and historical revisions.
- **Hybrid AI Search:** Combines keyword search (`BM25Okapi` via Qdrant payload scrolling in server mode) and multilingual vector similarity (`FastEmbed` + `Qdrant`) via Reciprocal Rank Fusion (`RRF`), identifier-preserving matching, deterministic evidence-aware reranking, mode/type/folder/tag filters, and typo tolerance.
- **Document-Scoped AI Chat & Citations:** Supports full-vault or single/multi-document scoped Q&A, server-clock relative date reasoning (*"files uploaded yesterday"*), clarification chips for ambiguous entities, bounded conversation history budgets, clickable `[Source N]` page citations opening exact folio pages, automatic abstention on insufficient evidence, and prompt-injection delimiter neutralization.
- **Persisted Summaries & Key Takeaways:** Generates and caches concise document summaries and key takeaways with multi-section sampling for long documents and automatic cache invalidation when a new Studio revision is saved.
- **Document Studio, Revisions & PDF Annotations:** Create blank documents or edit existing `DOCX` (TipTap rich text), `MD` (GFM split live preview), `TXT`, `CSV`, and multi-sheet `XLSX` spreadsheets; track full revision history with optimistic concurrency (`expectedRevisionNumber`) and restore; annotate PDFs (highlight, area, note) and export annotated PDFs or converted formats; polish passages with an 8-action **AI Writing Assistant** (Accept/Reject preview).
- **AI Error Resilience & Rate Limiting:** Bounded `429 Retry-After` jittered retries, empty-response guards, `502`/`503`/`504`/`429` error taxonomy across Chat, Search, Summarize, and Writing Assist, plus Redis-backed distributed API/auth/AI rate limiting.

---

## Architecture

DocuWise strictly separates user-facing API control from background ingestion and AI computation. Browser traffic communicates solely with the **Express API Gateway** (`:5000`); the **FastAPI AI Service** (`:8000`) stays internal-only behind constant-time `X-Internal-API-Key` validation.

```mermaid
flowchart LR
    Client["React 18 + Vite SPA<br/>Workspace · Studio · Chat"]
    API["Express API Gateway (:5000)<br/>JWT · CORS · Redis Rate Limits"]
    Worker["BullMQ Ingestion Worker<br/>Retries · Tombstones"]

    Mongo[("MongoDB 7<br/>Users, Workspaces, Docs, Revisions")]
    Redis[("Redis 7<br/>Queues · Rate Limits · AI Locks")]
    Storage[("Storage Driver<br/>Local UPLOAD_DIR or S3 / R2 / MinIO")]

    AI["FastAPI AI Service (:8000)<br/>OCR · Studio · Hybrid Search · RAG"]
    Qdrant[("Qdrant v1.21.0 + Shared BM25<br/>Multilingual 384-d Aliased Vectors")]
    LLM["LLM Provider<br/>Gemini / Groq / Ollama"]

    Client -->|"REST / Multipart + JWT"| API
    API -->|"Metadata, Workspaces & Chats"| Mongo
    API <-->|"Enqueue · Locks · RL Counters"| Redis
    Redis -->|"Durable Jobs"| Worker
    Worker -->|"Process / Sync"| AI
    API -->|"X-Internal-API-Key"| AI
    API <-->|"Persist / Stream"| Storage
    Storage -.->|"Read Object / File"| AI
    AI <-->|"Indexed Search & Payloads"| Qdrant
    AI -->|"Grounded Prompts"| LLM
```

**Core Runtime Flows:**

- **Strict Tenancy Boundary:** Express validates JWTs, resolves `req.workspaceContext`, enforces ownership in MongoDB, and forwards explicit `owner_id`, `workspace_id`, and `allowed_document_ids` to FastAPI (switching to indexed `owner_id` + server-side filtering above 2,000 docs).
- **Resilient Ingestion & Multi-Replica Safety:** Uploads and Studio edits enqueue idempotent BullMQ jobs. During `/process`, FastAPI coordinates per-document Redis distributed locks (`AI_REQUIRE_DISTRIBUTED_LOCK`), checks Redis deletion tombstones, extracts text/OCR, and upserts deterministic UUIDv5 Qdrant points while pruning stale tail chunks.
- **Hybrid Search & Grounding:** Queries run across Qdrant vectors (`paraphrase-multilingual-MiniLM-L12-v2`) and Qdrant-backed BM25 in server mode (`BM25_BACKEND=auto`), fuse via RRF, wrap retrieved text inside `<document_evidence>` boundaries, and verify every inline `[Source N]` citation before persistence.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 18, Vite, Tailwind CSS 4, React Router, Axios, TipTap (`@tiptap/*`), PDF.js (`pdfjs-dist`), `react-markdown`, `remark-gfm`, Lucide Icons |
| **Backend & Worker** | Node.js (v22), Express 4, Mongoose 8, MongoDB 7, BullMQ, Redis (`ioredis`, `rate-limit-redis`), `@aws-sdk/client-s3`, Joi, JWT, Multer, Helmet, Winston |
| **AI Service** | Python 3.12, FastAPI, Pydantic, Uvicorn, Qdrant (`v1.21.0`), FastEmbed (ONNX), `rank-bm25`, Evidence-aware reranking |
| **Formats & OCR** | PyMuPDF (`pymupdf`), `python-docx`, `openpyxl`, `python-pptx`, Tesseract 5 (`pytesseract`, `hin+eng`), Pillow |
| **LLM Providers** | Google Gemini (`google-genai`; configurable `GEMINI_MODEL`, default `gemini-2.0-flash`, live-verified with `gemini-3.5-flash-lite`), Groq, Ollama |
| **Infrastructure & CI** | Docker & Docker Compose, GitHub Actions CI |

---

## Project Structure

```text
docuwise/
├── client/                    # React 18 + Vite SPA (lazy-routed Vault, Studio, Search, Chat, Admin)
├── server/                    # Express API gateway, BullMQ worker, Mongoose models & CLI utilities
│   └── src/cli/               # seedAdmin, resetAdminPassword, migrateLocalToS3, migrateIndexMultilingual, migratePersonalWorkspaces
├── ai-service/                # FastAPI microservice (OCR, Studio builders, Qdrant/BM25 search, RAG) & tessdata/
├── tests/                     # Isolated Node/MongoMemoryServer, Vite SSR & Redis integration suites
├── docker-compose.yml         # 6-service stack (mongodb, redis, qdrant, ai-service, api, worker)
└── .github/workflows/ci.yml   # GitHub Actions CI (client lint/build, Node/SSR, Python, Docker, Redis)
```

---

## Installation & Configuration

### Prerequisites

- **Docker Engine + Docker Compose** (recommended for full-stack execution)
- **For local non-Docker dev:** Node.js 18+ (tested on v22), Python 3.10–3.12, MongoDB 7+, Redis 7+, and Tesseract OCR 5.x on `PATH` ([Windows builds](https://github.com/UB-Mannheim/tesseract/wiki))
- **Gemini API key** from [Google AI Studio](https://aistudio.google.com/) (or Groq / Ollama)

### Option A: Running with Docker Compose (Recommended)

DocuWise runs cleanly across six services (`mongodb`, `redis`, `qdrant:v1.21.0`, `ai-service`, `api`, `worker`) sharing isolated volumes (`mongo_data`, `redis_data`, `qdrant_data`, `docuwise_uploads`, `ai_model_cache`).

1. **Create `.env.docker` from the template** (never commit secrets):

   ```bash
   cp .env.docker.example .env.docker
   # Set strong secrets for: JWT_SECRET, JWT_REFRESH_SECRET, AI_SERVICE_API_KEY, QDRANT_API_KEY, and GEMINI_API_KEY
   ```

2. **Build and start the stack:**

   ```bash
   docker compose --env-file .env.docker build
   docker compose --env-file .env.docker up -d
   ```

3. **Verify health & logs:**

   ```bash
   docker compose --env-file .env.docker ps
   curl http://localhost:5000/api/health
   docker compose --env-file .env.docker logs -f api worker ai-service
   ```

4. **Serve the frontend (`client/` is static, not containerized):**

   ```bash
   # Development mode (proxies /api to http://localhost:5000 automatically)
   npm --prefix client install
   npm --prefix client run dev

   # Production static bundle (outputs to client/dist/)
   # Set VITE_API_URL in client/.env (e.g., https://api.example.com/api or /api behind a reverse proxy)
   npm --prefix client run build
   ```

   Ensure `CORS_ORIGIN` in `.env.docker` includes the exact frontend origin (e.g. `http://localhost:5173`), and configure static hosts with SPA fallback (`try_files $uri /index.html;`).

5. **Graceful stop (preserves volumes):**

   ```bash
   docker compose --env-file .env.docker down
   ```

### Option B: Local Development Setup

```bash
git clone https://github.com/Nilay718/DocuWise.git
cd DocuWise

cd server && npm install
cd ../client && npm install
cd ../ai-service
python -m venv venv
venv\Scripts\activate        # macOS/Linux: source venv/bin/activate
pip install -r requirements.txt

cp ../server/.env.example ../server/.env
cp .env.example .env
cp ../client/.env.example ../client/.env
```

Start MongoDB & Redis, then run each service in its own terminal:

```bash
# Terminal 1: FastAPI AI Service (:8000, single worker in QDRANT_MODE=local)
cd ai-service && uvicorn main:app --port 8000

# Terminal 2: Express API Gateway (:5000)
cd server && npm run dev

# Terminal 3: BullMQ Document Ingestion Worker
cd server && npm run worker

# Terminal 4: React + Vite Frontend (:5173)
cd client && npm run dev
```

### Key Configuration & Security Rules

- **Production Fail-Closed Rules (`NODE_ENV=production` / `APP_ENV=production`):**
  - Distinct 32+ char `JWT_SECRET` & `JWT_REFRESH_SECRET`; matching non-placeholder `AI_SERVICE_API_KEY`; explicit non-wildcard `CORS_ORIGIN` / `CORS_ORIGINS`.
  - `QUEUE_DRIVER=bullmq`, `RATE_LIMIT_STORE=redis`, valid `REDIS_URL`, `QDRANT_MODE=server`, and non-empty `QDRANT_API_KEY`.
  - `RATE_LIMIT_MAX` defaults to `1000` (15m general API window), while stricter limits guard auth (`AUTH_RATE_LIMIT_MAX=20`, fail-closed on Redis outage) and AI/upload endpoints (`AI_RATE_LIMIT_MAX=30`, fail-closed).
- **Document Storage (`STORAGE_DRIVER=local | s3`):** Defaults to `local` (`UPLOAD_DIR`). Supports AWS S3, Cloudflare R2, and MinIO (`S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `S3_KEY_PREFIX`, `S3_TIMEOUT_MS` / `S3_TIMEOUT`).
- **Email & Auth Security:** Supports `EMAIL_PROVIDER=resend | webhook | none` (`RESEND_WEBHOOK_ENABLED=false` by default). Production with `EMAIL_PROVIDER=resend` requires non-placeholder `RESEND_API_KEY`, valid non-`.local` `EMAIL_FROM` (e.g., `onboarding@resend.dev` for sandbox tests or your verified custom domain), and a distinct 32+ char `EMAIL_PAYLOAD_ENCRYPTION_KEY` when `QUEUE_DRIVER=bullmq`. Temporary links inside BullMQ jobs are AES-256-GCM encrypted (`removeOnComplete: true`) and never logged cleanly.
- **Admin CLI & Migrations** (with `server/.env` or inside the `api` container):
  ```bash
  npm --prefix server run seed-admin
  npm --prefix server run reset-admin-password
  npm --prefix server run migrate:workspaces -- --dry-run
  npm --prefix server run migrate:local-to-s3 -- --dry-run
  npm --prefix server run migrate:multilingual -- --dry-run
  ```
- **OCR Language Data (`OCR_LANGUAGES=hin+eng`):** English and Hindi Tesseract 5 models are bundled under `ai-service/tessdata/` ([Apache 2.0 LICENSE](ai-service/tessdata/LICENSE)) and validated on startup (`OCR_VALIDATE_ON_STARTUP=true`).

---

## Testing & CI Coverage

The repository contains **46 Node `.mjs` test files** in `tests/` and **21 Python `test_*.py` files** in `ai-service/`. GitHub Actions CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs:

- **`client-check`**: ESLint (`npm --prefix client run lint`) + production Vite build (`npm --prefix client run build`).
- **`node-tests`**: **34** isolated Node.js, `MongoMemoryServer`, and Vite SSR test suites covering Batches 0–5, stabilization fixes, transactional email delivery/webhooks, auth/RBAC, rate-limit logic, deletion cascades, BullMQ queues/workers, S3/reindexing logic, and UI rendering.
- **`redis-tests`**: **1** live Redis 7 distributed rate-limit integration suite (`tests/p1_batch3_live_redis_rate_limit_test.mjs`).
- **`python-tests`**: **20** Python AI suites (`19` on default `hin+eng` + multilingual FastEmbed config + `1` BGE-small backward-compatibility run of `ai-service/test_search_regression.py`).
- **`docker-build`**: `docker compose --env-file .env.docker.example config -q` + image builds for `api`, `worker`, and `ai-service`.

Run checks locally:

```bash
npm --prefix client run lint
npm --prefix client run build
docker compose --env-file .env.docker.example config -q
node tests/stabilization_fixes_test.mjs
cd ai-service && python test_stabilization_fixes.py
```

---

## Live Demonstration Walkthrough (5–7 Minutes)

> **Tip when using Gemini Free Tier (~15 RPM):** Space consecutive AI actions (Summarize, AI Writing Assist, Chat turns) by 2–3 seconds to avoid upstream quota `429` bursts.

1. **Auth & Workspace Vault (`/register` -> `/documents`):** Sign in or create an account; open **Documents** and show folder creation, custom tags, and live ingestion status (`Pending` -> `Processed`) after uploading a multi-format file or scanned Hindi/English document.
2. **Global Quick Search & Hybrid Search (`Ctrl+K` -> `/search`):** Press `Ctrl+K` to jump to a document, then open **Search** to run a `Hybrid` query with `Folder` / `Tag` / `File Type` filters and show highlighted excerpts + in-place Preview modal.
3. **Persisted Summary (`/documents/:id`):** Click **Generate summary** to display the grounded summary + key takeaways; refresh the browser to show persistence across reloads.
4. **Document Studio & PDF Annotations (`/studio/new` & `/documents/:id/edit`):**
   - Create a Markdown or DOCX document in a chosen folder, demonstrate live Markdown GFM table preview, highlight text to run **AI Writing Assistant (`Fix Grammar`)** -> Accept -> Save Revision (`v2`), and inspect **Revision History & Restore**.
   - Open an uploaded PDF in Studio (`Annotate`) to add a Highlight/Note annotation and export the **Annotated PDF**.
5. **Grounded AI Chat, Citation Navigation & Abstention (`/chat`):**
   - Start a scoped or vault-wide session, ask a factual question, click the `[Source N]` citation card to jump straight to `?page=N` with the blue Citation Banner, ask a follow-up question, and finish with an out-of-scope question demonstrating `Insufficient Evidence` abstention with zero citations.

---

## Known Limitations

- **External Cloud Integrations Unverified in Remote Staging:** Live AWS S3, Cloudflare R2, and live inbox email delivery via Resend require external cloud/domain credentials and verified DNS (`SPF`/`DKIM`/`DMARC`); CI verifies these paths with mocks/MinIO tests. Keep `EMAIL_PROVIDER=none` (`REQUIRE_EMAIL_VERIFICATION=false`) for local dev without a domain, or use `onboarding@resend.dev` strictly for single-account Resend sandbox tests.
- **Direct SMTP Email Not Bundled:** Transactional email supports `EMAIL_PROVIDER=resend | webhook | none`; raw SMTP (`nodemailer`) is intentionally excluded for container portability and webhook/bounce tracking.
- **Single-Worker Embedded Qdrant (`QDRANT_MODE=local`):** Local disk mode locks `./qdrant_data` and requires single-worker Uvicorn; production deployments must use `QDRANT_MODE=server`.
- **Optional Neural CrossEncoder:** `sentence-transformers` is optional in `ai-service/requirements.txt` to keep Docker images lean; when omitted, `RerankerService` uses deterministic evidence-aware reranking over RRF results.
- **Future Scope (Beyond Batches 0–5):** Shared Team Workspaces / member invitations (`owner`/`editor`/`viewer` collaboration UI), usage billing/quotas, and SSE token streaming for chat responses remain planned post-V1 work.

---

## License & Credits

- **Project Code:** Portfolio & academic major project by **Nilay Ranjan** ([github.com/Nilay718/DocuWise](https://github.com/Nilay718/DocuWise)); no open-source license is granted at this time.
- **Bundled Tesseract Models:** `eng.traineddata` and `hin.traineddata` from [tesseract-ocr/tessdata](https://github.com/tesseract-ocr/tessdata) under the Apache License 2.0 ([ai-service/tessdata/LICENSE](ai-service/tessdata/LICENSE)).
