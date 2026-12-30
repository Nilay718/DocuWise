"""
Focused regression tests for DocuWise Final Audit P0 Code Hardening (AI Service):
1. FastAPI production startup fail-closed security (AI_SERVICE_API_KEY, CORS wildcard rejection, whitespace trimming, dev preservation).
2. Search & Chat > 2,000-entry payloads + indexed owner_id Qdrant/BM25 filtering and strict user isolation.
"""

import asyncio
import os
import sys
import tempfile
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
from pydantic import ValidationError

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

TEMP_DIR = tempfile.TemporaryDirectory()
os.environ["AI_SERVICE_API_KEY"] = "synthetic_p0_hardening_internal_key"
os.environ["GEMINI_API_KEY"] = "synthetic_p0_gemini_key"
os.environ["QDRANT_PATH"] = TEMP_DIR.name
os.environ["UPLOAD_DIR"] = TEMP_DIR.name

import config as app_config
app_config.get_settings.cache_clear()

import main as app_main
from models.schemas import ChatRequest, SearchRequest
from services.bm25_service import BM25Service
from services.rag_service import RAGService
from services.vector_store import VectorStore


def _make_fake_qdrant_client(points_data):
    """Minimal multi-owner in-memory Qdrant stub honoring owner_id and document_id filters."""
    class FakePoint:
        def __init__(self, pid, score, payload):
            self.id = pid
            self.score = score
            self.payload = payload

    class FakeResp:
        def __init__(self, points):
            self.points = points

    class FakeCollection:
        def __init__(self, name):
            self.name = name

    class FakeCollectionsResp:
        def __init__(self, names):
            self.collections = [FakeCollection(n) for n in names]

    class FakeClient:
        def get_collections(self):
            return FakeCollectionsResp(["docuwise_chunks"])

        def get_aliases(self):
            class _Resp:
                aliases = []
            return _Resp()

        @staticmethod
        def _matches_filter(payload, q_filter):
            if q_filter is None:
                return True
            for cond in getattr(q_filter, "must", None) or []:
                key = getattr(cond, "key", None)
                match = getattr(cond, "match", None)
                val = payload.get(key)
                if hasattr(match, "value") and match.value is not None:
                    if str(val) != str(match.value):
                        return False
                elif hasattr(match, "any") and match.any is not None:
                    if str(val) not in {str(x) for x in match.any}:
                        return False
            return True

        def query_points(self, collection_name, query, query_filter=None, limit=20, score_threshold=None, with_payload=True):
            hits = []
            for p in points_data:
                if not self._matches_filter(p["payload"], query_filter):
                    continue
                score = p.get("score", 0.9)
                if score_threshold is not None and score < score_threshold:
                    continue
                hits.append(FakePoint(p["id"], score, p["payload"]))
            hits.sort(key=lambda x: x.score, reverse=True)
            return FakeResp(hits[:limit])

        def scroll(self, collection_name, scroll_filter=None, limit=100, offset=None, with_payload=True, with_vectors=False):
            matched = [
                FakePoint(p["id"], 0.0, p["payload"])
                for p in points_data
                if self._matches_filter(p["payload"], scroll_filter)
            ]
            return matched[:limit], None

    return FakeClient()


