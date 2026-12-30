import asyncio
import os
import sys
import tempfile
from unittest.mock import AsyncMock, MagicMock, patch

import httpx

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("AI_SERVICE_API_KEY", "synthetic-test-internal-key")

from qdrant_client import QdrantClient
import config as app_config
import services.vector_store as vs_module
import services.embedding_service as es_module
from services.bm25_service import BM25Service
from services.rag_service import RAGService
from main import app


def reset_caches():
    app_config.get_settings.cache_clear()


def make_async_client():
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test"
    )


def test_bm25_metadata_preserved_after_restart():
    """Verify chunk metadata (ocr_quality_warning) survives Qdrant -> BM25 startup rebuild."""
    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        try:
            vs_module._qdrant_client = QdrantClient(path=tmpdir)
            store = vs_module.VectorStore()
            store.ensure_collection()

            chunks = [
                {
                    "text": "Handwritten declaration confidential_bm25_restart_token",
                    "page_number": 1,
                    "chunk_index": 0,
                    "metadata": {
                        "ocr_quality_warning": True,
                        "ocr_confidence": 48.5,
                    },
                },
            ]
            embeddings = [[0.01] * store._settings.EMBEDDING_DIMENSIONS]
            store.add_chunks("doc_restart_1", "owner_1", chunks, embeddings)

            # Add unrelated background chunks so BM25 IDF is positive
            for idx in range(2, 5):
                store.add_chunks(
                    f"doc_bg_{idx}",
                    "owner_1",
                    [{
                        "text": f"Unrelated background financial invoice summary number {idx}.",
                        "page_number": 1,
                        "chunk_index": 0,
                        "metadata": {},
                    }],
                    [[0.02] * store._settings.EMBEDDING_DIMENSIONS],
                )

            # Simulate process restart: clear BM25 singleton and rebuild from Qdrant
            BM25Service._instance = None
            rebuilt = store.get_all_chunks_by_document()
            bm25 = BM25Service.get_instance()
            for doc_id, doc_chunks in rebuilt.items():
                bm25.index_document(doc_id, doc_chunks)

            hits = bm25.search("confidential_bm25_restart_token", allowed_document_ids=["doc_restart_1"])
            assert len(hits) == 1, f"Expected 1 BM25 hit, got {len(hits)}"
            assert hits[0]["metadata"].get("ocr_quality_warning") is True, f"Lost ocr_quality_warning: {hits[0]}"
            assert hits[0]["metadata"].get("ocr_confidence") == 48.5, f"Lost ocr_confidence: {hits[0]}"
        finally:
            if vs_module._qdrant_client is not None:
                try:
                    vs_module._qdrant_client.close()
                except Exception:
                    pass
            vs_module._qdrant_client = orig_client
            BM25Service._instance = None


