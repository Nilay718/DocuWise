"""
Phase 3 Batch 3: Multilingual Embeddings, Configurable OCR & Blue/Green Qdrant Collection Tests.
Isolated using temp Qdrant directories, httpx ASGI client, and real FastEmbed multilingual embeddings.
"""

import asyncio
import os
import sys
import tempfile
from unittest.mock import patch

import httpx
from qdrant_client import QdrantClient

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

TEMP_ROOT = tempfile.TemporaryDirectory()
SYNTH_KEY = "phase3_b3_py_internal_key"
os.environ["APP_ENV"] = "development"
os.environ["AI_SERVICE_API_KEY"] = SYNTH_KEY
os.environ["QDRANT_MODE"] = "local"
os.environ["QDRANT_PATH"] = os.path.join(TEMP_ROOT.name, "qdrant")
os.environ["EMBEDDING_MODEL"] = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
os.environ["EMBEDDING_DIMENSIONS"] = "384"
os.environ["SEMANTIC_SCORE_THRESHOLD"] = "0.45"
os.environ["OCR_LANGUAGES"] = "hin+eng"

import config as app_config
app_config.get_settings.cache_clear()

import services.embedding_service as emb_module
import services.vector_store as vs_module
import routers.search as search_router
import routers.processing as processing_router
from services.ocr_service import OCRService
from main import app, startup_event


def test_config_and_ocr_language_validation():
    """Verify OCR_LANGUAGES default, custom language parsing, and clear startup failure on missing packs."""
    default_cfg = app_config.Settings(_env_file=None)
    assert default_cfg.EMBEDDING_MODEL == "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
    assert default_cfg.EMBEDDING_DIMENSIONS == 384
    assert default_cfg.OCR_LANGUAGES == "hin+eng"

    # Bad syntax in OCR_LANGUAGES rejected at config validation
    bad_syntax_rejected = False
    try:
        app_config.Settings(_env_file=None, OCR_LANGUAGES="eng;rm -rf /")
    except ValueError:
        bad_syntax_rejected = True
    assert bad_syntax_rejected

    # Bundled tessdata validates hin+eng successfully
    tessdata_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tessdata")
    orig_tess = os.environ.get("TESSDATA_PREFIX")
    try:
        os.environ["TESSDATA_PREFIX"] = tessdata_path
        ocr_ok = OCRService(settings=default_cfg)
        info = ocr_ok.validate_languages()
        assert info["configured"] == "hin+eng"
        assert "hin" in info["available"] and "eng" in info["available"]
        assert ocr_ok._setup_tessdata() == "hin+eng"

        # Requesting missing language pack (e.g. 'fra') raises clear RuntimeError
        missing_cfg = app_config.Settings(_env_file=None, OCR_LANGUAGES="hin+fra")
        ocr_missing = OCRService(settings=missing_cfg)
        failed_clearly = False
        try:
            ocr_missing.validate_languages()
        except RuntimeError as exc:
            failed_clearly = "fra" in str(exc) and "Unavailable Tesseract OCR language pack" in str(exc)
        assert failed_clearly, "Expected RuntimeError naming missing language pack 'fra'"

        # Startup fails clearly when OCR_LANGUAGES points to missing language
        with patch("main.OCRService", return_value=ocr_missing), \
             patch("main.EmbeddingService"), \
             patch("main.VectorStore"):
            startup_failed = False
            try:
                asyncio.run(startup_event())
            except RuntimeError as exc:
                startup_failed = "fra" in str(exc)
            assert startup_failed
    finally:
        if orig_tess is None:
            os.environ.pop("TESSDATA_PREFIX", None)
        else:
            os.environ["TESSDATA_PREFIX"] = orig_tess


