"""Isolated unit & pipeline failure tests for TextExtractor, ChunkingService, clean_text, and POST /process."""

import asyncio
import os
import shutil
import sys
import tempfile

import httpx
import pymupdf as fitz
from docx import Document as DocxDocument
from fastapi import Depends, FastAPI

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("AI_SERVICE_API_KEY", "test-internal-key")

from qdrant_client import QdrantClient

import services.vector_store as vs_module
from routers import processing as processing_router
from services.bm25_service import BM25Service
from services.chunking_service import ChunkingService
from services.text_extractor import TextExtractor
from utils.internal_auth import verify_internal_api_key
from utils.text_cleaner import clean_text


def test_text_extractor_and_chunking(temp_dir: str):
    extractor = TextExtractor()

    # 1. Valid multi-page PDF preserves page numbers and closes handle cleanly
    pdf_path = os.path.join(temp_dir, "valid.pdf")
    doc = fitz.open()
    p1 = doc.new_page()
    p1.insert_text((72, 72), "Page one alpha financial content exceeding threshold for extraction verification test.")
    p2 = doc.new_page()
    p2.insert_text((72, 72), "Page two beta audit content exceeding threshold for extraction verification test.")
    doc.save(pdf_path)
    doc.close()

    res_pdf = extractor.extract(pdf_path, "pdf")
    assert res_pdf["page_count"] == 2
    assert res_pdf["is_scanned"] is False
    assert "Page one alpha" in res_pdf["pages"][0]["text"]
    assert "Page two beta" in res_pdf["pages"][1]["text"]
    os.unlink(pdf_path)

    # 2. Corrupt PDF raises cleanly and releases file handle on Windows
    corrupt_pdf = os.path.join(temp_dir, "corrupt.pdf")
    with open(corrupt_pdf, "wb") as f:
        f.write(b"%PDF-1.4\nnot-a-valid-xref-corrupt-body")
    raised = False
    try:
        extractor.extract(corrupt_pdf, "pdf")
    except Exception:
        raised = True
    assert raised, "Corrupt PDF must raise extraction error"
    os.unlink(corrupt_pdf)

    # 3. Valid DOCX extracts paragraphs + tables; corrupt DOCX raises cleanly
    docx_path = os.path.join(temp_dir, "valid.docx")
    d = DocxDocument()
    d.add_paragraph("Contract summary paragraph.")
    tbl = d.add_table(rows=1, cols=2)
    tbl.rows[0].cells[0].text = "Item A"
    tbl.rows[0].cells[1].text = "USD 500"
    d.save(docx_path)

    res_docx = extractor.extract(docx_path, "docx")
    assert "Contract summary paragraph." in res_docx["text"]
    assert "Item A | USD 500" in res_docx["text"]
    os.unlink(docx_path)

    corrupt_docx = os.path.join(temp_dir, "corrupt.docx")
    with open(corrupt_docx, "wb") as f:
        f.write(b"not-a-zip-docx-payload")
    raised_docx = False
    try:
        extractor.extract(corrupt_docx, "docx")
    except Exception:
        raised_docx = True
    assert raised_docx, "Corrupt DOCX must raise extraction error"
    os.unlink(corrupt_docx)

    # 4. TXT UTF-8 / latin-1 fallback, blank TXT, image routing, and unsupported type
    latin_txt = os.path.join(temp_dir, "latin.txt")
    with open(latin_txt, "wb") as f:
        f.write("Café résumé naïve".encode("latin-1"))
    res_latin = extractor.extract(latin_txt, "txt")
    assert "Café" in res_latin["text"]

    blank_txt = os.path.join(temp_dir, "blank.txt")
    with open(blank_txt, "w", encoding="utf-8") as f:
        f.write("   \n\x00  ")
    res_blank = extractor.extract(blank_txt, "txt")
    assert clean_text(res_blank["text"]) == ""

    res_img = extractor.extract("ignored.png", "png")
    assert res_img["is_scanned"] is True and res_img["needs_ocr_pages"] == [1]

    raised_unsupported = False
    try:
        extractor.extract("file.xlsx", "xlsx")
    except ValueError as exc:
        raised_unsupported = "Unsupported file type" in str(exc)
    assert raised_unsupported

    # 5. Text cleaner & ChunkingService edge bounds (including max_size <= overlap)
    cleaned_unicode = clean_text("भारत\x00   सरकार\r\n\r\n\r\n\r\nSection 2")
    assert "\x00" not in cleaned_unicode
    assert "भारत सरकार\n\nSection 2" == cleaned_unicode

    edge_chunker = ChunkingService(max_chunk_size=10, chunk_overlap=10)
    assert edge_chunker.recursive_split("ABCDEFGHIJKLMNOPQRSTUVWXYZ")