async def test_extracted_text_not_truncated_at_2000_and_empty_doc_safe():
    """Verify >2000-char text is preserved and empty docs do not crash Qdrant upsert."""
    import routers.processing as proc_router

    long_body = ("DocuWise full extraction verification sentence. " * 130).strip()  # > 5000 chars
    assert len(long_body) > 5000

    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False, encoding="utf-8") as tf:
        tf.write(long_body)
        long_path = tf.name

    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False, encoding="utf-8") as ef:
        ef.write("   ")
        empty_path = ef.name

    orig_upload_dir = os.environ.get("UPLOAD_DIR")
    os.environ["UPLOAD_DIR"] = tempfile.gettempdir()

    try:
        auth_headers = {}
        configured_key = (app_config.get_settings().AI_SERVICE_API_KEY or "").strip()
        if configured_key:
            auth_headers["X-Internal-API-Key"] = configured_key

        with patch.object(proc_router.classification_service, "classify", new=AsyncMock(return_value={"category": "Technical", "confidence": 0.9})), \
             patch.object(proc_router.metadata_service, "extract", new=AsyncMock(return_value={"detected_language": "en"})), \
             patch.object(proc_router.embedding_service, "generate_batch", return_value=[[0.01] * 384]), \
             patch.object(proc_router.vector_store, "ensure_collection"), \
             patch.object(proc_router.vector_store, "delete_document"), \
             patch.object(proc_router.vector_store, "add_chunks") as mock_add, \
             patch.object(proc_router.bm25_service, "index_document"), \
             patch.object(proc_router.bm25_service, "remove_document"):

            async with make_async_client() as client:
                res = await client.post("/process", json={
                    "document_id": "doc_long_1",
                    "file_path": long_path,
                    "file_type": "txt",
                    "original_filename": "long.txt",
                    "owner_id": "owner_1",
                }, headers=auth_headers)
                assert res.status_code == 200, res.text
                data = res.json()
                assert data["success"] is True, data
                assert len(data["extracted_text"]) > 2000, f"Still truncated at {len(data['extracted_text'])}"
                assert len(data["extracted_text"]) == len(long_body)
                assert mock_add.called

                mock_add.reset_mock()
                res_empty = await client.post("/process", json={
                    "document_id": "doc_empty_1",
                    "file_path": empty_path,
                    "file_type": "txt",
                    "original_filename": "empty.txt",
                    "owner_id": "owner_1",
                }, headers=auth_headers)
                assert res_empty.status_code == 200, res_empty.text
                assert res_empty.json()["success"] is True
                assert res_empty.json()["chunk_count"] == 0
                assert not mock_add.called, "add_chunks should not be called for 0 chunks"
    finally:
        if orig_upload_dir is None:
            os.environ.pop("UPLOAD_DIR", None)
        else:
            os.environ["UPLOAD_DIR"] = orig_upload_dir
        for p in (long_path, empty_path):
            if os.path.exists(p):
                os.remove(p)


async def test_single_chunk_rag_sufficient_context():
    """Verify single relevant chunk can yield has_sufficient_context=True without weakening safeguards."""
    rag = RAGService()
    mock_provider = MagicMock()
    mock_provider.generate.return_value = "According to Source 1, the secret code is Apollo123."

    with patch.object(rag.embedding_service, "generate_embedding", return_value=[0.1] * 384), \
         patch.object(rag.vector_store, "search", return_value=[{
             "document_id": "doc_1",
             "chunk_index": 0,
             "page_number": 1,
             "text": "The secret code for the spaceship is Apollo123.",
             "score": 0.88,
             "metadata": {}
         }]), \
         patch.object(rag.reranker, "rerank", return_value=[{
             "document_id": "doc_1",
             "chunk_index": 0,
             "page_number": 1,
             "text": "The secret code for the spaceship is Apollo123.",
             "score": 0.88,
             "reranker_score": 3.4,
             "metadata": {}
         }]), \
         patch.object(rag, "_get_provider", return_value=mock_provider):

        out = await rag.answer("What is the secret code?", allowed_document_ids=["doc_1"])
        assert out["has_sufficient_context"] is True, f"Expected sufficient context for 1 strong chunk: {out}"

        # Now verify irrelevant low-score / refusal still yields False
        mock_provider.generate.return_value = "I don't have enough information in the available documents to fully answer this question."
        with patch.object(rag.reranker, "rerank", return_value=[{
            "document_id": "doc_1",
            "chunk_index": 0,
            "page_number": 1,
            "text": "The secret code for the spaceship is Apollo123.",
            "score": 0.1,
            "reranker_score": -8.5,
            "metadata": {}
        }]):
            out_weak = await rag.answer("Recipe for cake?", allowed_document_ids=["doc_1"])
            assert out_weak["has_sufficient_context"] is False, f"Weak/refused answer marked sufficient: {out_weak}"


