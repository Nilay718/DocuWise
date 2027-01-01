"""
Isolated regression suite for DocuWise Batch 0 Personal Workspace AI integration:
- Pydantic request validation for workspace_id / workspace_strict / backfill schema
- Multi-worker / production coordination guard forbidding BM25_BACKEND='memory'
- Qdrant, BM25 (shared-Qdrant & in-memory), and RAG workspace isolation + legacy compat
- Cursor-safe two-phase Qdrant backfill pagination, conflict protection, exact counts, and BM25 sync
"""

import asyncio
import os
import sys
import tempfile
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient
from pydantic import ValidationError
from qdrant_client import QdrantClient

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("AI_SERVICE_API_KEY", "batch0-python-test-key")

import config as app_config
from main import app
from models.schemas import (
    BackfillWorkspaceRequest,
    ChatRequest,
    ProcessDocumentRequest,
    SearchRequest,
)
import services.vector_store as vs_module
from services.bm25_service import BM25Service
from services.embedding_service import EmbeddingService
from services.rag_service import RAGService
from services.vector_store import VectorStore


def test_schemas_and_bm25_coordination_guard():
    req = ProcessDocumentRequest(
        document_id="doc_1",
        owner_id="user_1",
        workspace_id="ws_1",
        file_type="pdf",
        original_filename="test.pdf",
        file_path="/tmp/test.pdf",
    )
    assert req.workspace_id == "ws_1"

    for bad_ws in ["", "ws 1", "../etc", "ws\nid"]:
        try:
            SearchRequest(query="hello", owner_id="user_1", workspace_id=bad_ws)
            raise AssertionError(f"Should reject malformed workspace_id: {bad_ws!r}")
        except ValidationError:
            pass

    bf = BackfillWorkspaceRequest(
        mappings=[{"owner_id": "user_1", "workspace_id": "ws_1"}],
        dry_run=True,
    )
    assert bf.dry_run is True

    # Production or multi-worker/distributed-lock setups must reject BM25_BACKEND=memory
    for bad_kwargs in [
        {"APP_ENV": "production", "QDRANT_MODE": "server", "QDRANT_URL": "https://q:6333", "QDRANT_API_KEY": "secret", "REDIS_URL": "redis://redis:6379", "BM25_BACKEND": "memory"},
        {"APP_ENV": "development", "UVICORN_WORKERS": 2, "REDIS_URL": "redis://redis:6379", "BM25_BACKEND": "memory"},
        {"APP_ENV": "development", "AI_REQUIRE_DISTRIBUTED_LOCK": True, "REDIS_URL": "redis://redis:6379", "BM25_BACKEND": "memory"},
    ]:
        try:
            bad_settings = app_config.Settings(**bad_kwargs)
            app_config.validate_coordination_settings(bad_settings)
            raise AssertionError(f"Expected coordination failure for {bad_kwargs}")
        except (ValueError, ValidationError):
            pass

    # Single-process development with BM25_BACKEND=memory remains valid
    ok_local = app_config.Settings(APP_ENV="development", QDRANT_MODE="local", BM25_BACKEND="memory")
    app_config.validate_coordination_settings(ok_local)
    print("  PASSED: 1. Schemas & single-process BM25_BACKEND=memory coordination guard")