async def test_process_pipeline_failure_atomicity(temp_dir: str):
    orig_client = vs_module._qdrant_client
    orig_bm25_docs = dict(BM25Service.get_instance()._documents)
    orig_key = vs_module.get_settings().AI_SERVICE_API_KEY
    orig_upload_dir = os.environ.get("UPLOAD_DIR")
    orig_classify = processing_router.classification_service.classify
    orig_metadata = processing_router.metadata_service.extract
    orig_embed = processing_router.embedding_service.generate_batch

    try:
        os.environ["UPLOAD_DIR"] = temp_dir
        vs_module.get_settings().AI_SERVICE_API_KEY = "test-internal-key"
        vs_module._qdrant_client = QdrantClient(path=os.path.join(temp_dir, "qdrant"))
        vector_store = processing_router.vector_store
        vector_store.ensure_collection()

        bm25 = BM25Service.get_instance()
        bm25.rebuild_from_documents({})

        dims = vector_store._settings.EMBEDDING_DIMENSIONS
        seed_chunks = [{"chunk_index": 0, "page_number": 1, "text": "SurvivingIndexedToken123 valid chunk", "metadata": {}}]
        vector_store.add_chunks("doc_existing", "owner_p05", seed_chunks, [[0.2] * dims])
        bm25.index_document("doc_existing", seed_chunks)

        async def fake_classify(text):
            return {"category": "Other", "confidence": 0.9}

        async def fake_metadata(text, existing):
            return dict(existing or {})

        processing_router.classification_service.classify = fake_classify
        processing_router.metadata_service.extract = fake_metadata

        app = FastAPI()
        app.include_router(processing_router.router, dependencies=[Depends(verify_internal_api_key)])
        headers = {"X-Internal-API-Key": "test-internal-key"}

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # 1. Corrupt PDF returns sanitized 500 with zero partial writes and no active lock leak
            corrupt_pdf = os.path.join(temp_dir, "bad_upload.pdf")
            with open(corrupt_pdf, "wb") as f:
                f.write(b"%PDF-1.4\ncorrupt-payload")

            r_bad = await client.post(
                "/process",
                headers=headers,
                json={
                    "document_id": "doc_corrupt",
                    "file_path": corrupt_pdf,
                    "file_type": "pdf",
                    "original_filename": "bad_upload.pdf",
                    "owner_id": "owner_p05",
                },
            )
            assert r_bad.status_code == 500
            bad_body = r_bad.json()
            assert bad_body["success"] is False
            assert bad_body["error"] == "Unable to process document right now. Please try again."
            assert "corrupt_pdf" not in bad_body["error"] and temp_dir not in bad_body["error"]
            assert processing_router.ingestion_coordinator.active_job_count("owner_p05") == 0

            # 2. Mid-pipeline embedding failure during reprocess preserves prior Qdrant + BM25 chunks
            valid_txt = os.path.join(temp_dir, "reprocess_fail.txt")
            with open(valid_txt, "w", encoding="utf-8") as f:
                f.write("Replacement text that will fail at embedding step.")

            def failing_embed(_texts):
                raise RuntimeError("Simulated embedding model OOM / crash at D:\\secret\\path")

            processing_router.embedding_service.generate_batch = failing_embed
            r_mid = await client.post(
                "/process",
                headers=headers,
                json={
                    "document_id": "doc_existing",
                    "file_path": valid_txt,
                    "file_type": "txt",
                    "original_filename": "reprocess_fail.txt",
                    "owner_id": "owner_p05",
                },
            )
            assert r_mid.status_code == 500
            mid_body = r_mid.json()
            assert mid_body["error"] == "Unable to process document right now. Please try again."
            assert processing_router.ingestion_coordinator.active_job_count("owner_p05") == 0

            # Prior doc_existing data remains intact in both Qdrant and BM25
            assert len(vector_store.search([0.2] * dims, owner_id="owner_p05", top_k=5)) == 1
            assert len(bm25.search("SurvivingIndexedToken123", allowed_document_ids=["doc_existing"])) == 1

            # 3. Blank TXT succeeds with 0 chunks and clears stale chunks atomically
            empty_txt = os.path.join(temp_dir, "blank_doc.txt")
            with open(empty_txt, "w", encoding="utf-8") as f:
                f.write("   \n  ")
            processing_router.embedding_service.generate_batch = lambda texts: [[0.1] * dims for _ in texts]

            r_empty = await client.post(
                "/process",
                headers=headers,
                json={
                    "document_id": "doc_existing",
                    "file_path": empty_txt,
                    "file_type": "txt",
                    "original_filename": "blank_doc.txt",
                    "owner_id": "owner_p05",
                },
            )
            assert r_empty.status_code == 200
            assert r_empty.json()["success"] is True
            assert r_empty.json()["chunk_count"] == 0
            assert vector_store.search([0.2] * dims, owner_id="owner_p05", top_k=5) == []
            assert bm25.search("SurvivingIndexedToken123") == []
    finally:
        processing_router.classification_service.classify = orig_classify
        processing_router.metadata_service.extract = orig_metadata
        processing_router.embedding_service.generate_batch = orig_embed
        vs_module.get_settings().AI_SERVICE_API_KEY = orig_key
        if orig_upload_dir is None:
            os.environ.pop("UPLOAD_DIR", None)
        else:
            os.environ["UPLOAD_DIR"] = orig_upload_dir
        vs_module._qdrant_client = orig_client
        BM25Service.get_instance().rebuild_from_documents(orig_bm25_docs)


def main():
    temp_dir = tempfile.mkdtemp(prefix="docuwise_p05_py_")
    try:
        test_text_extractor_and_chunking(temp_dir)
        asyncio.run(test_process_pipeline_failure_atomicity(temp_dir))
        print("PASS: Extraction, chunking, and /process failure isolation suite")
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
