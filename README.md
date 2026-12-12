# DocuWise: AI-Powered Intelligent Document Management and Knowledge Assistant

> **Upload → Process → Understand → Organize → Search → Ask → Answer**

DocuWise is an owner-isolated Document Management System (DMS) paired with a hybrid lexical-semantic retrieval engine and citation-grounded conversational RAG assistant across a decoupled three-tier architecture (React + Vite SPA, Node.js/Express API Gateway, and Python FastAPI AI Microservice).

---

## 1. Overview & Problem Statement

Institutional offices, research groups, and students regularly manage mixed archives of PDFs, DOCX files, plain text notes, and scanned images (English and Hindi/Devanagari). Conventional systems and generic chatbots exhibit five practical gaps that DocuWise addresses:

- **Lexical–Semantic Retrieval Gap:** Keyword engines miss conceptual paraphrases, while dense vector search alone often blurs rare identifiers, course codes, or exact alphanumeric strings.
- **Ungrounded LLM Responses & Error Conflation:** Standalone LLM chats cannot cite verifiable document page numbers, isolate archives per owner, or distinguish missing evidence from upstream API outages without corrupting conversation threads.
- **Temporal & Discovery Blindness:** Stateless RAG pipelines lack server-side IANA timezone context and upload-date catalogs, causing relative temporal queries (*"summarizing files uploaded yesterday"*) to fail across timezone boundaries.
- **Degraded Bilingual Scanned OCR:** Naive 1-bit binarization fractures Devanagari *Matras* and ligatures and ingests noisy handwriting without quality caveats.
- **Isolation & Lifecycle Atomicity Gaps:** Deleting a single document or removing a user account must atomically clean MongoDB metadata, disk files, Qdrant vectors, and in-memory BM25 indices without leaving orphaned artifacts or exposing cross-user resource existence.

---

## 2. Key Features

- **Workspace & UX Flows:** Editorial Landing Page (`/` when signed out), Interactive First-Run Onboarding (`/welcome`), Hybrid Workspace (`/` when signed in), Analytics Dashboard, Document Vault (Grid/List toggle, live status polling, multi-select bulk deletion), Document Detail Preview/Summarize/Reprocess, Saved Searches, Citation-Linked Chat, Feedback, and Admin Consoles.
- **Dual-Theme Design System:** Archival Warm Paper Light Mode (`#F7F4EE`) and Charcoal Navy Dark Mode (`#0F141B`) persisted under `localStorage` (`docuwise-theme`) with reduced-motion support.
- **Multi-Format Ingestion & Bilingual OCR:** Accepts PDF, DOCX, TXT, JPEG, and PNG files up to `50 MB`; applies 3-variant grayscale-preserving Tesseract 5 (`hin+eng`) OCR across scanned/image pages and propagates `ocr_quality_warning` flags when average confidence falls below `70%`.
- **Two-Stage Hybrid Search:** Supports Keyword (Unicode/identifier-aware `BM25Okapi`), Semantic (`BAAI/bge-small-en-v1.5` in Qdrant), and Hybrid modes fused via Reciprocal Rank Fusion (`RRF`, `k=60`), scoped Damerau-Levenshtein spelling tolerance, pure/strict identifier BM25 confirmation, category/`fileType`/`dateFrom`–`dateTo` filters, `>=100`-candidate pagination pool, and graceful CrossEncoder fallback.
- **Time-Aware Grounded RAG & Summarization:** Resolves authoritative server IANA `timeContext` and an up-to-`2,000`-document upload catalog (`uploaded_local_date`), supports clarification rounds, links answers via clickable page citation cards, defers database persistence on upstream LLM errors (`504`/`503`/`502`), and guarantees deterministic same-millisecond turn ordering (`{ createdAt: 1, _id: 1 }`).
- **Security, RBAC & Atomic Governance:** JWT (`15m` access / `7d` refresh rotation), `bcryptjs` (cost 12), Joi `.unknown(false)` + Pydantic `extra="forbid"`, Helmet + tiered IP rate limiting, uniform `404` anti-enumeration across owned resources, fail-closed `X-Internal-API-Key` HMAC authentication, single-document retryable AI/disk cleanup (`UPLOAD_DIR` containment), lease-locked admin bulk user cascade deletion (`admin_deletion_locks`), deduplicated notifications, and PII-sanitized feedback triage.