async def test_qdrant_bm25_rag_workspace_isolation_and_backfill():
    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        test_client = QdrantClient(path=tmpdir)
        vs_module._qdrant_client = test_client
        try:
            store = VectorStore()
            store.ensure_collection()
            embed = EmbeddingService()

            u1 = "owner_user_1"
            u2 = "owner_user_2"
            ws1 = "ws_personal_1"
            ws2 = "ws_personal_2"

            # Seed >2 chunks for u1 so page_size=2 scroll crosses multiple pages without skipping
            legacy_chunks_u1 = [
                {"chunk_index": 0, "page_number": 1, "text": "Quantum encryption keys and project alpha specification.", "metadata": {}},
                {"chunk_index": 1, "page_number": 1, "text": "Alpha timeline milestone Q1 review notes.", "metadata": {}},
                {"chunk_index": 2, "page_number": 2, "text": "Alpha budget summary USD 45000 approved.", "metadata": {}},
                {"chunk_index": 3, "page_number": 2, "text": "Alpha archival checksum verification log.", "metadata": {}},
                {"chunk_index": 4, "page_number": 3, "text": "Alpha final sign-off appendix details.", "metadata": {}},
            ]
            new_ws1_chunk = [
                {"chunk_index": 0, "page_number": 1, "text": "New Workspace Alpha personal notes with code ALPHA-77.", "metadata": {}}
            ]
            u2_chunks = [
                {"chunk_index": 0, "page_number": 1, "text": "Beta secret project quantum alpha pricing USD 99999.", "metadata": {}}
            ]

            emb_legacy = embed.generate_batch([c["text"] for c in legacy_chunks_u1])
            emb_new = embed.generate_batch([c["text"] for c in new_ws1_chunk])
            emb_u2 = embed.generate_batch([c["text"] for c in u2_chunks])

            store.add_chunks("doc_u1_legacy", u1, legacy_chunks_u1, emb_legacy, workspace_id=None)
            store.add_chunks("doc_u1_new", u1, new_ws1_chunk, emb_new, workspace_id=ws1)
            store.add_chunks("doc_u2_ws2", u2, u2_chunks, emb_u2, workspace_id=ws2)

            q_emb = embed.generate_embedding("Alpha budget USD 45000")

            # Strict mode excludes legacy workspace_id=None until backfilled, while non-strict allows own legacy null
            non_strict_hits = store.search(q_emb, owner_id=u1, workspace_id=ws1, workspace_strict=False, top_k=20, score_threshold=0.0)
            assert any(h["document_id"] == "doc_u1_legacy" for h in non_strict_hits)
            assert any(h["document_id"] == "doc_u1_new" for h in non_strict_hits)
            assert all(h["owner_id"] == u1 for h in non_strict_hits)

            strict_before = store.search(q_emb, owner_id=u1, workspace_id=ws1, workspace_strict=True, top_k=20, score_threshold=0.0)
            assert all(h["document_id"] != "doc_u1_legacy" for h in strict_before)
            assert any(h["document_id"] == "doc_u1_new" for h in strict_before)

            # Foreign workspace must NEVER return u1's ws1 points
            foreign_hits = store.search(q_emb, owner_id=u1, workspace_id=ws2, workspace_strict=False, top_k=20, score_threshold=0.0)
            assert all(h["document_id"] != "doc_u1_new" for h in foreign_hits)

            # BM25 isolation (both in-memory and shared-Qdrant modes)
            bm25_mem = BM25Service(vector_store=store, shared_qdrant=False)
            bm25_mem.index_document("doc_u1_legacy", legacy_chunks_u1, owner_id=u1, workspace_id=None)
            bm25_mem.index_document("doc_u1_new", new_ws1_chunk, owner_id=u1, workspace_id=ws1)
            bm25_mem.index_document("doc_u2_ws2", u2_chunks, owner_id=u2, workspace_id=ws2)

            bm25_qdrant = BM25Service(vector_store=store, shared_qdrant=True)
            for bm in (bm25_mem, bm25_qdrant):
                assert bm.search("Beta secret 99999", owner_id=u1, workspace_id=ws1) == []
                hits_ws1 = bm.search("ALPHA-77", owner_id=u1, workspace_id=ws1, workspace_strict=True)
                assert len(hits_ws1) == 1 and hits_ws1[0]["document_id"] == "doc_u1_new"
                assert bm.search("ALPHA-77", owner_id=u1, workspace_id=ws2, workspace_strict=True) == []

            # RAG isolation: mismatched workspace_id returns abstention + [] sources
            rag = RAGService()
            rag.vector_store = store
            rag.bm25_service = bm25_qdrant
            mock_prov = MagicMock()
            mock_prov.generate.return_value = "Budget is USD 45000 [Source 1].\n[CITED_SOURCES: 1]"
            with patch.object(rag, "_get_provider", return_value=mock_prov):
                res_bad_ws = await rag.answer(
                    question="What is the Alpha budget?",
                    owner_id=u1,
                    workspace_id=ws2,
                    workspace_strict=True,
                )
                assert res_bad_ws["has_sufficient_context"] is False
                assert res_bad_ws["sources"] == []

            # Dry-run backfill across paginated scroll (page_size=2) does not mutate points
            dry_res = store.backfill_workspace_for_owner(u1, ws1, dry_run=True, page_size=2)
            assert dry_res["total_owner_points"] == 6
            assert dry_res["pending_points"] == 5
            assert dry_res["updated_points"] == 0
            assert dry_res["complete"] is False

            # Real paginated backfill stamps all 5 pending points + preserves embeddings/text + verifies exact counts
            live_res = store.backfill_workspace_for_owner(u1, ws1, dry_run=False, page_size=2)
            assert live_res["total_owner_points"] == 6
            assert live_res["pending_points"] == 5
            assert live_res["updated_points"] == 5
            assert live_res["verified_workspace_points"] == 6
            assert live_res["conflicting_points"] == 0
            assert live_res["complete"] is True

            # Verify strict search now returns all backfilled legacy + new docs with intact chunk text
            strict_after = store.search(q_emb, owner_id=u1, workspace_id=ws1, workspace_strict=True, top_k=20, score_threshold=0.0)
            returned_doc_ids = {h["document_id"] for h in strict_after}
            assert returned_doc_ids == {"doc_u1_legacy", "doc_u1_new"}
            assert any("USD 45000" in h["text"] for h in strict_after)

            # In-memory BM25 sync via /process/backfill-workspace HTTP endpoint
            import routers.processing as proc_router
            with patch.object(proc_router, "vector_store", store), \
                 patch.object(proc_router, "bm25_service", bm25_mem):
                client = TestClient(app)
                resp = client.post(
                    "/process/backfill-workspace",
                    headers={"X-Internal-API-Key": os.environ["AI_SERVICE_API_KEY"]},
                    json={"mappings": [{"owner_id": u1, "workspace_id": ws1}], "dry_run": False, "rebuild_bm25": True},
                )
                assert resp.status_code == 200, resp.text
                body = resp.json()
                assert body["success"] is True and body["complete"] is True
                bm25_strict_hits = bm25_mem.search("45000", owner_id=u1, workspace_id=ws1, workspace_strict=True)
                assert len(bm25_strict_hits) == 1 and bm25_strict_hits[0]["document_id"] == "doc_u1_legacy"

                # Conflicting non-null workspace_id must fail safely (409) without overwriting it
                conflict_resp = client.post(
                    "/process/backfill-workspace",
                    headers={"X-Internal-API-Key": os.environ["AI_SERVICE_API_KEY"]},
                    json={"mappings": [{"owner_id": u2, "workspace_id": ws1}], "dry_run": False},
                )
                assert conflict_resp.status_code == 409, conflict_resp.text
                c_body = conflict_resp.json()
                assert c_body["success"] is False and c_body["results"][0]["conflict"] is True
                # Verify u2's point still retains ws2 untouched
                u2_hits = store.search(embed.generate_embedding("Beta"), owner_id=u2, workspace_id=ws2, workspace_strict=True, top_k=5, score_threshold=0.0)
                assert len(u2_hits) == 1 and u2_hits[0]["workspace_id"] == ws2
            print("  PASSED: 2. Qdrant, BM25, RAG isolation & cursor-safe backfill / conflict protection")
        finally:
            test_client.close()
            vs_module._qdrant_client = orig_client


def main():
    print("=" * 72)
    print("BATCH 0 PERSONAL WORKSPACE AI ISOLATION & BACKFILL SUITE")
    print("=" * 72)
    test_schemas_and_bm25_coordination_guard()
    asyncio.run(test_qdrant_bm25_rag_workspace_isolation_and_backfill())
    print("=" * 72)
    print("TOTAL: 2 | PASSED: 2 | FAILED: 0")
    print("=" * 72)


if __name__ == "__main__":
    main()