async def test_fastapi_production_startup_security_and_cors():
    """Verify CORS normalization, production wildcard/API-key fail-closed startup, and dev preservation."""
    assert app_config.parse_cors_origins(" https://app.docuwise.ai , http://localhost:5173 , ") == [
        "https://app.docuwise.ai",
        "http://localhost:5173",
    ]

    dev_cfg = app_config.Settings(
        _env_file=None,
        APP_ENV="development",
        QDRANT_MODE="local",
        AI_SERVICE_API_KEY="",
        CORS_ORIGINS=" * , http://localhost:5173 ",
    )
    assert dev_cfg.CORS_ORIGINS == "*,http://localhost:5173"
    app_config.validate_startup_security(dev_cfg)

    for bad_cors in ["*", "https://app.docuwise.ai, *", " , "]:
        try:
            app_config.Settings(
                _env_file=None,
                APP_ENV="production",
                QDRANT_MODE="server",
                QDRANT_URL="https://qdrant.internal:6333",
                QDRANT_API_KEY="qdrant-secret",
                AI_SERVICE_API_KEY="internal-secret",
                CORS_ORIGINS=bad_cors,
            )
            raise AssertionError(f"Expected production CORS rejection for {bad_cors!r}")
        except (ValidationError, ValueError):
            pass

    missing_key_prod = app_config.Settings(
        _env_file=None,
        APP_ENV="production",
        QDRANT_MODE="server",
        QDRANT_URL="https://qdrant.internal:6333",
        QDRANT_API_KEY="qdrant-secret",
        AI_SERVICE_API_KEY="   ",
        CORS_ORIGINS=" https://app.docuwise.ai ",
    )
    assert missing_key_prod.CORS_ORIGINS == "https://app.docuwise.ai"

    with patch.object(app_main, "get_settings", return_value=missing_key_prod):
        try:
            await app_main.startup_event()
            raise AssertionError("Expected startup_event to fail closed when APP_ENV=production and AI_SERVICE_API_KEY is blank")
        except ValueError as exc:
            assert "AI_SERVICE_API_KEY" in str(exc)

    for field_name, bad_val, expected_token in [
        ("AI_SERVICE_API_KEY", "replace-with-strong-internal-ai-api-key", "AI_SERVICE_API_KEY"),
        ("QDRANT_API_KEY", "replace-with-strong-qdrant-api-key", "QDRANT_API_KEY"),
        ("GEMINI_API_KEY", "", "GEMINI_API_KEY"),
        ("GEMINI_API_KEY", "replace-with-your-gemini-api-key", "GEMINI_API_KEY"),
        ("GEMINI_API_KEY", "your-gemini-api-key-here", "GEMINI_API_KEY"),
    ]:
        try:
            kwargs = {
                "_env_file": None,
                "APP_ENV": "production",
                "QDRANT_MODE": "server",
                "QDRANT_URL": "https://qdrant.internal:6333",
                "QDRANT_API_KEY": "real-qdrant-secret",
                "AI_SERVICE_API_KEY": "real-internal-secret",
                "GEMINI_API_KEY": "real-gemini-secret",
                "CORS_ORIGINS": "https://app.docuwise.ai",
            }
            kwargs[field_name] = bad_val
            cfg = app_config.Settings(**kwargs)
            app_config.validate_startup_security(cfg)
            raise AssertionError(f"Expected production validation error for {field_name}={bad_val!r}")
        except (ValidationError, ValueError) as exc:
            assert expected_token in str(exc)

    ollama_prod = app_config.Settings(
        _env_file=None,
        APP_ENV="production",
        QDRANT_MODE="server",
        QDRANT_URL="https://qdrant.internal:6333",
        QDRANT_API_KEY="real-qdrant-secret",
        AI_SERVICE_API_KEY="real-internal-secret",
        AI_PROVIDER="ollama",
        GEMINI_API_KEY="",
        CORS_ORIGINS="https://app.docuwise.ai",
    )
    app_config.validate_startup_security(ollama_prod)

    groq_prod = app_config.Settings(
        _env_file=None,
        APP_ENV="production",
        QDRANT_MODE="server",
        QDRANT_URL="https://qdrant.internal:6333",
        QDRANT_API_KEY="real-qdrant-secret",
        AI_SERVICE_API_KEY="real-internal-secret",
        AI_PROVIDER="groq",
        GROQ_API_KEY="real-groq-secret",
        GEMINI_API_KEY="",
        CORS_ORIGINS="https://app.docuwise.ai",
    )
    app_config.validate_startup_security(groq_prod)

    valid_prod = app_config.Settings(
        _env_file=None,
        APP_ENV="production",
        QDRANT_MODE="server",
        QDRANT_URL="https://qdrant.internal:6333",
        QDRANT_API_KEY="qdrant-secret",
        AI_SERVICE_API_KEY="strong-internal-secret",
        CORS_ORIGINS=" https://app.docuwise.ai ",
        OCR_VALIDATE_ON_STARTUP=False,
    )
    mock_embed = MagicMock()
    mock_vs = MagicMock()
    mock_ocr = MagicMock()
    mock_ocr.is_available.return_value = True
    mock_bm25 = MagicMock()
    mock_bm25.uses_qdrant_source.return_value = True

    with patch.object(app_main, "get_settings", return_value=valid_prod), \
         patch.object(app_main, "EmbeddingService", return_value=mock_embed), \
         patch.object(app_main, "VectorStore", return_value=mock_vs), \
         patch.object(app_main, "OCRService", return_value=mock_ocr), \
         patch.object(app_main.BM25Service, "get_instance", return_value=mock_bm25):
        await app_main.startup_event()


