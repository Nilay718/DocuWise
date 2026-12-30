"""Regression tests for AI service user vector & BM25 cleanup (/process/cleanup-user)."""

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


async def run_tests():
    temp_dir = tempfile.mkdtemp(prefix="docuwise_ai_cleanup_")
    orig_client = vs_module._qdrant_client
    orig_bm25_docs = dict(BM25Service.get_instance()._documents)

    try:
        vs_module._qdrant_client = QdrantClient(path=temp_dir)
        vector_store = processing_router.vector_store
        vector_store.ensure_collection()

        bm25 = BM25Service.get_instance()
        bm25.rebuild_from_documents({})

        dims = vector_store._settings.EMBEDDING_DIMENSIONS
        vec_a = [0.1] * dims
        vec_b = [0.2] * dims

        user_a_chunks = [
            {"chunk_index": 0, "page_number": 1, "text": "AlphaUserUniqueToken invoice payment receipt", "metadata": {}},
            {"chunk_index": 1, "page_number": 2, "text": "AlphaUserUniqueToken secondary confidential clause", "metadata": {}},
        ]
        user_b_chunks = [
            {"chunk_index": 0, "page_number": 1, "text": "BetaUserPreservedToken contract renewal terms", "metadata": {}},
        ]

        vector_store.add_chunks("doc_a1", "user_a", user_a_chunks[:1], [vec_a])
        vector_store.add_chunks("doc_a2", "user_a", user_a_chunks[1:], [vec_a])
        vector_store.add_chunks("doc_b1", "user_b", user_b_chunks, [vec_b])

        bm25.index_document("doc_a1", user_a_chunks[:1])
        bm25.index_document("doc_a2", user_a_chunks[1:])
        bm25.index_document("doc_b1", user_b_chunks)

        # Verify both users' data are searchable before cleanup
        assert len(bm25.search("AlphaUserUniqueToken")) == 2
        assert len(bm25.search("BetaUserPreservedToken")) == 1

        test_app = FastAPI()
        test_app.include_router(processing_router.router)

        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=test_app),
            base_url="http://test",
        ) as client:
            configured_key = vs_module.get_settings().AI_SERVICE_API_KEY
            if configured_key:
                unauth_res = await client.post(
                    "/process/cleanup-user",
                    json={"owner_id": "user_a", "document_ids": ["doc_a1"]},
                )
                assert unauth_res.status_code in (401, 403), f"Expected 401/403, got {unauth_res.status_code}"

            headers = {"X-Internal-API-Key": configured_key} if configured_key else {}

            # Cleanup user_a (passing only doc_a1; doc_a2 should also be discovered via owner_id in Qdrant)
            res = await client.post(
                "/process/cleanup-user",
                headers=headers,
                json={"owner_id": "user_a", "document_ids": ["doc_a1"], "rebuild_bm25": True},
            )
            assert res.status_code == 200, f"Expected 200, got {res.status_code}: {res.text}"
            body = res.json()
            assert body["success"] is True
            assert body["qdrant_deleted"] is True
            assert body["remaining_qdrant_points"] == 0
            assert body["bm25_removed_documents"] == 2
            assert body["bm25_rebuilt"] is True

        # Verify Qdrant has zero points for user_a and preserves user_b
        assert vector_store.search(vec_a, owner_id="user_a", top_k=10) == []
        user_b_hits = vector_store.search(vec_b, owner_id="user_b", top_k=10)
        assert len(user_b_hits) == 1 and user_b_hits[0]["document_id"] == "doc_b1"

        # Verify BM25 immediately rebuilt without user_a tokens while preserving user_b
        assert bm25.search("AlphaUserUniqueToken") == []
        assert len(bm25.search("BetaUserPreservedToken")) == 1

        # Simulated in-flight ingestion race during owner deletion:
        # 1) Start POST /process for user_race that pauses during embedding generation.
        # 2) Concurrently fire POST /process/cleanup-user while ingestion is mid-flight.
        # 3) Assert cleanup waits for ingestion to stop, process_document writes 0 Qdrant/BM25 chunks,
        #    and follow-up /process calls for user_race are rejected.
        import threading
        race_file = os.path.join(temp_dir, "race_doc.txt")
        with open(race_file, "w", encoding="utf-8") as f:
            f.write("RaceOwnerSecretToken confidential payload should never persist after deletion.")

        orig_extract = processing_router.text_extractor.extract
        orig_classify = processing_router.classification_service.classify
        orig_metadata = processing_router.metadata_service.extract
        orig_embed_batch = processing_router.embedding_service.generate_batch
        orig_upload_dir = os.environ.get("UPLOAD_DIR")
        os.environ["UPLOAD_DIR"] = temp_dir

        entered_embed = threading.Event()
        release_embed = threading.Event()

        def fake_extract(file_path, file_type):
            return {
                "text": "RaceOwnerSecretToken confidential payload should never persist after deletion.",
                "pages": [{"page_number": 1, "text": "RaceOwnerSecretToken confidential payload should never persist after deletion.", "needs_ocr": False}],
                "page_count": 1,
                "is_scanned": False,
                "needs_ocr_pages": [],
                "metadata": {},
            }

        async def fake_classify(text):
            return {"category": "Other", "confidence": 0.9}

        async def fake_metadata(text, existing):
            return dict(existing or {})

        def slow_embed_batch(texts):
            entered_embed.set()
            release_embed.wait(timeout=5.0)
            return [[0.3] * dims for _ in texts]

        processing_router.text_extractor.extract = fake_extract
        processing_router.classification_service.classify = fake_classify
        processing_router.metadata_service.extract = fake_metadata
        processing_router.embedding_service.generate_batch = slow_embed_batch

        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=test_app),
                base_url="http://test",
            ) as client:
                configured_key = vs_module.get_settings().AI_SERVICE_API_KEY
                headers = {"X-Internal-API-Key": configured_key} if configured_key else {}

                process_task = asyncio.create_task(
                    client.post(
                        "/process",
                        headers=headers,
                        json={
                            "document_id": "doc_race_1",
                            "file_path": race_file,
                            "file_type": "txt",
                            "original_filename": "race_doc.txt",
                            "owner_id": "user_race",
                        },
                    )
                )

                # Wait until ingestion reaches slow embedding step (mid-flight)
                for _ in range(100):
                    if entered_embed.is_set():
                        break
                    await asyncio.sleep(0.02)
                assert entered_embed.is_set(), "Simulated ingestion did not enter embedding phase"

                cleanup_task = asyncio.create_task(
                    client.post(
                        "/process/cleanup-user",
                        headers=headers,
                        json={"owner_id": "user_race", "document_ids": ["doc_race_1"], "rebuild_bm25": True},
                    )
                )

                # Give cleanup a moment to register block & wait on active job; it must NOT finish before ingestion stops
                await asyncio.sleep(0.08)
                assert not cleanup_task.done(), "Cleanup must wait until in-flight ingestion stops"

                release_embed.set()
                proc_res, cleanup_res = await asyncio.gather(process_task, cleanup_task)

                assert proc_res.status_code == 200
                assert proc_res.json()["success"] is False, "In-flight ingestion must abort when owner is deleting"
                assert cleanup_res.status_code == 200
                cleanup_body = cleanup_res.json()
                assert cleanup_body["success"] is True
                assert cleanup_body["remaining_qdrant_points"] == 0

                # Follow-up /process for deleted owner must be immediately rejected
                post_delete_proc = await client.post(
                    "/process",
                    headers=headers,
                    json={
                        "document_id": "doc_race_2",
                        "file_path": race_file,
                        "file_type": "txt",
                        "original_filename": "race_doc.txt",
                        "owner_id": "user_race",
                    },
                )
                assert post_delete_proc.status_code == 200
                assert post_delete_proc.json()["success"] is False

                # Ensure 0 chunks in Qdrant/BM25 for user_race and user_b remains untouched
                assert vector_store.search([0.3] * dims, owner_id="user_race", top_k=10) == []
                assert bm25.search("RaceOwnerSecretToken") == []
                assert len(bm25.search("BetaUserPreservedToken")) == 1

                # Verify begin_owner_cleanup refuses to report success if a job fails to stop before timeout
                hang_event = processing_router.ingestion_coordinator.try_begin_job("user_timeout_test", "hang_job")
                assert hang_event is not None
                processing_router.ingestion_coordinator._blocked_owners.discard("user_timeout_test")
                drained_ok = await processing_router.ingestion_coordinator.begin_owner_cleanup("user_timeout_test", timeout_s=0.05)
                assert drained_ok is False, "Timeout must prevent claiming cleanup succeeded"
                processing_router.ingestion_coordinator.finish_job("user_timeout_test", "hang_job")
                processing_router.ingestion_coordinator._blocked_owners.discard("user_timeout_test")
                processing_router.ingestion_coordinator._blocked_owners.discard("user_race")
                processing_router.ingestion_coordinator._blocked_owners.discard("user_a")
        finally:
            if orig_upload_dir is None:
                os.environ.pop("UPLOAD_DIR", None)
            else:
                os.environ["UPLOAD_DIR"] = orig_upload_dir
            processing_router.text_extractor.extract = orig_extract
            processing_router.classification_service.classify = orig_classify
            processing_router.metadata_service.extract = orig_metadata
            processing_router.embedding_service.generate_batch = orig_embed_batch

        print("PASS: AI service user cleanup regression tests (Qdrant + BM25 + owner isolation + in-flight ingestion race)")
    finally:
        if vs_module._qdrant_client is not None:
            try:
                vs_module._qdrant_client.close()
            except Exception:
                pass
        vs_module._qdrant_client = orig_client
        BM25Service.get_instance().rebuild_from_documents(orig_bm25_docs)
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    asyncio.run(run_tests())
