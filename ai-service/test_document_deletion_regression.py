"""Isolated regression tests for single-document deletion (DELETE /process/{document_id})."""

import asyncio
import os
import shutil
import sys
import tempfile

import httpx
from fastapi import FastAPI

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("AI_SERVICE_API_KEY", "test-internal-key")

from qdrant_client import QdrantClient

import services.vector_store as vs_module
from routers import processing as processing_router
from services.bm25_service import BM25Service
from utils.internal_auth import verify_internal_api_key


async def run_tests():
    temp_dir = tempfile.mkdtemp(prefix="docuwise_ai_doc_delete_")
    orig_client = vs_module._qdrant_client
    orig_bm25_docs = dict(BM25Service.get_instance()._documents)
    orig_delete_document = processing_router.vector_store.delete_document
    orig_configured_key = vs_module.get_settings().AI_SERVICE_API_KEY

    try:
        vs_module.get_settings().AI_SERVICE_API_KEY = "test-internal-key"
        vs_module._qdrant_client = QdrantClient(path=temp_dir)
        vector_store = processing_router.vector_store
        vector_store.ensure_collection()

        bm25 = BM25Service.get_instance()
        bm25.rebuild_from_documents({})

        dims = vector_store._settings.EMBEDDING_DIMENSIONS
        vec_a1 = [0.15] * dims
        vec_a2 = [0.25] * dims
        vec_b1 = [0.35] * dims

        chunks_a1 = [
            {"chunk_index": 0, "page_number": 1, "text": "TargetDeleteToken991 quarterly invoice alpha", "metadata": {}},
            {"chunk_index": 1, "page_number": 2, "text": "TargetDeleteToken991 addendum terms", "metadata": {}},
        ]
        chunks_a2 = [
            {"chunk_index": 0, "page_number": 1, "text": "SurvivingAlphaToken772 payroll summary", "metadata": {}},
        ]
        chunks_b1 = [
            {"chunk_index": 0, "page_number": 1, "text": "ProtectedBetaToken883 vendor contract", "metadata": {}},
        ]

        vector_store.add_chunks("doc_a1", "user_a", chunks_a1, [vec_a1, vec_a1])
        vector_store.add_chunks("doc_a2", "user_a", chunks_a2, [vec_a2])
        vector_store.add_chunks("doc_b1", "user_b", chunks_b1, [vec_b1])

        bm25.index_document("doc_a1", chunks_a1)
        bm25.index_document("doc_a2", chunks_a2)
        bm25.index_document("doc_b1", chunks_b1)

        assert len(bm25.search("TargetDeleteToken991", allowed_document_ids=["doc_a1", "doc_a2"])) == 2
        assert len(vector_store.search(vec_a1, allowed_document_ids=["doc_a1", "doc_a2"], top_k=10)) == 3

        from fastapi import Depends
        test_app = FastAPI()
        test_app.include_router(
            processing_router.router,
            dependencies=[Depends(verify_internal_api_key)],
        )

        headers = {"X-Internal-API-Key": "test-internal-key"}

        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=test_app),
            base_url="http://test",
        ) as client:
            # 1. Auth & ID validation guards
            unauth_res = await client.delete("/process/doc_a1")
            assert unauth_res.status_code == 401, f"Expected 401 without API key, got {unauth_res.status_code}"

            bad_id_res = await client.delete("/process/bad$doc!id", headers=headers)
            assert bad_id_res.status_code == 422, f"Expected 422 for invalid document_id, got {bad_id_res.status_code}"

            # 2. Successful single-document deletion removes Qdrant + immediately rebuilds BM25
            del_res = await client.delete("/process/doc_a1", headers=headers)
            assert del_res.status_code == 200, f"Expected 200, got {del_res.status_code}: {del_res.text}"
            body = del_res.json()
            assert body["success"] is True
            assert body["document_id"] == "doc_a1"
            assert body["qdrant_deleted"] is True
            assert body["remaining_qdrant_points"] == 0
            assert body["bm25_removed_documents"] == 1
            assert body["bm25_rebuilt"] is True

            # Verify doc_a1 gone from both stores while doc_a2 and doc_b1 remain intact
            qdrant_hits_a = vector_store.search(vec_a1, owner_id="user_a", top_k=10)
            assert [h["document_id"] for h in qdrant_hits_a] == ["doc_a2"]
            qdrant_hits_b = vector_store.search(vec_b1, owner_id="user_b", top_k=10)
            assert [h["document_id"] for h in qdrant_hits_b] == ["doc_b1"]

            assert bm25.search("TargetDeleteToken991") == []
            assert len(bm25.search("SurvivingAlphaToken772", allowed_document_ids=["doc_a2"])) == 1
            assert len(bm25.search("ProtectedBetaToken883", allowed_document_ids=["doc_b1"])) == 1

            # 3. Idempotent delete on already-removed document
            idem_res = await client.delete("/process/doc_a1", headers=headers)
            assert idem_res.status_code == 200
            idem_body = idem_res.json()
            assert idem_body["success"] is True
            assert idem_body["remaining_qdrant_points"] == 0
            assert idem_body["bm25_removed_documents"] == 0

            # 4. Partial Qdrant deletion failure fails closed with sanitized 500 (never claims success)
            processing_router.vector_store.delete_document = lambda _doc_id: {
                "deleted": False,
                "remaining_points": 2,
            }
            fail_res = await client.delete("/process/doc_a2", headers=headers)
            assert fail_res.status_code == 500, f"Expected 500 on partial failure, got {fail_res.status_code}"
            fail_body = fail_res.json()
            assert fail_body["success"] is False
            assert fail_body["document_id"] == "doc_a2"
            assert "Unable to delete document index" in fail_body["error"]

        print("PASS: Single-document deletion regression suite (auth, Qdrant, BM25 rebuild, idempotency, 500 fail-closed)")
    finally:
        processing_router.vector_store.delete_document = orig_delete_document
        vs_module.get_settings().AI_SERVICE_API_KEY = orig_configured_key
        vs_module._qdrant_client = orig_client
        bm25 = BM25Service.get_instance()
        bm25.rebuild_from_documents(orig_bm25_docs)
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    asyncio.run(run_tests())
