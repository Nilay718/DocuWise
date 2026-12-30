"""
Phase 3 Batch 2: FastAPI S3-Compatible Retrieval, Validation & Temp Cleanup Tests.
Isolated with temp directories, httpx ASGI client, and mock boto3/S3 client responses.
"""

import asyncio
import glob
import io
import os
import sys
import tempfile
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
from botocore.exceptions import ClientError

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

TEMP_ROOT = tempfile.TemporaryDirectory()
UPLOAD_ROOT = os.path.join(TEMP_ROOT.name, "uploads")
TEMP_DL_DIR = os.path.join(TEMP_ROOT.name, "tmp_dl")
os.makedirs(UPLOAD_ROOT, exist_ok=True)
os.makedirs(TEMP_DL_DIR, exist_ok=True)

SYNTHETIC_INTERNAL_KEY = "phase3_b2_py_internal_key"
os.environ["APP_ENV"] = "development"
os.environ["AI_SERVICE_API_KEY"] = SYNTHETIC_INTERNAL_KEY
os.environ["QDRANT_MODE"] = "local"
os.environ["QDRANT_PATH"] = os.path.join(TEMP_ROOT.name, "qdrant")
os.environ["UPLOAD_DIR"] = UPLOAD_ROOT
os.environ["TMPDIR"] = TEMP_DL_DIR
os.environ["TEMP"] = TEMP_DL_DIR
os.environ["TMP"] = TEMP_DL_DIR

import config as app_config
app_config.get_settings.cache_clear()

import routers.processing as processing_router
from main import app
from models.schemas import ProcessDocumentRequest
from services.s3_storage_service import (
    S3ObjectNotFoundError,
    S3PayloadTooLargeError,
    S3StorageError,
    S3StorageService,
)

VALID_PDF = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"


class FakeStreamingBody:
    def __init__(self, data: bytes):
        self._buf = io.BytesIO(data)
        self.closed = False

    def read(self, amt=None):
        return self._buf.read(amt)

    def close(self):
        self.closed = True


def make_s3_settings(**overrides):
    base = {
        "STORAGE_DRIVER": "s3",
        "S3_BUCKET": "docuwise-bucket",
        "S3_REGION": "auto",
        "S3_ENDPOINT": "https://acct.r2.cloudflarestorage.com",
        "S3_ACCESS_KEY_ID": "r2_key",
        "S3_SECRET_ACCESS_KEY": "r2_secret",
        "S3_FORCE_PATH_STYLE": True,
        "S3_TIMEOUT": 30.0,
        "MAX_FILE_SIZE": 52428800,
    }
    base.update(overrides)
    return app_config.Settings(**base)


def test_storage_config_and_schema_validation():
    cfg = make_s3_settings()
    assert cfg.STORAGE_DRIVER == "s3"
    assert cfg.S3_BUCKET == "docuwise-bucket"

    for bad_kwargs in [
        {"STORAGE_DRIVER": "s3", "S3_BUCKET": ""},
        {"STORAGE_DRIVER": "s3", "S3_BUCKET": "b", "S3_ENDPOINT": "not-a-url"},
        {"STORAGE_DRIVER": "s3", "S3_BUCKET": "b", "S3_ENDPOINT": "https://r2.example.com", "S3_ACCESS_KEY_ID": "", "S3_SECRET_ACCESS_KEY": ""},
        {"STORAGE_DRIVER": "local", "S3_ACCESS_KEY_ID": "only-one"},
    ]:
        raised = False
        try:
            app_config.Settings(**bad_kwargs)
        except ValueError:
            raised = True
        assert raised, f"Expected ValueError for {bad_kwargs}"

    # Schema backwards compatibility
    local_req = ProcessDocumentRequest(
        document_id="doc_local_1",
        file_path="/tmp/test.pdf",
        file_type="pdf",
        original_filename="test.pdf",
        owner_id="owner_1",
    )
    assert local_req.storage_provider == "local"

    s3_req = ProcessDocumentRequest(
        document_id="doc_s3_1",
        storage_provider="s3",
        storage_key="documents/owner_1/file.pdf",
        storage_bucket="docuwise-bucket",
        file_type="pdf",
        original_filename="file.pdf",
        owner_id="owner_1",
    )
    assert s3_req.storage_provider == "s3" and s3_req.file_path is None

    # Missing storage_key in s3 mode fails
    missing_key_failed = False
    try:
        ProcessDocumentRequest(
            document_id="doc_s3_missing",
            storage_provider="s3",
            file_type="pdf",
            original_filename="file.pdf",
            owner_id="owner_1",
        )
    except ValueError:
        missing_key_failed = True
    assert missing_key_failed