async def test_over_2000_schemas_and_owner_id_qdrant_bm25_isolation():
    """Verify 2,001 & 5,000 IDs/catalog accepted by schemas, fail-closed missing/invalid owner_id, and owner_id isolation."""
    ids_5000 = [f"6b34b00000000000{i:08x}" for i in range(5000)]
    for count in (2001, 5000):
        s_req = SearchRequest(
            query="quarterly report",
            search_type="hybrid",
            owner_id="user_a",
            allowed_document_ids=ids_5000[:count],
        )
        assert len(s_req.allowed_document_ids) == count
        assert s_req.owner_id == "user_a"

        catalog = [
            {"document_id": doc_id, "title": f"Doc {idx}"}
            for idx, doc_id in enumerate(ids_5000[:count])
        ]
        c_req = ChatRequest(
            question="Find my tax doc",
            owner_id="user_a",
            allowed_document_ids=ids_5000[:count],
            document_catalog=catalog,
        )
        assert len(c_req.document_catalog) == count

    # Missing/invalid owner_id without allowed_document_ids MUST fail closed at schema validation
    for bad_req_cls, base_kwargs in [
        (SearchRequest, {"query": "quarterly report", "search_type": "hybrid"}),
        (ChatRequest, {"question": "Find my tax doc"}),
    ]:
        for bad_owner in (None, "", "   ", "bad owner", "../etc"):
            kwargs = dict(base_kwargs)
            if bad_owner is not None:
                kwargs["owner_id"] = bad_owner
            try:
                bad_req_cls(**kwargs)
                raise AssertionError(f"Expected fail-closed validation for {bad_req_cls.__name__} owner_id={bad_owner!r}")
            except (ValidationError, ValueError):
                pass

    fake_points = [
        {
            "id": "p_a1",
            "score": 0.91,
            "payload": {
                "document_id": "doc_a1",
                "owner_id": "user_a",
                "chunk_index": 0,
                "page_number": 1,
                "text": "User A quarterly budget FY26 approved CODE-A1.",
                "metadata": {},
            },
        },
        {
            "id": "p_b1",
            "score": 0.99,
            "payload": {
                "document_id": "doc_b1",
                "owner_id": "user_b",
                "chunk_index": 0,
                "page_number": 1,
                "text": "User B quarterly budget FY26 top secret CODE-B9.",
                "metadata": {},
            },
        },
    ]
    fake_client = _make_fake_qdrant_client(fake_points)
    settings = app_config.Settings(_env_file=None, APP_ENV="development", QDRANT_MODE="local")
    vs = VectorStore(settings=settings, client=fake_client, collection_name="docuwise_chunks")
    bm25_qdrant = BM25Service(vector_store=vs, shared_qdrant=True)

    # 1) Qdrant semantic + BM25 owner_id filtering when allowed_document_ids is None + fail-closed when both None
    assert vs.search([0.1] * 384, allowed_document_ids=None, owner_id=None, top_k=10) == []
    assert vs.search([0.1] * 384, allowed_document_ids=None, owner_id="   ", top_k=10) == []
    with bm25_qdrant.request_scope():
        assert bm25_qdrant.search("quarterly budget", allowed_document_ids=None, owner_id=None, top_k=10) == []

    vec_hits_a = vs.search([0.1] * 384, allowed_document_ids=None, owner_id="user_a", top_k=10)
    assert [h["document_id"] for h in vec_hits_a] == ["doc_a1"]

    with bm25_qdrant.request_scope():
        kw_hits_a = bm25_qdrant.search("quarterly budget", allowed_document_ids=None, owner_id="user_a", top_k=10)
        assert [h["document_id"] for h in kw_hits_a] == ["doc_a1"]
        kw_hits_b_leak = bm25_qdrant.search("CODE-B9", allowed_document_ids=None, owner_id="user_a", top_k=10)
        assert kw_hits_b_leak == []

    # 2) Memory-mode BM25 owner isolation when allowed_document_ids is None
    bm25_mem = BM25Service(shared_qdrant=False)
    bm25_mem.index_document("doc_a1", [{"chunk_index": 0, "text": "Alpha treasury memo CODE-A1"}], owner_id="user_a")
    bm25_mem.index_document("doc_b1", [{"chunk_index": 0, "text": "Beta treasury memo CODE-B9"}], owner_id="user_b")
    mem_a = bm25_mem.search("treasury memo", allowed_document_ids=None, owner_id="user_a", top_k=10)
    assert [h["document_id"] for h in mem_a] == ["doc_a1"]

    # 3) RAGService runs both Qdrant + BM25 scoped strictly by owner_id when allowed_document_ids is None
    fake_ai = MagicMock()
    fake_ai.generate = MagicMock(return_value="Approved FY26 budget is documented [Source 1].")
    rag = RAGService.__new__(RAGService)
    rag.vector_store = vs
    rag.bm25_service = bm25_qdrant
    rag.embedding_service = MagicMock()
    rag.embedding_service.generate_embedding.return_value = [0.1] * 384
    rag.reranker = MagicMock()
    rag.reranker.rerank.side_effect = lambda query, candidates, top_n=None: candidates[:top_n]
    rag._provider = fake_ai

    with patch("services.rag_service.get_ai_provider", return_value=fake_ai), bm25_qdrant.request_scope():
        ans_a = await rag.answer(
            question="What does CODE-A1 say?",
            allowed_document_ids=None,
            owner_id="user_a",
            document_catalog=[],
        )
        assert ans_a["has_sufficient_context"] is True
        assert [s["document_id"] for s in ans_a["sources"]] == ["doc_a1"]

        # User A asking about User B's exact code must abstain with zero sources
        ans_b_miss = await rag.answer(
            question="What does CODE-B9 say?",
            allowed_document_ids=None,
            owner_id="user_a",
            document_catalog=[],
        )
        assert ans_b_miss["has_sufficient_context"] is False
        assert ans_b_miss["sources"] == []

    # 4) HTTP /search and /chat routes accept owner_id cleanly
    os.environ["AI_SERVICE_API_KEY"] = "synthetic_p0_hardening_internal_key"
    app_config.get_settings.cache_clear()
    import routers.search as search_router
    with patch.object(search_router, "vector_store", vs), \
         patch.object(search_router, "bm25_service", bm25_qdrant), \
         patch.object(search_router.embedding_service, "generate_embedding", return_value=[0.1] * 384):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app_main.app),
            base_url="http://test",
        ) as client:
            res = await client.post(
                "/search",
                headers={"X-Internal-API-Key": "synthetic_p0_hardening_internal_key"},
                json={"query": "quarterly budget", "search_type": "hybrid", "owner_id": "user_a"},
            )
            assert res.status_code == 200
            body = res.json()
            assert body["success"] is True
            assert [r["document_id"] for r in body["results"]] == ["doc_a1"]

            # Missing/invalid scope (no owner_id and no allowed_document_ids) MUST fail closed with 422
            for bad_search in [
                {"query": "quarterly budget", "search_type": "hybrid"},
                {"query": "quarterly budget", "search_type": "hybrid", "owner_id": "   "},
                {"query": "quarterly budget", "search_type": "hybrid", "owner_id": "bad owner"},
            ]:
                r_bad = await client.post(
                    "/search",
                    headers={"X-Internal-API-Key": "synthetic_p0_hardening_internal_key"},
                    json=bad_search,
                )
                assert r_bad.status_code == 422, f"Expected 422 for {bad_search}, got {r_bad.status_code}"

            for bad_chat in [
                {"question": "What does CODE-A1 say?"},
                {"question": "What does CODE-A1 say?", "owner_id": ""},
                {"question": "What does CODE-A1 say?", "owner_id": "../escape"},
            ]:
                r_chat_bad = await client.post(
                    "/chat",
                    headers={"X-Internal-API-Key": "synthetic_p0_hardening_internal_key"},
                    json=bad_chat,
                )
                assert r_chat_bad.status_code == 422, f"Expected 422 for {bad_chat}, got {r_chat_bad.status_code}"