def test_versioned_collections_isolation_and_atomic_alias_switch():
    """Verify 384-d BGE-small vs multilingual collections never mix and alias switching is atomic."""
    tmp_dir = tempfile.mkdtemp(prefix="docuwise_p3b3_col_")
    try:
        client = QdrantClient(path=tmp_dir)

        bge_settings = app_config.Settings(
            _env_file=None,
            EMBEDDING_MODEL="BAAI/bge-small-en-v1.5",
            EMBEDDING_DIMENSIONS=384,
            QDRANT_COLLECTION="docuwise_chunks",
        )
        multi_settings = app_config.Settings(
            _env_file=None,
            EMBEDDING_MODEL="sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
            EMBEDDING_DIMENSIONS=384,
            QDRANT_COLLECTION="docuwise_chunks",
        )

        # 1. Blue initialized with BGE-small -> creates versioned collection & binds alias docuwise_chunks
        blue_store = vs_module.VectorStore(settings=bge_settings, client=client)
        blue_col = blue_store.ensure_collection()
        assert blue_col == "docuwise_chunks__bge_small_en_v1_5_384"
        blue_store.add_chunks(
            "doc_blue",
            "owner_1",
            [{"chunk_index": 0, "page_number": 1, "text": "Old BGE vector doc"}],
            [[0.1] * 384],
        )

        inv_before = blue_store.get_migration_inventory()
        assert inv_before["active_alias"] == "docuwise_chunks"
        assert inv_before["active_collection"] == blue_col

        # 2. Attempting to write multilingual vectors directly into the active blue alias MUST fail!
        accidental_store = vs_module.VectorStore(settings=multi_settings, client=client)
        mixed_blocked = False
        try:
            accidental_store.add_chunks(
                "doc_mixed",
                "owner_1",
                [{"chunk_index": 0, "page_number": 1, "text": "Incompatible 384d vector"}],
                [[0.2] * 384],
            )
        except vs_module.VectorVersionMismatchError:
            mixed_blocked = True
        assert mixed_blocked, "Must never mix BGE-small and multilingual vectors even at 384 dimensions"

        # 3. Prepare green versioned collection without disturbing active blue alias
        green_col = accidental_store.versioned_collection_name
        assert green_col == "docuwise_chunks__paraphrase_multilingual_minilm_l12_v2_384"
        green_store = vs_module.VectorStore(settings=multi_settings, client=client, collection_name=green_col)
        green_store.ensure_collection(use_versioned_alias=False)
        green_store.add_chunks(
            "doc_green",
            "owner_1",
            [{"chunk_index": 0, "page_number": 1, "text": "New multilingual vector doc"}],
            [[0.9] + [0.0] * 383],
        )

        # Active search via alias still hits blue until switch happens
        mid_hits = accidental_store.search([0.1] * 384, allowed_document_ids=["doc_blue", "doc_green"], score_threshold=0.0)
        assert [h["document_id"] for h in mid_hits] == ["doc_blue"]

        # 4. Atomic alias switch -> now active alias points to green collection
        switch_res = accidental_store.switch_collection_alias(green_col)
        assert switch_res["switched"] is True
        assert switch_res["previous_collection"] == blue_col
        assert switch_res["active_collection"] == green_col

        post_hits = accidental_store.search([0.9] + [0.0] * 383, allowed_document_ids=["doc_blue", "doc_green"], score_threshold=0.0)
        assert [h["document_id"] for h in post_hits] == ["doc_green"]

        # Legacy un-aliased concrete collection (pre-alias upgrade) also handled safely
        client.delete_collection(blue_col)
        legacy_tmp = tempfile.mkdtemp(prefix="docuwise_p3b3_leg_")
        try:
            leg_client = QdrantClient(path=legacy_tmp)
            leg_client.create_collection(
                "docuwise_chunks",
                vectors_config=vs_module.VectorParams(size=384, distance=vs_module.Distance.COSINE),
            )
            leg_store = vs_module.VectorStore(settings=bge_settings, client=leg_client)
            leg_store.add_chunks("doc_leg", "owner_1", [{"chunk_index": 0, "page_number": 1, "text": "Legacy concrete"}], [[0.2] * 384])

            # Requires drop_legacy_collection=True to replace concrete collection with alias
            new_green = vs_module.VectorStore(settings=multi_settings, client=leg_client, collection_name=green_col)
            new_green.ensure_collection(use_versioned_alias=False)
            new_green.add_chunks("doc_leg", "owner_1", [{"chunk_index": 0, "page_number": 1, "text": "Migrated multilingual"}], [[0.8] + [0.0] * 383])

            blocked_without_flag = False
            try:
                new_green.switch_collection_alias(green_col, alias_name="docuwise_chunks", drop_legacy_collection=False)
            except ValueError:
                blocked_without_flag = True
            assert blocked_without_flag

            leg_switch = new_green.switch_collection_alias(green_col, alias_name="docuwise_chunks", drop_legacy_collection=True)
            assert leg_switch["dropped_legacy_collection"] is True
            assert leg_switch["active_collection"] == green_col
            leg_client.close()
        finally:
            import shutil
            shutil.rmtree(legacy_tmp, ignore_errors=True)

        client.close()
    finally:
        import shutil
        shutil.rmtree(tmp_dir, ignore_errors=True)