def test_s3_service_size_limits_errors_and_cleanup():
    settings = make_s3_settings(MAX_FILE_SIZE=64)
    mock_client = MagicMock()
    svc = S3StorageService(settings=settings, client=mock_client)

    # 1. Oversized ContentLength aborted before reading body
    body_over_hdr = FakeStreamingBody(b"x" * 100)
    mock_client.get_object.return_value = {"Body": body_over_hdr, "ContentLength": 100}
    raised_hdr = False
    try:
        svc.download_to_temp_file("documents/o/big.pdf", "pdf")
    except S3PayloadTooLargeError:
        raised_hdr = True
    assert raised_hdr and body_over_hdr.closed
    assert glob.glob(os.path.join(TEMP_DL_DIR, "docuwise_s3_*")) == []

    # 2. Streamed payload exceeding MAX_FILE_SIZE without ContentLength header cleans temp file
    body_over_stream = FakeStreamingBody(b"%PDF-1.4\n" + b"A" * 120)
    mock_client.get_object.return_value = {"Body": body_over_stream}
    raised_stream = False
    try:
        svc.download_to_temp_file("documents/o/stream_big.pdf", "pdf")
    except S3PayloadTooLargeError:
        raised_stream = True
    assert raised_stream and body_over_stream.closed
    assert glob.glob(os.path.join(TEMP_DL_DIR, "docuwise_s3_*")) == []

    # 3. Missing key maps to 404 S3ObjectNotFoundError
    mock_client.get_object.side_effect = ClientError(
        {"Error": {"Code": "NoSuchKey", "Message": "Missing"}, "ResponseMetadata": {"HTTPStatusCode": 404}},
        "GetObject",
    )
    raised_not_found = False
    try:
        svc.download_to_temp_file("documents/o/missing.pdf", "pdf")
    except S3ObjectNotFoundError as exc:
        raised_not_found = exc.status_code == 404
    assert raised_not_found