async def test_health_endpoint_real_checks():
    """Verify /health returns real dependency statuses (no TODO stubs) and reports degraded when unavailable."""
    orig_model = es_module._shared_model
    try:
        async with make_async_client() as client:
            es_module._shared_model = None
            with patch("routers.health._vector_store.is_connected", return_value=False), \
                 patch("routers.health._ocr_service.is_available", return_value=False):
                res = await client.get("/health")
                assert res.status_code == 200
                body = res.json()
                assert body["status"] == "degraded", body
                assert "TODO" not in str(body["services"]), body
                assert body["services"]["embedding_model"] == "not_loaded"
                assert body["services"]["vector_store"] == "disconnected"

            es_module._shared_model = object()
            with patch("routers.health._vector_store.is_connected", return_value=True), \
                 patch("routers.health._vector_store.get_collection_info", return_value={"status": "green"}), \
                 patch("routers.health._ocr_service.is_available", return_value=True), \
                 patch("routers.health._check_llm_status", return_value="configured:gemini"):
                res_ok = await client.get("/health")
                body_ok = res_ok.json()
                assert body_ok["status"] == "ok", body_ok
                assert body_ok["services"]["embedding_model"] == "loaded"
                assert "connected" in body_ok["services"]["vector_store"]
    finally:
        es_module._shared_model = orig_model


async def test_internal_service_auth():
    """Verify X-Internal-API-Key rejects missing/wrong keys with 401 and accepts valid key."""
    orig_key = os.environ.get("AI_SERVICE_API_KEY")
    try:
        os.environ["AI_SERVICE_API_KEY"] = "phase2a-test-internal-secret"
        reset_caches()

        async with make_async_client() as client:
            # Missing header -> 401 across protected routers
            for method, path, payload in [
                ("post", "/search", {"query": "test", "search_type": "keyword", "allowed_document_ids": []}),
                ("post", "/chat", {"question": "test", "allowed_document_ids": []}),
                ("post", "/chat/summarize", {"document_id": "1", "text": "hello"}),
                ("post", "/process", {"document_id": "1", "file_path": "a.txt", "file_type": "txt", "original_filename": "a.txt", "owner_id": "u1"}),
                ("delete", "/process/1", None),
            ]:
                resp = await (getattr(client, method)(path, json=payload) if payload is not None else getattr(client, method)(path))
                assert resp.status_code == 401, f"Expected 401 for unauthenticated {method.upper()} {path}, got {resp.status_code}"

            # Wrong header -> 401
            resp_bad = await client.post(
                "/search",
                json={"query": "test", "search_type": "keyword", "allowed_document_ids": []},
                headers={"X-Internal-API-Key": "wrong-key"},
            )
            assert resp_bad.status_code == 401

            # Valid header -> 200
            resp_ok = await client.post(
                "/search",
                json={"query": "test", "search_type": "keyword", "allowed_document_ids": []},
                headers={"X-Internal-API-Key": "phase2a-test-internal-secret"},
            )
            assert resp_ok.status_code == 200, resp_ok.text
            assert resp_ok.json()["success"] is True
    finally:
        if orig_key is None:
            os.environ.pop("AI_SERVICE_API_KEY", None)
        else:
            os.environ["AI_SERVICE_API_KEY"] = orig_key
        reset_caches()


if __name__ == "__main__":
    tests = [
        ("BM25 Metadata Preserved After Restart", test_bm25_metadata_preserved_after_restart, False),
        ("Extracted Text >2000 & Empty Doc Safety", test_extracted_text_not_truncated_at_2000_and_empty_doc_safe, True),
        ("Single-Chunk RAG Sufficient Context", test_single_chunk_rag_sufficient_context, True),
        ("Health Endpoint Real Dependency Checks", test_health_endpoint_real_checks, True),
        ("Internal Service Auth (401 vs 200)", test_internal_service_auth, True),
    ]
    print("=" * 70, flush=True)
    print("RUNNING PHASE 2A AI SERVICE REGRESSION TESTS", flush=True)
    print("=" * 70, flush=True)
    passed = 0
    failed = 0
    for name, fn, is_async in tests:
        print(f"  Running: {name}...", flush=True)
        try:
            if is_async:
                asyncio.run(fn())
            else:
                fn()
            print(f"  PASSED: {name}", flush=True)
            passed += 1
        except Exception as exc:
            print(f"  FAILED: {name} -> {exc}", flush=True)
            failed += 1
    print("=" * 70, flush=True)
    print(f"TOTAL: {len(tests)} | PASSED: {passed} | FAILED: {failed}", flush=True)
    print("=" * 70, flush=True)
    if failed:
        sys.exit(1)
