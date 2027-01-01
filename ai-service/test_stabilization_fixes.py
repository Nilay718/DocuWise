"""
Stabilization Fixes Regression Suite:
1. Studio _load_source_bytes S3 max_file_size argument & temp cleanup
2. LOG_LEVEL case-insensitive normalization in utils.logger
3. Single VectorStore.backfill_workspace_for_owner definition (no shadowed stub)
4. RAG upload_date_range forwarding workspace_id/workspace_strict & single @staticmethod
"""

import ast
import asyncio
import os
import sys
import tempfile
from unittest.mock import AsyncMock, MagicMock, patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("APP_ENV", "development")
os.environ.setdefault("QDRANT_MODE", "local")
os.environ.setdefault("OCR_LANGUAGES", "hin+eng")
os.environ.setdefault("OCR_VALIDATE_ON_STARTUP", "false")
os.environ.setdefault("AI_SERVICE_API_KEY", "stabilization-synthetic-key")

from fastapi import HTTPException

from routers.studio import _load_source_bytes
from services.bm25_service import BM25Service
from services.rag_service import RAGService
from utils.logger import normalize_log_level, setup_logger


def test_1_studio_s3_load_source_bytes_uses_max_file_size_and_cleans_temp():
    fd, tmp_path = tempfile.mkstemp(suffix=".txt")
    os.write(fd, b"Hello Studio S3\n")
    os.close(fd)

    captured_kwargs = {}

    def fake_download(**kwargs):
        captured_kwargs.update(kwargs)
        return tmp_path

    with patch("routers.studio.s3_storage_service.download_to_temp_file", side_effect=fake_download), \
         patch("routers.studio.validate_file_signature", return_value=(True, None)):
        raw = _load_source_bytes(
            file_type="txt",
            storage_provider="s3",
            storage_key="uploads/u1/doc.txt",
            storage_bucket="docuwise-test",
        )

    assert raw == b"Hello Studio S3\n"
    assert "max_file_size" in captured_kwargs, "Expected max_file_size keyword argument"
    assert "max_bytes" not in captured_kwargs, "Legacy max_bytes keyword argument must not be passed"
    assert not os.path.exists(tmp_path), "Temporary downloaded S3 file must be cleaned up"

    # Also verify temp file cleanup when signature validation fails
    fd2, tmp_path2 = tempfile.mkstemp(suffix=".pdf")
    os.write(fd2, b"not-a-pdf")
    os.close(fd2)

    with patch("routers.studio.s3_storage_service.download_to_temp_file", return_value=tmp_path2), \
         patch("routers.studio.validate_file_signature", return_value=(False, "bad header")):
        try:
            _load_source_bytes(
                file_type="pdf",
                storage_provider="s3",
                storage_key="uploads/u1/bad.pdf",
                storage_bucket="docuwise-test",
            )
            assert False, "Expected HTTPException on invalid signature"
        except HTTPException as exc:
            assert exc.status_code == 400
    assert not os.path.exists(tmp_path2), "Temp S3 file must be removed even on signature error"
    print("PASS: Test 1 - Studio S3 loader passes max_file_size and always cleans temp file")


def test_2_normalize_log_level_handles_lowercase_and_invalid():
    assert normalize_log_level("info") == "INFO"
    assert normalize_log_level("debug") == "DEBUG"
    assert normalize_log_level("warn") == "WARNING"
    assert normalize_log_level("warning") == "WARNING"
    assert normalize_log_level("  Error ") == "ERROR"
    assert normalize_log_level("verbose") == "INFO"
    assert normalize_log_level(None) == "INFO"
    assert normalize_log_level(20) == 20

    class DummySettings:
        LOG_LEVEL = "info"

    with patch("utils.logger.get_settings", return_value=DummySettings()):
        log = setup_logger("stabilization.logger.test")
        assert log.level == 20  # logging.INFO
    print("PASS: Test 2 - LOG_LEVEL normalization handles lowercase and invalid values")