---

## 3. System Architecture

Browser clients talk strictly to the Express API Gateway (`:5000`); the FastAPI AI Service (`:8000`) is internal-only and protected by constant-time `hmac.compare_digest` verification of `X-Internal-API-Key`.

```text
+-----------------------------------------------------------------------------+
|                        Client SPA (React 18 + Vite :5173)                   |
|  Landing / Welcome / Home Hybrid Workspace / Vault / Search / Chat / Admin  |
|  Axios Bearer Auth + Single-Shot 401 Refresh | Light (#F7F4EE) / Dark UI    |
+--------------------------------------+--------------------------------------+
                                       | REST / JSON / Multipart (JWT)
                                       v
+-----------------------------------------------------------------------------+
|                    Express.js API Gateway (Node.js :5000)                   |
|  Helmet | CORS | Tiered Rate Limits | Joi Strict Validation | Uniform 404   |
|  Auth, Docs, Search, Chat, Notifications, Feedback, Admin Cascade Controls  |
|  setImmediate Ingestion + 409 Reprocess Lock | MongoDB Leases (30s TTL)     |
+--------------------+---------------------------------------+----------------+
                     | Mongoose ODM                          | HTTP +
                     v                                       | X-Internal-API-Key
+------------------------------------+                       v
| MongoDB (6 Collections + Locks)    |    +-----------------------------------+
| User, Document, ChatSession,       |    | FastAPI AI Microservice (:8000)   |
| ChatMessage, Feedback,             |    | PyMuPDF / python-docx / Tesseract |
| Notification + Server Disk Uploads |    | FastEmbed ONNX (BAAI/bge-small)   |
+------------------------------------+    | Local Qdrant (./qdrant_data)      |
                                          | RAM BM25Okapi (Rebuilt at Boot)   |
                                          | Gemini 2.0 Flash / Groq / Ollama  |
                                          +-----------------------------------+
```

On FastAPI startup (`ai-service/main.py`), `vector_store.get_all_chunks_by_document()` scans persisted Qdrant chunk payloads to rebuild the in-memory `BM25Okapi` corpus automatically.

---

## 4. Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React `18.2.0`, Vite `5`, Tailwind CSS `4`, React Router `6`, Axios, Lucide React, Recharts, `react-markdown` |
| **Backend Gateway** | Node.js `18+`, Express `4.18`, Mongoose `8.2`, Joi `17.12`, JWT (`jsonwebtoken`), `bcryptjs`, Multer, Helmet, `express-rate-limit`, Winston |
| **AI & Retrieval** | Python `3.10–3.12`, FastAPI, Pydantic / `pydantic-settings`, Uvicorn, `qdrant-client`, `fastembed` (`BAAI/bge-small-en-v1.5`, 384-d ONNX), `rank-bm25`, NumPy |
| **Parsing & OCR** | PyMuPDF (`fitz`), `python-docx`, Tesseract 5 (`pytesseract`, `hin+eng` traineddata), Pillow |
| **LLM Providers** | Google Gemini (`google-genai` SDK, default `gemini-2.0-flash`), Groq (`groq`), Ollama (`httpx`) |
| **Database & Tests** | MongoDB `7+`, Qdrant (`local` embedded or `server`), `mongodb-memory-server`, `httpx` ASGI test client |

---

## 5. Document Processing & OCR Workflow

1. **Upload & Orphan Guard:** Multer validates MIME type and file size (`<=50 MB`) using UUID storage filenames. If MongoDB record creation fails, `documentService` unlinks the uploaded file immediately.
2. **Async Lock & Dispatch:** Node schedules processing via `setImmediate` guarded by `ingestionTracker` so duplicate `/reprocess` calls return HTTP `409` (`DOCUMENT_PROCESSING_IN_PROGRESS`).
3. **Extraction & Safe File Handling:** `TextExtractor` extracts `.docx` via `python-docx`, `.txt` with encoding fallbacks, `.jpg`/`.jpeg`/`.png` via OCR, and `.pdf` via PyMuPDF (closing file handles inside `finally` blocks to prevent Windows locks). PDF pages under `50` characters containing embedded images trigger automatic OCR.
4. **Adaptive Bilingual OCR:** `OCRService` selects `hin+eng` from bundled `ai-service/tessdata/` and evaluates three grayscale-preserving Pillow variants (`autocontrast`, `contrast_sharpen`, and raw `grayscale`) without destructive 1-bit binarization. Pages scoring below `70%` confidence attach `ocr_quality_warning: true`.
5. **Cleaning, Chunking & Atomic Commit:** Text undergoes Unicode NFKC/null-byte cleanup, recursive splitting (`800` chars / `150` overlap preserving `page_number`), 11-category classification, metadata extraction, FastEmbed batch-32 embedding, and atomic Qdrant/BM25 commit via `_OwnerIngestionCoordinator` (preserving prior chunks if mid-pipeline reprocessing fails and aborting safely if the owner account is concurrently deleted).