async def test_processing_timeout_disconnect_and_dedup():
    """Verify configurable Gemini timeout/retry bounds, overlapping /process 409 dedup, and client disconnect abort."""
    import routers.processing as processing_router
    from services.ai_provider import GeminiProvider, get_ai_provider

    # 1) Gemini timeout/retry settings bounds & propagation
    tuned = app_config.Settings(
        _env_file=None,
        APP_ENV="development",
        GEMINI_API_KEY="synthetic_gemini_key",
        GEMINI_HTTP_TIMEOUT_MS=42000,
        GEMINI_MAX_RETRY_ATTEMPTS=3,
    )
    with patch("services.ai_provider.get_settings", return_value=tuned):
        provider = get_ai_provider()
        assert isinstance(provider, GeminiProvider)
        assert provider.http_options.timeout == 42000
        assert provider.http_options.retry_options.attempts == 3

    for bad_kw in (
        {"GEMINI_HTTP_TIMEOUT_MS": 1000},
        {"GEMINI_HTTP_TIMEOUT_MS": 200000},
        {"GEMINI_MAX_RETRY_ATTEMPTS": 0},
        {"GEMINI_MAX_RETRY_ATTEMPTS": 9},
    ):
        try:
            app_config.Settings(_env_file=None, APP_ENV="development", **bad_kw)
            raise AssertionError(f"Expected validation rejection for {bad_kw}")
        except (ValidationError, ValueError):
            pass

    # 2) Active per-document guard returns 409 without duplicate processing, then cleans up
    sample_txt = os.path.join(TEMP_DIR.name, "stageb_dedup.txt")
    with open(sample_txt, "wb") as f:
        f.write(b"Synthetic Stage B text content for disconnect and deduplication verification.")

    doc_id = "6b35000000000000000000b1"
    owner_id = "6b35000000000000000000a1"
    processing_router.ingestion_coordinator._blocked_owners.discard(owner_id)
    ev, reason = processing_router.ingestion_coordinator.try_begin_document_job(owner_id, "existing-job-1", doc_id)
    assert ev is not None and reason is None
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app_main.app),
            base_url="http://test",
        ) as client:
            dup_res = await client.post(
                "/process",
                headers={"X-Internal-API-Key": "synthetic_p0_hardening_internal_key"},
                json={
                    "document_id": doc_id,
                    "owner_id": owner_id,
                    "file_type": "txt",
                    "original_filename": "stageb_dedup.txt",
                    "file_path": sample_txt,
                },
            )
            assert dup_res.status_code == 409, f"Expected 409 for active duplicate doc, got {dup_res.status_code}"
    finally:
        processing_router.ingestion_coordinator.finish_job(owner_id, "existing-job-1", doc_id)

    # 3) Caller disconnect mid-processing aborts before embeddings or vector store commit
    commit_mock = MagicMock()
    extract_mock = MagicMock(return_value={"text": "extracted", "pages": [{"page_number": 1, "text": "extracted"}], "page_count": 1, "is_scanned": False, "needs_ocr_pages": [], "metadata": {}})
    class DisconnectingReq:
        async def is_disconnected(self):
            return True

    with patch.object(processing_router.text_extractor, "extract", extract_mock), \
         patch.object(processing_router.ingestion_coordinator, "commit_indexed_chunks", commit_mock):
        req_model = processing_router.ProcessDocumentRequest(
            document_id=doc_id,
            owner_id=owner_id,
            file_type="txt",
            original_filename="stageb_dedup.txt",
            file_path=sample_txt,
        )
        abort_res = await processing_router.process_document(req_model, DisconnectingReq())
        assert getattr(abort_res, "status_code", None) == 499
        assert commit_mock.call_count == 0, "Disconnected caller must abort before Qdrant/BM25 commit"
        assert doc_id not in processing_router.ingestion_coordinator._active_documents