async def test_process_endpoint_s3_lifecycle_and_temp_cleanup():
    hdr = {"X-Internal-API-Key": SYNTHETIC_INTERNAL_KEY}
    mock_client = MagicMock()
    test_s3_svc = S3StorageService(settings=make_s3_settings(), client=mock_client)

    with patch.object(processing_router, "s3_storage_service", test_s3_svc), \
         patch.object(processing_router.text_extractor, "extract") as mock_extract, \
         patch.object(processing_router.classification_service, "classify", new=AsyncMock(return_value={"category": "Academic", "confidence": 0.9})), \
         patch.object(processing_router.metadata_service, "extract", new=AsyncMock(return_value={"extracted_title": "S3 Doc"})), \
         patch.object(processing_router.embedding_service, "generate_batch", return_value=[[0.1] * 384]), \
         patch.object(processing_router.ingestion_coordinator, "commit_indexed_chunks", return_value=True):

        # A. Valid S3 PDF -> extracted -> temp file cleaned up in finally
        observed_paths = []

        def fake_extract(fp, ft):
            observed_paths.append(fp)
            assert os.path.isfile(fp)
            return {
                "text": "Valid S3 PDF text body",
                "pages": [{"page_number": 1, "text": "Valid S3 PDF text body", "needs_ocr": False}],
                "page_count": 1,
                "is_scanned": False,
                "needs_ocr_pages": [],
                "metadata": {},
            }

        mock_extract.side_effect = fake_extract
        mock_client.get_object.return_value = {"Body": FakeStreamingBody(VALID_PDF), "ContentLength": len(VALID_PDF)}

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            res = await client.post("/process", headers=hdr, json={
                "document_id": "doc_s3_ok",
                "storage_provider": "s3",
                "storage_key": "documents/owner_1/sample.pdf",
                "storage_bucket": "docuwise-bucket",
                "file_type": "pdf",
                "original_filename": "sample.pdf",
                "owner_id": "owner_1",
            })
            assert res.status_code == 200, res.text
            assert res.json()["success"] is True
            assert len(observed_paths) == 1
            assert not os.path.exists(observed_paths[0]), "Temp file was not deleted after success"

            # B. Spoofed S3 PDF signature -> 400 and temp file cleaned up
            spoof_bytes = b"<html>fake</html>"
            mock_client.get_object.return_value = {"Body": FakeStreamingBody(spoof_bytes), "ContentLength": len(spoof_bytes)}
            mock_extract.reset_mock()
            res_spoof = await client.post("/process", headers=hdr, json={
                "document_id": "doc_s3_spoof",
                "storage_provider": "s3",
                "storage_key": "documents/owner_1/spoof.pdf",
                "storage_bucket": "docuwise-bucket",
                "file_type": "pdf",
                "original_filename": "spoof.pdf",
                "owner_id": "owner_1",
            })
            assert res_spoof.status_code == 400
            assert mock_extract.call_count == 0
            assert glob.glob(os.path.join(TEMP_DL_DIR, "docuwise_s3_*")) == []

            # C. Extraction exception -> 500 and temp file cleaned up in finally
            mock_client.get_object.return_value = {"Body": FakeStreamingBody(VALID_PDF), "ContentLength": len(VALID_PDF)}
            mock_extract.side_effect = RuntimeError("Simulated parser crash")
            res_err = await client.post("/process", headers=hdr, json={
                "document_id": "doc_s3_err",
                "storage_provider": "s3",
                "storage_key": "documents/owner_1/crash.pdf",
                "storage_bucket": "docuwise-bucket",
                "file_type": "pdf",
                "original_filename": "crash.pdf",
                "owner_id": "owner_1",
            })
            assert res_err.status_code == 500
            assert glob.glob(os.path.join(TEMP_DL_DIR, "docuwise_s3_*")) == []

            # D. Path traversal S3 key rejected cleanly with 400 before calling boto3
            mock_client.get_object.reset_mock()
            res_trav = await client.post("/process", headers=hdr, json={
                "document_id": "doc_s3_trav",
                "storage_provider": "s3",
                "storage_key": "documents/../secrets.pdf",
                "storage_bucket": "docuwise-bucket",
                "file_type": "pdf",
                "original_filename": "secrets.pdf",
                "owner_id": "owner_1",
            })
            assert res_trav.status_code == 400
            assert mock_client.get_object.call_count == 0


def main():
    print("\n======================================================================")
    print("PHASE 3 BATCH 2: FASTAPI S3 STORAGE & CLEANUP TESTS")
    print("======================================================================")
    tests = [
        ("1. Storage config & ProcessDocumentRequest S3/local schema", test_storage_config_and_schema_validation),
        ("2. S3 size limits, 404 mapping & temp cleanup on download error", test_s3_service_size_limits_errors_and_cleanup),
        ("3. /process S3 download, signature revalidation & finally cleanup", lambda: asyncio.run(test_process_endpoint_s3_lifecycle_and_temp_cleanup())),
    ]
    passed = 0
    failed = 0
    try:
        for name, fn in tests:
            try:
                fn()
                print(f"  PASSED: {name}")
                passed += 1
            except Exception as exc:
                print(f"  FAILED: {name} -> {exc}")
                failed += 1
    finally:
        print("======================================================================")
        print(f"TOTAL: {passed + failed} | PASSED: {passed} | FAILED: {failed}")
        print("======================================================================")
        TEMP_ROOT.cleanup()

    if failed > 0:
        sys.exit(1)


if __name__ == "__main__":
    main()
