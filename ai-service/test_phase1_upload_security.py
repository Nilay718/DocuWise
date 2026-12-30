"""
Phase 1 Security Tests for FastAPI AI Service (Task 3):
- Strict UPLOAD_DIR containment against path traversal and external absolute paths
- Magic-byte signature validation & DOCX ZIP bomb / traversal archive protection
- Preserves valid processing for legitimate files inside UPLOAD_DIR
"""

import asyncio
import os
import sys
import tempfile
import zipfile
from unittest.mock import AsyncMock, patch

import httpx

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

SYNTHETIC_INTERNAL_KEY = "phase1_py_upload_security_key"
TEMP_ROOT = tempfile.TemporaryDirectory()
UPLOAD_ROOT = os.path.join(TEMP_ROOT.name, "uploads")
OUTSIDE_ROOT = os.path.join(TEMP_ROOT.name, "outside")
os.makedirs(UPLOAD_ROOT, exist_ok=True)
os.makedirs(OUTSIDE_ROOT, exist_ok=True)

os.environ["AI_SERVICE_API_KEY"] = SYNTHETIC_INTERNAL_KEY
os.environ["QDRANT_PATH"] = os.path.join(TEMP_ROOT.name, "qdrant")
os.environ["UPLOAD_DIR"] = UPLOAD_ROOT

import config as app_config
app_config.get_settings.cache_clear()

import routers.processing as processing_router
from main import app
from utils.file_validation import resolve_safe_upload_path, validate_file_signature


def make_docx_file(path: str, *, include_traversal: bool = False, bomb: bool = False):
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", "<Types></Types>")
        zf.writestr("word/document.xml", "<w:document><w:body/></w:document>")
        if include_traversal:
            zf.writestr("../../outside_escape.txt", "escape")
        if bomb:
            # 2MB of 'A' compresses far above 100:1 ratio
            zf.writestr("word/media/huge.bin", b"A" * (2 * 1024 * 1024))


async def test_path_containment_and_archive_security():
    hdr = {"X-Internal-API-Key": SYNTHETIC_INTERNAL_KEY}

    # Prepare valid file inside UPLOAD_DIR and secret file outside UPLOAD_DIR
    inside_txt = os.path.join(UPLOAD_ROOT, "valid.txt")
    with open(inside_txt, "w", encoding="utf-8") as f:
        f.write("Legitimate uploaded text content inside UPLOAD_DIR.")

    outside_txt = os.path.join(OUTSIDE_ROOT, "secret.txt")
    with open(outside_txt, "w", encoding="utf-8") as f:
        f.write("Sensitive host file outside UPLOAD_DIR.")

    # Unit checks for resolve_safe_upload_path
    assert resolve_safe_upload_path(inside_txt, UPLOAD_ROOT) == os.path.realpath(inside_txt)
    for bad_path in [
        "../outside/secret.txt",
        "sub/../../outside/secret.txt",
        outside_txt,
        "/etc/passwd",
        UPLOAD_ROOT,  # directory itself, not file inside
    ]:
        raised = False
        try:
            resolve_safe_upload_path(bad_path, UPLOAD_ROOT)
        except ValueError:
            raised = True
        assert raised, f"Expected ValueError for path {bad_path!r}"

    # HTTP /process rejects traversal & external paths BEFORE touching text_extractor
    ext_guard = patch.object(processing_router.text_extractor, "extract", side_effect=AssertionError("text_extractor must not be called for outside paths"))
    with ext_guard:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            for bad_path in ["../outside/secret.txt", outside_txt, "/etc/passwd"]:
                res = await client.post("/process", headers=hdr, json={
                    "document_id": "doc_escape",
                    "file_path": bad_path,
                    "file_type": "txt",
                    "original_filename": "secret.txt",
                    "owner_id": "owner_1",
                })
                assert res.status_code == 400, f"Expected 400 for {bad_path!r}, got {res.status_code}: {res.text}"
                assert res.json()["success"] is False

    # HTTP /process rejects spoofed PDF/PNG/DOCX & traversal/bomb DOCX
    spoof_pdf = os.path.join(UPLOAD_ROOT, "spoof.pdf")
    with open(spoof_pdf, "wb") as f:
        f.write(b"<html>not pdf</html>")

    spoof_png = os.path.join(UPLOAD_ROOT, "spoof.png")
    with open(spoof_png, "wb") as f:
        f.write(b"%PDF-1.4\nspoof")

    trav_docx = os.path.join(UPLOAD_ROOT, "trav.docx")
    make_docx_file(trav_docx, include_traversal=True)

    bomb_docx = os.path.join(UPLOAD_ROOT, "bomb.docx")
    make_docx_file(bomb_docx, bomb=True)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        for fpath, ftype in [
            (spoof_pdf, "pdf"),
            (spoof_png, "png"),
            (trav_docx, "docx"),
            (bomb_docx, "docx"),
        ]:
            res = await client.post("/process", headers=hdr, json={
                "document_id": "doc_bad_sig",
                "file_path": fpath,
                "file_type": ftype,
                "original_filename": os.path.basename(fpath),
                "owner_id": "owner_1",
            })
            assert res.status_code == 400, f"Expected 400 for {fpath}, got {res.status_code}: {res.text}"
            assert res.json()["success"] is False

    # Valid files inside UPLOAD_DIR pass signature checks and complete /process cleanly
    good_pdf = os.path.join(UPLOAD_ROOT, "good.pdf")
    with open(good_pdf, "wb") as f:
        f.write(b"%PDF-1.4\nvalid\n")
    good_jpg = os.path.join(UPLOAD_ROOT, "good.jpg")
    with open(good_jpg, "wb") as f:
        f.write(b"\xff\xd8\xff\xe0jpg")
    good_png = os.path.join(UPLOAD_ROOT, "good.png")
    with open(good_png, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\npng")
    good_docx = os.path.join(UPLOAD_ROOT, "good.docx")
    make_docx_file(good_docx)

    for p, t in [(inside_txt, "txt"), (good_pdf, "pdf"), (good_jpg, "jpg"), (good_png, "png"), (good_docx, "docx")]:
        ok, err = validate_file_signature(p, t)
        assert ok is True, f"Valid {t} failed signature check: {err}"

    with patch.object(processing_router.classification_service, "classify", AsyncMock(return_value={"category": "Other", "confidence": 0.9})), \
         patch.object(processing_router.metadata_service, "extract", AsyncMock(return_value={})), \
         patch.object(processing_router.embedding_service, "generate_batch", return_value=[[0.1] * 384]), \
         patch.object(processing_router.vector_store, "ensure_collection"), \
         patch.object(processing_router.vector_store, "delete_document"), \
         patch.object(processing_router.vector_store, "add_chunks"), \
         patch.object(processing_router.bm25_service, "index_document"):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            ok_res = await client.post("/process", headers=hdr, json={
                "document_id": "doc_valid_inside",
                "file_path": inside_txt,
                "file_type": "txt",
                "original_filename": "valid.txt",
                "owner_id": "owner_1",
            })
            assert ok_res.status_code == 200, ok_res.text
            assert ok_res.json()["success"] is True


if __name__ == "__main__":
    try:
        asyncio.run(test_path_containment_and_archive_security())
        print("PASS: Phase 1 Python upload path containment and archive validation tests")
    finally:
        TEMP_ROOT.cleanup()