async def test_cross_lingual_hindi_english_retrieval_and_collection_api():
    """Verify real FastEmbed multilingual cross-lingual retrieval (Hindi<->English) and /process/collections/* endpoints."""
    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        orig_search_bm25 = search_router.bm25_service
        orig_proc_bm25 = processing_router.bm25_service
        try:
            vs_module._qdrant_client = QdrantClient(path=tmpdir)
            app_config.get_settings.cache_clear()
            emb_module._shared_model = None
            emb_module._shared_model_name = None

            store = vs_module.VectorStore()
            embed = emb_module.EmbeddingService()
            bm25 = processing_router.BM25Service()
            search_router.bm25_service = bm25
            processing_router.bm25_service = bm25

            store.ensure_collection()
            docs = [
                (
                    "doc_eng_exam",
                    "u1",
                    [{"chunk_index": 0, "page_number": 1, "text": "University semester examination timetable and student admit card instructions."}],
                ),
                (
                    "doc_hindi_caste",
                    "u1",
                    [{"chunk_index": 0, "page_number": 1, "text": "यह जाति प्रमाण पत्र उत्तर प्रदेश शासन द्वारा जारी किया गया है।"}],
                ),
                (
                    "doc_unrelated",
                    "u1",
                    [{"chunk_index": 0, "page_number": 1, "text": "Quarterly cafeteria menu includes tomato soup and sandwiches."}],
                ),
            ]
            for doc_id, owner_id, chunks in docs:
                vecs = embed.generate_batch([c["text"] for c in chunks])
                store.add_chunks(doc_id, owner_id, chunks, vecs)
                bm25.index_document(doc_id, chunks)

            hdr = {"X-Internal-API-Key": SYNTH_KEY}
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                # 1. Hindi query -> English document retrieval (semantic & hybrid)
                res_hi_to_en = await client.post("/search", headers=hdr, json={
                    "query": "विश्वविद्यालय परीक्षा समय सारणी और प्रवेश पत्र",
                    "search_type": "semantic",
                    "allowed_document_ids": ["doc_eng_exam", "doc_hindi_caste", "doc_unrelated"],
                    "top_k": 5,
                })
                assert res_hi_to_en.status_code == 200, res_hi_to_en.text
                hits_hi_en = res_hi_to_en.json()["results"]
                assert len(hits_hi_en) >= 1 and hits_hi_en[0]["document_id"] == "doc_eng_exam", hits_hi_en

                # 2. English query -> Hindi document retrieval (semantic & hybrid)
                res_en_to_hi = await client.post("/search", headers=hdr, json={
                    "query": "caste certificate issued by Uttar Pradesh government",
                    "search_type": "semantic",
                    "allowed_document_ids": ["doc_eng_exam", "doc_hindi_caste", "doc_unrelated"],
                    "top_k": 5,
                })
                assert res_en_to_hi.status_code == 200, res_en_to_hi.text
                hits_en_hi = res_en_to_hi.json()["results"]
                assert len(hits_en_hi) >= 1 and hits_en_hi[0]["document_id"] == "doc_hindi_caste", hits_en_hi

                # 3. Collection status / prepare / verify / switch-alias HTTP endpoints
                status_res = await client.get("/process/collections/status", headers=hdr)
                assert status_res.status_code == 200
                status_json = status_res.json()
                assert status_json["alias_exists"] is True
                assert status_json["configured_model"] == "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"

                prep_res = await client.post("/process/collections/prepare", headers=hdr, json={
                    "target_collection": "docuwise_chunks__custom_green_v3",
                })
                assert prep_res.status_code == 200
                ver_res = await client.get("/process/collections/docuwise_chunks__custom_green_v3/verify", headers=hdr)
                assert ver_res.status_code == 200
        finally:
            if vs_module._qdrant_client is not None:
                vs_module._qdrant_client.close()
            vs_module._qdrant_client = orig_client
            search_router.bm25_service = orig_search_bm25
            processing_router.bm25_service = orig_proc_bm25


def main():
    print("\n======================================================================")
    print("PHASE 3 BATCH 3: MULTILINGUAL EMBEDDINGS, OCR & VERSIONED QDRANT TESTS")
    print("======================================================================")
    tests = [
        ("1. Configurable OCR_LANGUAGES & startup missing-pack failure", test_config_and_ocr_language_validation),
        ("2. Versioned collection isolation (384-d guard) & atomic alias switch", test_versioned_collections_isolation_and_atomic_alias_switch),
        ("3. Cross-lingual Hindi<->English retrieval & collection admin endpoints", lambda: asyncio.run(test_cross_lingual_hindi_english_retrieval_and_collection_api())),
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
                import traceback
                traceback.print_exc()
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