---

## 6. Hybrid Search Architecture

1. **Express Gateway Pre-Filtering:** Filters `Document` records strictly by `owner`, `fileType` (expanding `image`/`images` to `["jpg", "jpeg", "png"]` and supporting comma-separated lists), `category`/`predictedCategory`, and `dateFrom`/`dateTo` bounds. Zero matching documents short-circuit without calling FastAPI.
2. **Spelling Tolerance & Tokenization:** `BM25Service.resolve_query_spelling()` corrects likely typos strictly within the requesting user's indexed vocabulary using bounded Damerau-Levenshtein distance (`<=1` for lengths `4–6`, `<=2` for `>=7`), skipping ambiguous terms and alphanumeric/code tokens. Tokenization preserves Unicode Devanagari vowel marks alongside compound IDs.
3. **Dual Retrieval & Code Gating:** Runs Lucene-positive-IDF `BM25Okapi` and Qdrant cosine similarity (`SEMANTIC_SCORE_THRESHOLD=0.64`, pre-filtered via `MatchAny(allowed_document_ids)`) over a minimum candidate pool of `max(100, page * limit)`. Pure/strict identifier queries are intersected with BM25 matches to eliminate unrelated semantic tail results.
4. **Reciprocal Rank Fusion & Rerank Fallback:** Candidates fuse via `RRF` (`k=60`) and deduplicate by `(document_id, chunk_index)`. Top 15 pass to `RerankerService`, which preserves calibrated RRF ordering cleanly when optional `sentence-transformers` weights are absent.

---

## 7. RAG Workflow with Gemini 2.0 Flash

1. **Server Time & Catalog Assembly:** `POST /api/chat/sessions/:id/messages` validates optional client `timeZone` (IANA) and `locale` (BCP 47) fields with `.unknown(false)` (rejecting spoofed timestamps), computes `timeContext` from the authoritative server clock, builds an upload-date catalog (up to `2,000` non-failed owned documents), and passes up to `10` chronologically sorted `ChatMessage` turns (`{ createdAt: 1, _id: 1 }`) plus any `pendingClarification`.
2. **Intent Routing & Context Budget:** `RAGService` handles relative temporal expressions (*today*, *yesterday*, *last week*, weekday names), answers upload-date/count catalog queries directly from metadata or scopes hybrid retrieval (`MAX_CONTEXT_TOKENS=3000`), and prompts clarification when needed.
3. **Bounded Inference & Grounding:** Calls `GeminiProvider` (`gemini-2.0-flash`, `35s` per-attempt timeout, up to `2` attempts, `LLM_TEMPERATURE=0.1`) with strict context-only instructions and `[Source N]` tagging. Unsupported citations are stripped and valid sources are enriched with titles and OCR caveat warnings.
4. **Error Separation & Deferred Persistence:** Upstream failures map explicitly to `504` (timeout), `503` (unavailable), or `502` (processing error); Node persists user and assistant `ChatMessage` rows only after a valid AI reply so failed turns never corrupt session history or message counts.

---

## 8. Database Overview

- **MongoDB (6 Mongoose Models + Lease Collection):**
  - `User` (`name`, unique lowercase `email`, `passwordHash` bcrypt-12, `role`, `isActive`, `lastLoginAt`)
  - `Document` (`owner`, filenames/path, `status`, `aiStatus`, `extractedText` text index, `predictedCategory`, `isOcrProcessed`, `metadata`, `pageCount`, `chunkCount`, `processingError`, `processedAt`)
  - `ChatSession` (`user`, optional `document`, `title`, `messageCount`, `lastMessageAt`, `pendingClarification`, `isActive`)
  - `ChatMessage` (`session`, `role`, `content`, `sources[]`, `metadata`; compound index `{ session: 1, createdAt: 1, _id: 1 }`)
  - `Feedback` (`userId`, `type`, `title`, `description`, sanitized `metadata`, `status`, `adminNotes`, `duplicateOf`)
  - `Notification` (`recipient`, `type`, `title`, `message`, `link`, `referenceId`, `isRead`, sparse unique `{ recipient: 1, eventKey: 1 }`)
  - `admin_deletion_locks` (30s TTL lease collection serializing concurrent user deletion cascades)
