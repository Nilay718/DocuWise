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
flowchart TB
    Client["React + Vite SPA (:5173)"]

    subgraph Backend["Gateway & Persistence"]
        Express["Express API Gateway (:5000)<br/>JWT Auth, RBAC & Scoping"]
        Mongo[("MongoDB<br/>Users, Docs, Chats, Feedback")]
        Disk[("Local Storage<br/>server/uploads")]
    end

    subgraph AI["AI Microservice (FastAPI :8000)"]
        Extract["Ingestion & Bilingual OCR<br/>PyMuPDF, DOCX, Tesseract (hin+eng)"]
        Index["Hybrid Retrieval Engine<br/>FastEmbed + Qdrant + BM25 + RRF"]
        RAG["RAG & Summarization<br/>Context Budget, Citations & Guards"]
    end

    LLM["LLM Provider<br/>Gemini 2.0 Flash / Groq / Ollama"]

    Client -->|"REST / Multipart + JWT"| Express
    Express -->|"Metadata, History & Locks"| Mongo
    Express -->|"Save / Delete Uploads"| Disk
    Express -->|"Internal HTTP + X-Internal-API-Key"| AI
    Disk -.->|"Reads file_path during ingestion"| Extract
    Extract --> Index
    Index <-->|"Top Ranked Chunks"| RAG
    RAG -->|"Grounded Prompts"| LLM
```

**Core Runtime Flows:**

- **Security & Scoping Boundary:** Express validates JWTs, checks document ownership in MongoDB, and passes only scoped `allowed_document_ids` to FastAPI—never exposing the AI service directly to clients.
- **Async Ingestion Pipeline:** Uploads save to `server/uploads` and create a `pending` MongoDB record first, then run asynchronously through text extraction/OCR, chunking, FastEmbed vector storage in Qdrant, and RAM BM25 indexing.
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
2. **Indexing:** Cleaned text is split into overlapping page-aware chunks, embedded locally with `BAAI/bge-small-en-v1.5` (384-d ONNX), stored in Qdrant, and indexed in RAM with BM25.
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

- Set random secrets for `JWT_SECRET` and `JWT_REFRESH_SECRET` in `server/.env`.
- Set the **exact same** `AI_SERVICE_API_KEY` in both `server/.env` and `ai-service/.env` (missing or mismatched keys are rejected with `401`).
- Add `GEMINI_API_KEY` (or switch `AI_PROVIDER` to `groq` / `ollama`) in `ai-service/.env`.
- Root [.env.example](.env.example) provides a combined reference across services.

### Running Locally

Start MongoDB first (e.g., `docker run -d --name docuwise-mongo -p 27017:27017 mongo:7`), then launch all three services in separate terminals:

```bash
# 1. AI Service (:8000) — keep single worker when QDRANT_MODE=local
cd ai-service
venv\Scripts\activate
uvicorn main:app --port 8000

# 2. Express API Gateway (:5000)
cd server
npm run dev                  # or: npm run dev:mem for in-memory MongoDB

# 3. React Frontend (:5173)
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
> **Pending E2E Scope:** All 24 isolated suites, ESLint, and the Vite production build pass, while full live browser + live Gemini API end-to-end verification remains pending.

---

## Known Limitations

- **In-Memory Job Dispatch:** Background document ingestion runs inside the Express process (`setImmediate`) rather than a persistent queue like BullMQ/Redis; a mid-job crash leaves documents in `processing` until manually reprocessed.
- **Single-Worker Embedded Qdrant:** Local Qdrant storage locks `./qdrant_data`, limiting Uvicorn to `workers=1`. Scaling to multiple workers requires running a standalone Qdrant server (`QDRANT_MODE=server`).
- **2,000-Document Request Cap:** Search allowlists and chat upload catalogs are capped at 2,000 document IDs per request.
- **No Neural CrossEncoder by Default:** `sentence-transformers` is left optional in `ai-service/requirements.txt` to keep setup lightweight; retrieval falls back to RRF ranking when absent.

---

## License & Credits

- **Project Code:** Published without an open-source license grant yet (all rights reserved pending team agreement).
- **Bundled Tesseract Models:** `eng.traineddata` and `hin.traineddata` are redistributed under the Apache License 2.0 ([ai-service/tessdata/LICENSE](ai-service/tessdata/LICENSE)).

Maintained as a portfolio project by **Nilay Ranjan** ([github.com/Nilay718/DocuWise](https://github.com/Nilay718/DocuWise)).

Originally built as a B.Tech CSE Major Project (Group 15) at **Kamla Nehru Institute of Technology (KNIT), Sultanpur** (AKTU, Lucknow):

- **Nilay Ranjan** — System architecture, time-aware RAG & citation pipeline, regression testing, and release maintenance
- **Rohit Kumar** — Express API gateway, MongoDB data models, async ingestion lifecycle, JWT auth, and internal API security
- **Medini Gupta** — Document parsing, English/Hindi OCR preprocessing, FastEmbed vector indexing, and Qdrant integration
- **Vishal Kumar** — BM25 lexical search, RRF hybrid ranking, search filters, and user workflows

Academic guidance by **Prof. Abhay Kr. Agarwal** and **Prof. Shubham**, Department of Computer Science & Engineering, KNIT Sultanpur.
