"""Isolated tests for FastAPI startup Qdrant -> BM25 rebuild lifecycle (Phase 4, P1-3)."""

import asyncio
import os
import shutil
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("AI_SERVICE_API_KEY", "test-internal-key")

from qdrant_client import QdrantClient

import main as ai_main
import services.vector_store as vs_module
from services.bm25_service import BM25Service


async def run_tests():
    temp_dir = tempfile.mkdtemp(prefix="docuwise_p13_startup_")
    orig_client = vs_module._qdrant_client
    orig_bm25_docs = dict(BM25Service.get_instance()._documents)
    orig_get_model = ai_main.EmbeddingService._get_model
    orig_ocr_available = ai_main.OCRService.is_available
    orig_get_all = vs_module.VectorStore.get_all_chunks_by_document

    try:
        qdrant_path = os.path.join(temp_dir, "qdrant_persist")
        vs_module._qdrant_client = QdrantClient(path=qdrant_path)
        vs = vs_module.VectorStore()
        vs.ensure_collection()

        dims = vs._settings.EMBEDDING_DIMENSIONS
        vs.add_chunks(
            "doc_startup_1",
            "owner_startup",
            [
                {
                    "chunk_index": 0,
                    "page_number": 3,
                    "text": "StartupRebuildToken842 invoice fiscal archive payload",
                    "metadata": {"ocr_quality_warning": True},
                }
            ],
            [[0.12] * dims],
        )

        # Simulate cold process start: clear in-memory BM25 completely and stub model/OCR probes
        bm25 = BM25Service.get_instance()
        bm25.rebuild_from_documents({})
        assert bm25.search("StartupRebuildToken842") == []

        ai_main.EmbeddingService._get_model = lambda self: object()
        ai_main.OCRService.is_available = lambda self: False

        await ai_main.startup_event()

        hits = bm25.search("StartupRebuildToken842", allowed_document_ids=["doc_startup_1"])
        assert len(hits) == 1, f"Expected BM25 rebuild on startup, got {hits}"
        assert hits[0]["document_id"] == "doc_startup_1"
        assert hits[0]["page_number"] == 3
        assert hits[0]["metadata"].get("ocr_quality_warning") is True

        # Startup survives Qdrant scroll failure gracefully without crashing ASGI startup
        def failing_scroll(self):
            raise RuntimeError("Simulated Qdrant read failure on startup")

        vs_module.VectorStore.get_all_chunks_by_document = failing_scroll
        await ai_main.startup_event()

        print("PASS: AI startup BM25 rebuild from Qdrant and graceful startup degradation")
    finally:
        vs_module.VectorStore.get_all_chunks_by_document = orig_get_all
        ai_main.EmbeddingService._get_model = orig_get_model
        ai_main.OCRService.is_available = orig_ocr_available
        vs_module._qdrant_client = orig_client
        BM25Service.get_instance().rebuild_from_documents(orig_bm25_docs)
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    asyncio.run(run_tests())