- **Qdrant (`docuwise_chunks`):** Stores `384`-d cosine vectors with `document_id`, `owner_id`, `chunk_index`, `page_number`, `text`, and nested `metadata` (`ocr_quality_warning`, `ocr_confidence`).

---

## 9. Project Folder Structure

```text
docuwise/
├── client/                  # React 18 + Vite SPA (pages, components, contexts, API clients, ESLint config)
├── server/                  # Express API Gateway (configs, Mongoose models, controllers, services, middleware)
├── ai-service/              # Python FastAPI service (routers, services, models, utils, tessdata, isolated Py tests)
├── scripts/                 # Admin CLI utilities (seed-admin.js, reset-admin-password.js)
├── tests/                   # Isolated MongoMemoryServer & Vite SSR tests + legacy live integration scripts
├── .env.example             # Reference combined environment template
├── client/.env.example      # Frontend Vite environment template
├── server/.env.example      # Express gateway environment template
└── ai-service/.env.example  # FastAPI AI service environment template
```

---

## 10. Prerequisites & Installation

### Prerequisites
- **Node.js** `18+` LTS (verified with Node `v22.x`)
- **Python** `3.10–3.12`
- **MongoDB** `7.0+` (local service or Docker)
- **Tesseract OCR** `5.x` available on system `PATH` (for Windows, install via [UB Mannheim](https://github.com/UB-Mannheim/tesseract/wiki)). Bilingual English (`eng.traineddata`) and Hindi/Devanagari (`hin.traineddata`) traineddata files (Apache-2.0 License) are bundled in `ai-service/tessdata/` (`osd.traineddata` is omitted and not required by `OCRService`).
- **API Key:** [Google AI Studio](https://aistudio.google.com/) key for Gemini (or optional Groq / local Ollama)

### Installation

```bash
# 1. Clone repository
git clone https://github.com/Nilay718/DocuWise.git
cd DocuWise

# 2. Install Express backend dependencies
cd server
npm install

# 3. Install React frontend dependencies
cd ../client
npm install

# 4. Create Python virtual environment & install AI service dependencies
cd ../ai-service
python -m venv venv
# Windows:
venv\Scripts\activate
# macOS/Linux:
# source venv/bin/activate
pip install -r requirements.txt
```

---

## 11. Environment Variable Setup

Each service loads its own environment file from its own directory:

```bash
# Express backend (reads server/.env)
cp server/.env.example server/.env

# FastAPI AI microservice (reads ai-service/.env)
cp ai-service/.env.example ai-service/.env

# React frontend (reads client/.env; leave VITE_API_URL empty or set http://localhost:5000/api)
cp client/.env.example client/.env
```

**Important configuration notes:**
1. Set strong random strings for `JWT_SECRET` and `JWT_REFRESH_SECRET` in `server/.env`.
2. Set the **exact same non-empty secret** for `AI_SERVICE_API_KEY` in both `server/.env` and `ai-service/.env` (`verify_internal_api_key` fails closed with HTTP `401` if missing or blank).
3. Add your `GEMINI_API_KEY` (or configure `AI_PROVIDER=groq` / `ollama`) in `ai-service/.env`.
4. Root [.env.example](.env.example) serves as an overview reference across backend + AI settings.

---

## 12. Running the Services

Start MongoDB first (local service or `docker run -d --name docuwise-mongo -p 27017:27017 mongo:7`), then run each tier in its own terminal:

```bash
# Terminal 1 — FastAPI AI Microservice (:8000)
# Run with single worker (do NOT use multiple workers in QDRANT_MODE=local)
cd ai-service
venv\Scripts\activate        # or: source venv/bin/activate
uvicorn main:app --port 8000

# Terminal 2 — Express API Gateway (:5000)
cd server
npm run dev                  # or: npm run dev:mem (MongoMemoryServer fallback)

# Terminal 3 — React + Vite Frontend (:5173)
cd client
npm run dev
```

### OCR Language Data Setup

`OCRService` automatically sets `TESSDATA_PREFIX` to `ai-service/tessdata/` when `hin.traineddata` is present and runs Tesseract with `-l hin+eng --oem 3 --psm 3`. Both `eng.traineddata` and `hin.traineddata` are unmodified trained models from [tesseract-ocr/tessdata](https://github.com/tesseract-ocr/tessdata) redistributed under the Apache License, Version 2.0 (see [ai-service/tessdata/LICENSE](ai-service/tessdata/LICENSE)), allowing bilingual OCR out of the box once Tesseract 5 binaries are installed on `PATH`. Additional languages can be enabled by placing their `.traineddata` files in `ai-service/tessdata/` or your system Tesseract `tessdata` directory.

### Optional Admin Seeding & Password Reset
Configure `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in `server/.env` (or environment), then run:

```bash
cd scripts
node seed-admin.js
```

To reset an existing admin password interactively:

```bash
cd server
npm run reset-admin-password
```

---

## 13. Testing Instructions & Verified Evidence

Verification spans three distinct categories: **production bundling**, **isolated automated regression suites** (using `mongodb-memory-server`, temporary upload directories, temporary Qdrant stores, and mocked LLM/HTTP clients), and **retained legacy/offline scripts**.

> **Warning on Retained Legacy & Unmocked Test Scripts (`11` files):**
> The following retained scripts are **NOT part of routine isolated test commands** and should only be invoked manually against a disposable local test environment:
> - **10 Legacy Live-DB Node Scripts** (`tests/admin_simplification_regression.mjs`, `tests/browser_qa_fixes_regression.mjs`, `tests/deployment_hardening_regression.mjs`, `tests/feedback_inbox_regression.mjs`, `tests/feedback_notifications_regression.mjs`, `tests/integration_test.mjs`, `tests/integration_test_2.mjs`, `tests/manual_qa_fixes_regression.mjs`, `tests/privacy_and_deletion_regression.mjs`, `tests/reprocess_test.mjs`): connect directly to `http://localhost:5000` / `mongodb://127.0.0.1:27017/docuwise` and create or mutate live database records.
> - **1 Offline OCR Script** (`ai-service/test_ocr_regression.py`): makes unmocked LLM API calls via `summarization_service` and expects `ai-service/test_fixtures/handwritten_declaration.jpeg` locally (this file is excluded from Git via `.gitignore` to avoid publishing real handwriting photos; provide a local sample image at that path if running `test_ocr_regression.py`).

### Run Safe Isolated Verification & Build Commands

```bash
# Frontend lint & production bundle
npm --prefix client run lint
npm --prefix client run build

# Safe isolated Node backend suites (run from repo root)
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

# Safe isolated Vite SSR / UI logic suites (run from repo root)
node tests/chat_page_ui_test.mjs
node tests/core_ui_flows_test.mjs
node tests/search_page_ui_test.mjs
node tests/admin_user_deletion_frontend_test.mjs

# Safe isolated Python AI service suites (using ai-service venv)
cd ai-service
python test_internal_auth_validation.py
python test_document_deletion_regression.py
python test_extraction_chunking_unit.py
python test_rag_regression.py
python test_search_regression.py
python test_user_cleanup_regression.py
python test_startup_bm25_rebuild.py
python test_phase2a_regression.py
```

### Summary of Observed Verification vs. Unverified Live E2E Scope
- **Frontend Build & Lint (Verified):** `npm --prefix client run build` builds cleanly (`1,670` modules), and `npm --prefix client run lint` passes with `0` errors (`80` pre-existing non-blocking warnings across JSX files).
- **Isolated Automated Suites (`24` Suites — Mocked / In-Memory Only):** `12` Express/MongoDB isolated suites (`MongoMemoryServer`), `8` FastAPI/Qdrant isolated suites (`httpx` ASGI + temporary local Qdrant), and `4` Vite SSR/UI module suites pass cleanly using synthetic fixtures and mocked LLM/HTTP stubs without mutating a live database or calling live Gemini endpoints.
- **Prior Offline OCR Evaluation (Unmocked LLM — Not Part of Routine Isolated Sweeps):** `ai-service/test_ocr_regression.py` requires an active LLM API key (`summarization_service`) and a local `ai-service/test_fixtures/handwritten_declaration.jpeg` sample in addition to the tracked synthetic `hindi_certificate.jpeg`.
- **Unverified Live End-to-End Scope (Pending):** Post-Phase-4 end-to-end interactive verification in a real web browser connected to live MongoDB, Express, FastAPI, Qdrant, and live Google Gemini API endpoints has **not** been executed in the automated suite and remains pending manual/live QA.

---

## 14. Known Limitations & Future Scope

### Genuine Architectural Limitations
1. **In-Memory Background Ingestion (`setImmediate`):** Document ingestion runs inside the Express process tracked by `ingestionTracker`, not a persistent job queue. A server crash mid-ingestion leaves records in `status="processing"` until manually reprocessed.
2. **Single-Worker Local Qdrant Lock:** `QDRANT_MODE=local` opens `./qdrant_data` with an exclusive file lock, restricting the Python FastAPI Uvicorn server to `workers=1`. Multi-worker scaling requires setting `QDRANT_MODE=server` against a standalone Qdrant instance.
3. **2,000-Document Search/Catalog Cap:** FastAPI Pydantic schemas enforce `max_length=2000` on `allowed_document_ids` and `document_catalog` (and `5000` on bulk cleanup IDs).
4. **Optional Neural Cross-Encoder Omitted:** `sentence-transformers` is intentionally commented out in `ai-service/requirements.txt` to keep installation lightweight; `RerankerService` detects its absence and falls back seamlessly to RRF rank order.
5. **Pre-Existing Client Lint Warnings (`80` Warnings):** ESLint is configured via `client/.eslintrc.cjs` (`0` errors in `npm --prefix client run lint`), with `80` non-blocking warnings (`no-unused-vars`, `react-refresh/only-export-components`, and `react-hooks/exhaustive-deps`) left intentionally to avoid broad refactoring.

### Planned Future Scope
- Replace `setImmediate` workers with a durable broker-backed job queue (e.g., BullMQ/Redis or Celery).
- Deploy Qdrant in `server` mode alongside server-side `owner_id` filtering/exclusion sets to lift the `2,000`-document cap.
- Add SSE response streaming for RAG turns, S3-compatible object storage, optional CrossEncoder GPU benchmarking, and an automated live browser + Gemini E2E suite.

---

## 15. License & Third-Party Notices

- **Repository Code:** Currently published without an open-source license grant (all rights reserved pending explicit team license approval).
- **Bundled Tesseract Language Models:** `ai-service/tessdata/eng.traineddata` and `ai-service/tessdata/hin.traineddata` are unmodified trained models from [`tesseract-ocr/tessdata`](https://github.com/tesseract-ocr/tessdata), redistributed under the **Apache License, Version 2.0** (see [ai-service/tessdata/LICENSE](ai-service/tessdata/LICENSE)).

---

## Author & Team Acknowledgments

This repository is prepared and maintained as a personal portfolio release by **Nilay Ranjan** ([github.com/Nilay718/DocuWise](https://github.com/Nilay718/DocuWise)).

DocuWise was originally built as a four-member B.Tech CSE Major Project (Group 15) at **Kamla Nehru Institute of Technology (KNIT), Sultanpur** (affiliated to Dr. A.P.J. Abdul Kalam Technical University, Lucknow), with module focus areas divided across the team:

- **Nilay Ranjan:** Overall three-tier architecture, time-aware RAG & grounded citation pipeline, Phase 4 regression hardening, and portfolio release maintenance.
- **Rohit Kumar:** Express API gateway, six-model MongoDB schema, async ingestion lifecycle, JWT authentication, and internal API security.
- **Medini Gupta:** Multi-format parsing, adaptive bilingual (`hin+eng`) OCR preprocessing, FastEmbed ONNX vector generation, and Qdrant storage.
- **Vishal Kumar:** Unicode/identifier-aware BM25Okapi lexical retrieval, Reciprocal Rank Fusion (`k=60`), hybrid search filters, and user workflows.

Developed under the academic guidance of **Prof. Abhay Kr. Agarwal** (Project Guide) and **Prof. Shubham** (Project Co-Guide), Department of Computer Science & Engineering, KNIT Sultanpur.