def test_3_no_shadowed_vector_store_methods_or_duplicate_decorators():
    vs_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "services", "vector_store.py")
    with open(vs_path, "r", encoding="utf-8") as fh:
        vs_tree = ast.parse(fh.read(), filename=vs_path)

    for node in vs_tree.body:
        if isinstance(node, ast.ClassDef) and node.name == "VectorStore":
            bf_methods = [
                n for n in node.body
                if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
                and n.name == "backfill_workspace_for_owner"
            ]
            assert len(bf_methods) == 1, f"Expected 1 backfill_workspace_for_owner, found {len(bf_methods)}"
            break
    else:
        assert False, "VectorStore class not found"

    rag_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "services", "rag_service.py")
    with open(rag_path, "r", encoding="utf-8") as fh:
        rag_tree = ast.parse(fh.read(), filename=rag_path)

    for node in rag_tree.body:
        if isinstance(node, ast.ClassDef) and node.name == "RAGService":
            dup_methods = [
                n for n in node.body
                if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
                and n.name == "_is_near_duplicate_chunk"
            ]
            assert len(dup_methods) == 1
            static_decs = [
                d for d in dup_methods[0].decorator_list
                if isinstance(d, ast.Name) and d.id == "staticmethod"
            ]
            assert len(static_decs) == 1, f"Expected 1 @staticmethod, found {len(static_decs)}"
            break
    else:
        assert False, "RAGService class not found"

    print("PASS: Test 3 - AST confirms single backfill_workspace_for_owner and single @staticmethod")


def test_4_rag_upload_date_range_forwards_workspace_scope():
    rag = RAGService()
    rag.embedding_service = MagicMock()
    rag.embedding_service.generate_embedding.return_value = [0.1, 0.2, 0.3]
    retrieve_mock = AsyncMock(return_value=[])
    rag._retrieve_chunks_for_documents = retrieve_mock
    rag._discover_matching_documents = AsyncMock(return_value=[])

    doc_id = "65f000000000000000000001"
    catalog = [
        {
            "document_id": doc_id,
            "title": "Notes 2026",
            "category": "general",
            "uploaded_at": "2026-12-01T10:00:00Z",
        }
    ]
    time_ctx = {
        "now_iso": "2026-12-10T12:00:00Z",
        "timezone": "UTC",
        "utc_offset_minutes": 0,
    }
    date_range = {
        "kind": "range",
        "start_date": "2026-11-30",
        "end_date": "2026-12-10",
        "label": "last 10 days",
    }

    with patch.object(rag, "_extract_upload_date_filter", return_value=date_range), \
         patch.object(rag, "_filter_catalog_by_upload_date", return_value=[doc_id]):
        res = asyncio.run(
            rag.answer(
                question="Summarize documents uploaded recently",
                allowed_document_ids=[doc_id],
                owner_id="owner-123",
                workspace_id="ws-strict-999",
                workspace_strict=True,
                document_catalog=catalog,
                time_context=time_ctx,
            )
        )

    assert res["has_sufficient_context"] is False
    assert retrieve_mock.await_count == 1
    call_kwargs = retrieve_mock.call_args.kwargs
    assert call_kwargs["workspace_id"] == "ws-strict-999"
    assert call_kwargs["workspace_strict"] is True
    assert call_kwargs["owner_id"] == "owner-123"
    print("PASS: Test 4 - RAG upload_date_range branch forwards workspace_id and workspace_strict")


def test_5_bm25_tokenizes_markdown_wrapped_identifiers():
    bm25 = BM25Service(shared_qdrant=False)
    bm25.rebuild_from_documents(
        {
            "doc-md-code": [
                {
                    "text": "Final signoff code: **STAB-9942**. See `ERR-404` for details.",
                    "page_number": 1,
                    "chunk_index": 0,
                    "owner_id": "owner-1",
                    "workspace_id": "ws-1",
                }
            ]
        }
    )
    hits_bold = bm25.search("STAB-9942", owner_id="owner-1", workspace_id="ws-1")
    assert len(hits_bold) == 1 and hits_bold[0]["document_id"] == "doc-md-code"
    hits_backtick = bm25.search("ERR-404", owner_id="owner-1", workspace_id="ws-1")
    assert len(hits_backtick) == 1 and hits_backtick[0]["document_id"] == "doc-md-code"
    print("PASS: Test 5 - BM25 matches Markdown bold/backtick-wrapped identifiers")


if __name__ == "__main__":
    test_1_studio_s3_load_source_bytes_uses_max_file_size_and_cleans_temp()
    test_2_normalize_log_level_handles_lowercase_and_invalid()
    test_3_no_shadowed_vector_store_methods_or_duplicate_decorators()
    test_4_rag_upload_date_range_forwards_workspace_scope()
    test_5_bm25_tokenizes_markdown_wrapped_identifiers()
    print("ALL STABILIZATION PYTHON TESTS PASSED")