async def test_two_instance_distributed_redis_coordination():
    """Verify two independent FastAPI coordinators share Redis locks with expiry, owner/doc scoping & Lua cleanup."""
    import socketserver
    import threading
    import time as pytime
    import routers.processing as processing_router

    store = {}
    store_lock = threading.Lock()

    class MiniRedisHandler(socketserver.StreamRequestHandler):
        def _read_cmd(self):
            header = self.rfile.readline()
            if not header or not header.startswith(b"*"):
                return None
            count = int(header[1:].strip())
            parts = []
            for _ in range(count):
                sz_line = self.rfile.readline()
                sz = int(sz_line[1:].strip())
                data = self.rfile.read(sz)
                self.rfile.read(2)
                parts.append(data.decode("utf-8"))
            return parts

        def handle(self):
            while True:
                args = self._read_cmd()
                if not args:
                    break
                cmd = args[0].upper()
                with store_lock:
                    now = pytime.monotonic()
                    for k in [k for k, v in store.items() if v[1] is not None and v[1] <= now]:
                        del store[k]

                    if cmd == "SET":
                        key, val = args[1], args[2]
                        nx = "NX" in [a.upper() for a in args[3:]]
                        px_ms = None
                        for idx, tok in enumerate(args[3:], start=3):
                            if tok.upper() == "PX" and idx + 1 < len(args):
                                px_ms = int(args[idx + 1])
                        if nx and key in store:
                            self.wfile.write(b"$-1\r\n")
                        else:
                            exp = (now + px_ms / 1000.0) if px_ms else None
                            store[key] = (val, exp)
                            self.wfile.write(b"+OK\r\n")
                    elif cmd == "EXISTS":
                        cnt = sum(1 for k in args[1:] if k in store)
                        self.wfile.write(f":{cnt}\r\n".encode("ascii"))
                    elif cmd == "GET":
                        entry = store.get(args[1])
                        if not entry:
                            self.wfile.write(b"$-1\r\n")
                        else:
                            b = entry[0].encode("utf-8")
                            self.wfile.write(f"${len(b)}\r\n".encode("ascii") + b + b"\r\n")
                    elif cmd == "EVAL":
                        script = args[1].lower()
                        key, token = args[3], args[4]
                        entry = store.get(key)
                        if "pexpire" in script:
                            if entry and entry[0] == token:
                                px_ms = int(args[5])
                                store[key] = (token, now + px_ms / 1000.0)
                                self.wfile.write(b":1\r\n")
                            else:
                                self.wfile.write(b":0\r\n")
                        else:
                            if entry and entry[0] == token:
                                del store[key]
                                self.wfile.write(b":1\r\n")
                            else:
                                self.wfile.write(b":0\r\n")
                    else:
                        self.wfile.write(b"+OK\r\n")
                self.wfile.flush()

    class ThreadedTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
        allow_reuse_address = True

    srv = ThreadedTCPServer(("127.0.0.1", 0), MiniRedisHandler)
    srv_thread = threading.Thread(target=srv.serve_forever, daemon=True)
    srv_thread.start()
    redis_url = f"redis://127.0.0.1:{srv.server_address[1]}/0"

    try:
        coord_a = processing_router._OwnerIngestionCoordinator(redis_url=redis_url, lock_ttl_ms=1100)
        coord_b = processing_router._OwnerIngestionCoordinator(redis_url=redis_url, lock_ttl_ms=1100)

        ev_a, r_a = coord_a.try_begin_document_job("owner_1", "job-a-1", "doc_1")
        assert ev_a is not None and r_a is None

        # Second independent instance hitting the same owner+document simultaneously must be rejected
        ev_b, r_b = coord_b.try_begin_document_job("owner_1", "job-b-1", "doc_1")
        assert ev_b is None and r_b == "document_active"

        # Different owner or different document scopes independently across instances
        ev_other_owner, r_oo = coord_b.try_begin_document_job("owner_2", "job-b-2", "doc_1")
        assert ev_other_owner is not None and r_oo is None
        coord_b.finish_job("owner_2", "job-b-2", "doc_1")

        # Instance B with wrong token cannot delete Instance A's active lock
        coord_b.finish_job("owner_1", "wrong-token", "doc_1")
        ev_b2, r_b2 = coord_b.try_begin_document_job("owner_1", "job-b-2", "doc_1")
        assert ev_b2 is None and r_b2 == "document_active"

        # Instance A releases lock cleanly -> Instance B can acquire (without auto_renew to simulate hung worker TTL expiry)
        coord_a.finish_job("owner_1", "job-a-1", "doc_1")
        ev_b3, r_b3 = coord_b.try_begin_document_job("owner_1", "job-b-3", "doc_1", auto_renew=False)
        assert ev_b3 is not None and r_b3 is None

        # Wait past TTL expiry, Instance A acquires fresh lock, late cleanup from job-b-3 must NOT release A's new lock
        pytime.sleep(1.25)
        ev_a2, r_a2 = coord_a.try_begin_document_job("owner_1", "job-a-2", "doc_1")
        assert ev_a2 is not None and r_a2 is None
        coord_b.finish_job("owner_1", "job-b-3", "doc_1")
        ev_check, r_check = coord_b.try_begin_document_job("owner_1", "job-b-4", "doc_1")
        assert ev_check is None and r_check == "document_active", "Stale token must never release newer lock"
        coord_a.finish_job("owner_1", "job-a-2", "doc_1")

        # Owner-blocked Redis tombstone blocks both instances
        with store_lock:
            store["docuwise:owner:blocked:owner_1"] = ("1", None)
        ev_blk, r_blk = coord_b.try_begin_document_job("owner_1", "job-b-5", "doc_1")
        assert ev_blk is None and r_blk == "owner_blocked"
    finally:
        srv.shutdown()
        srv.server_close()


async def test_lock_heartbeat_resp_security_and_multireplica_config():
    """Verify heartbeat renewal past TTL, lock-loss abort, RESP2 security/cleanup, and multi-replica config."""
    import socket
    import socketserver
    import ssl
    import threading
    import time as pytime
    import routers.processing as processing_router
    from utils.redis_lock import RedisCoordinationError, RedisLockClient, validate_redis_url

    # 1) Multi-replica / multi-worker config fails safely when REDIS_URL is missing, while single-process dev passes
    single_dev = app_config.Settings(_env_file=None, APP_ENV="development", QDRANT_MODE="local", REDIS_URL="")
    assert single_dev.REDIS_URL == ""

    for multi_kw in [
        {"WEB_CONCURRENCY": 2},
        {"UVICORN_WORKERS": 2},
        {"AI_REPLICAS": 2},
        {"AI_REQUIRE_DISTRIBUTED_LOCK": True},
    ]:
        try:
            app_config.Settings(
                _env_file=None,
                APP_ENV="production",
                QDRANT_MODE="server",
                QDRANT_URL="https://qdrant.internal:6333",
                QDRANT_API_KEY="qdrant-secret",
                AI_SERVICE_API_KEY="internal-secret",
                GEMINI_API_KEY="gemini-secret",
                CORS_ORIGINS="https://app.docuwise.ai",
                REDIS_URL="",
                **multi_kw,
            )
            raise AssertionError(f"Expected REDIS_URL validation failure for {multi_kw}")
        except (ValidationError, ValueError) as exc:
            assert "REDIS_URL" in str(exc)

    multi_prod_ok = app_config.Settings(
        _env_file=None,
        APP_ENV="production",
        QDRANT_MODE="server",
        QDRANT_URL="https://qdrant.internal:6333",
        QDRANT_API_KEY="qdrant-secret",
        AI_SERVICE_API_KEY="internal-secret",
        GEMINI_API_KEY="gemini-secret",
        CORS_ORIGINS="https://app.docuwise.ai",
        REDIS_URL="redis://redis:6379/0",
        WEB_CONCURRENCY=2,
        AI_REPLICAS=2,
        AI_REQUIRE_DISTRIBUTED_LOCK=True,
    )
    app_config.validate_startup_security(multi_prod_ok)

    # 1b) Cold import with non-empty REDIS_URL must not trigger circular import between config & redis_lock
    import subprocess
    cold_env = dict(os.environ)
    cold_env.update({
        "APP_ENV": "production",
        "QDRANT_MODE": "server",
        "QDRANT_URL": "https://qdrant.internal:6333",
        "QDRANT_API_KEY": "qdrant-secret",
        "AI_SERVICE_API_KEY": "internal-secret",
        "GEMINI_API_KEY": "gemini-secret",
        "CORS_ORIGINS": "https://app.docuwise.ai",
        "REDIS_URL": "redis://redis:6379",
        "AI_REQUIRE_DISTRIBUTED_LOCK": "true",
    })
    cold_res = subprocess.run(
        [sys.executable, "-c", "import main; print('COLD_IMPORT_OK')"],
        cwd=os.path.dirname(os.path.abspath(__file__)),
        env=cold_env,
        capture_output=True,
        text=True,
    )
    assert cold_res.returncode == 0 and "COLD_IMPORT_OK" in cold_res.stdout, cold_res.stderr

    # 2) URL validation security: ports, Unicode DB digits, CRLF, TLS downgrade params
    for bad_url in [
        "http://redis:6379",
        "redis://redis:abc/0",
        "redis://redis:99999/0",
        "redis://redis:6379/\u00b2",
        "redis://redis:6379/0\r\nPING",
        "rediss://redis:6379/0?ssl_cert_reqs=none",
    ]:
        try:
            validate_redis_url(bad_url)
            raise AssertionError(f"Expected validate_redis_url rejection for {bad_url!r}")
        except ValueError:
            pass

    # 3) AUTH (URL-encoded credentials), SELECT DB, and heartbeat renewal past TTL + lock loss detection
    store = {}
    auth_select_log = []
    store_lock = threading.Lock()

    class AuthMiniRedisHandler(socketserver.StreamRequestHandler):
        def _read_cmd(self):
            header = self.rfile.readline()
            if not header or not header.startswith(b"*"):
                return None
            count = int(header[1:].strip())
            parts = []
            for _ in range(count):
                sz = int(self.rfile.readline()[1:].strip())
                data = self.rfile.read(sz)
                self.rfile.read(2)
                parts.append(data.decode("utf-8"))
            return parts

        def handle(self):
            authed = False
            selected_db = 0
            while True:
                args = self._read_cmd()
                if not args:
                    break
                cmd = args[0].upper()
                if cmd == "AUTH":
                    if args[1:] == ["alice@org", "p@ss/1"]:
                        authed = True
                        auth_select_log.append(("AUTH", args[1], args[2]))
                        self.wfile.write(b"+OK\r\n")
                    else:
                        self.wfile.write(b"-WRONGPASS invalid credentials\r\n")
                    self.wfile.flush()
                    continue
                if not authed:
                    self.wfile.write(b"-NOAUTH Authentication required.\r\n")
                    self.wfile.flush()
                    continue
                if cmd == "SELECT":
                    selected_db = int(args[1])
                    auth_select_log.append(("SELECT", selected_db))
                    self.wfile.write(b"+OK\r\n")
                    self.wfile.flush()
                    continue

                db_bucket = f"db{selected_db}:"
                with store_lock:
                    now = pytime.monotonic()
                    for k in [k for k, v in store.items() if v[1] is not None and v[1] <= now]:
                        del store[k]
                    if cmd == "SET":
                        key, val = db_bucket + args[1], args[2]
                        nx = "NX" in [a.upper() for a in args[3:]]
                        px_ms = int(args[args.index("PX") + 1]) if "PX" in args else None
                        if nx and key in store:
                            self.wfile.write(b"$-1\r\n")
                        else:
                            store[key] = (val, now + px_ms / 1000.0 if px_ms else None)
                            self.wfile.write(b"+OK\r\n")
                    elif cmd == "EXISTS":
                        cnt = sum(1 for k in args[1:] if (db_bucket + k) in store)
                        self.wfile.write(f":{cnt}\r\n".encode("ascii"))
                    elif cmd == "EVAL":
                        script = args[1].lower()
                        key, token = db_bucket + args[3], args[4]
                        entry = store.get(key)
                        if "pexpire" in script:
                            if entry and entry[0] == token:
                                store[key] = (token, now + int(args[5]) / 1000.0)
                                self.wfile.write(b":1\r\n")
                            else:
                                self.wfile.write(b":0\r\n")
                        else:
                            if entry and entry[0] == token:
                                del store[key]
                                self.wfile.write(b":1\r\n")
                            else:
                                self.wfile.write(b":0\r\n")
                    else:
                        self.wfile.write(b"+OK\r\n")
                self.wfile.flush()

    class ThreadedTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
        allow_reuse_address = True

    srv = ThreadedTCPServer(("127.0.0.1", 0), AuthMiniRedisHandler)
    srv_thread = threading.Thread(target=srv.serve_forever, daemon=True)
    srv_thread.start()
    redis_url = f"redis://alice%40org:p%40ss%2F1@127.0.0.1:{srv.server_address[1]}/2"

    try:
        coord_a = processing_router._OwnerIngestionCoordinator(redis_url=redis_url, lock_ttl_ms=1000)
        coord_b = processing_router._OwnerIngestionCoordinator(redis_url=redis_url, lock_ttl_ms=1000)

        ev_a, reason_a = coord_a.try_begin_document_job("owner_hb", "job-hb-1", "doc_hb")
        assert ev_a is not None and reason_a is None
        assert ("AUTH", "alice@org", "p@ss/1") in auth_select_log
        assert ("SELECT", 2) in auth_select_log

        # Long-running job exceeds initial 1000ms TTL -> heartbeat must keep lock alive and block coord_b!
        pytime.sleep(1.45)
        ev_b, reason_b = coord_b.try_begin_document_job("owner_hb", "job-hb-2", "doc_hb")
        assert ev_b is None and reason_b == "document_active", "Heartbeat should keep active lock renewed past initial TTL"
        assert coord_a.is_lock_lost("job-hb-1") is False

        # Simulate external lock loss / eviction while job is still running -> heartbeat must flag lock lost & cancel
        with store_lock:
            store.pop("db2:docuwise:ai:lock:process:owner_hb:doc_hb", None)
        deadline = pytime.monotonic() + 2.0
        while not coord_a.is_lock_lost("job-hb-1") and pytime.monotonic() < deadline:
            pytime.sleep(0.05)
        assert coord_a.is_lock_lost("job-hb-1") is True
        assert ev_a.is_set() is True

        try:
            coord_a.commit_indexed_chunks("owner_hb", "doc_hb", ev_a, [{"text": "x"}], [[0.1]], job_id="job-hb-1")
            raise AssertionError("Expected commit_indexed_chunks to reject lost lock")
        except RedisCoordinationError:
            pass
        coord_a.finish_job("owner_hb", "job-hb-1", "doc_hb")

        # Verify commit_indexed_chunks fails closed if Redis doc tombstone exists with exact Node key
        ev_t, _ = coord_a.try_begin_document_job("owner_hb", "job-tomb-1", "doc_tomb")
        assert ev_t is not None
        with store_lock:
            store["db2:docuwise:doc:deleted:doc_tomb"] = ("1", None)
        committed, _ = coord_a.commit_indexed_chunks(
            "owner_hb", "doc_tomb", ev_t, [{"text": "x"}], [[0.1]], job_id="job-tomb-1"
        )
        assert committed is False
        coord_a.finish_job("owner_hb", "job-tomb-1", "doc_tomb")
    finally:
        srv.shutdown()
        srv.server_close()

    # 4) Malformed RESP2 responses & rediss socket cleanup on untrusted TLS handshake
    malformed_payloads = [
        b"$-5\r\n",
        b"*-5\r\n",
        b":notanint\r\n",
        b"+OK\r\n",  # unexpected for EXISTS / EVAL
        b"",         # abrupt EOF
    ]
    for payload in malformed_payloads:
        class RawPayloadHandler(socketserver.BaseRequestHandler):
            def handle(self):
                self.request.recv(4096)
                if payload:
                    self.request.sendall(payload)

        mal_srv = ThreadedTCPServer(("127.0.0.1", 0), RawPayloadHandler)
        mal_thread = threading.Thread(target=mal_srv.serve_forever, daemon=True)
        mal_thread.start()
        try:
            cli = RedisLockClient(f"redis://127.0.0.1:{mal_srv.server_address[1]}/0", timeout_s=1.0)
            try:
                cli.exists_any("docuwise:doc:deleted:x")
                raise AssertionError(f"Expected RedisCoordinationError for malformed payload {payload!r}")
            except RedisCoordinationError:
                pass
        finally:
            mal_srv.shutdown()
            mal_srv.server_close()

    # Check rediss:// rejects untrusted cert/handshake and closes raw socket cleanly
    class SilentSocketHandler(socketserver.BaseRequestHandler):
        def handle(self):
            # Immediately send plaintext HTTP/garbage so TLS ClientHello fails handshake
            self.request.recv(1024)
            self.request.sendall(b"NOT_TLS_HANDSHAKE\r\n")

    tls_fail_srv = ThreadedTCPServer(("127.0.0.1", 0), SilentSocketHandler)
    tls_thread = threading.Thread(target=tls_fail_srv.serve_forever, daemon=True)
    tls_thread.start()
    created_socks = []
    real_create_conn = socket.create_connection

    def tracking_create_connection(*args, **kwargs):
        s = real_create_conn(*args, **kwargs)
        created_socks.append(s)
        return s

    try:
        cli_tls = RedisLockClient(f"rediss://127.0.0.1:{tls_fail_srv.server_address[1]}/0", timeout_s=1.0)
        with patch("utils.redis_lock.socket.create_connection", side_effect=tracking_create_connection):
            try:
                cli_tls.exists_any("k")
                raise AssertionError("Expected rediss:// handshake failure on invalid TLS peer")
            except RedisCoordinationError:
                pass
        assert len(created_socks) == 1
        assert created_socks[0].fileno() == -1, "Underlying TCP socket must be closed when rediss TLS wrap fails"
    finally:
        tls_fail_srv.shutdown()
        tls_fail_srv.server_close()


async def main():
    tests = [
        ("1. FastAPI production startup security & CORS normalization", test_fastapi_production_startup_security_and_cors),
        ("2. >2,000 schema tolerance & owner_id Qdrant/BM25/RAG isolation", test_over_2000_schemas_and_owner_id_qdrant_bm25_isolation),
        ("3. Gemini timeout bounds, /process disconnect abort & 409 deduplication", test_processing_timeout_disconnect_and_dedup),
        ("4. Two-instance distributed Redis lock & owner/doc coordination", test_two_instance_distributed_redis_coordination),
        ("5. Heartbeat TTL renewal, RESP2 security/cleanup & multi-replica config", test_lock_heartbeat_resp_security_and_multireplica_config),
    ]
    print("=" * 70)
    print("FINAL AUDIT P0 HARDENING (AI SERVICE)")
    print("=" * 70)
    for name, fn in tests:
        await fn()
        print(f"  PASSED: {name}")
    print("=" * 70)
    print(f"TOTAL: {len(tests)} | PASSED: {len(tests)} | FAILED: 0")
    print("=" * 70)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    finally:
        TEMP_DIR.cleanup()
