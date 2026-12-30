"""Focused Phase 3 Batch 1 tests: Qdrant Server config, keyword payload indexes,
deterministic UUIDv5 chunk upserts/deletes, idempotent reprocessing, and multi-worker BM25/hybrid parity.
"""

import os
import shutil
import sys
import tempfile
from unittest.mock import patch

import httpx

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("AI_SERVICE_API_KEY", "test-internal-key")

from pydantic import ValidationError
from qdrant_client import QdrantClient
from qdrant_client.models import PayloadSchemaType

import config as app_config
import services.vector_store as vs_module
import routers.search as search_router
import routers.processing as processing_router
from services.bm25_service import BM25Service
from utils.rrf import reciprocal_rank_fusion


def test_qdrant_config_and_fail_closed_validation():
    """Verify server settings, timeout bounds, and fail-closed production checks."""
    dev_cfg = app_config.Settings(
        _env_file=None,
        APP_ENV="development",
        QDRANT_MODE="local",
    )
    assert dev_cfg.QDRANT_MODE == "local"
    assert dev_cfg.QDRANT_TIMEOUT == 15.0
    assert dev_cfg.BM25_BACKEND == "auto"

    prod_ok = app_config.Settings(
        _env_file=None,
        APP_ENV="production",
        QDRANT_MODE="server",
        QDRANT_URL="https://qdrant.internal:6333",
        QDRANT_API_KEY="strong-qdrant-secret",
        QDRANT_TIMEOUT=20.0,
        QDRANT_PREFER_GRPC=True,
    )
    assert prod_ok.QDRANT_URL == "https://qdrant.internal:6333"
    assert prod_ok.QDRANT_API_KEY == "strong-qdrant-secret"
    assert prod_ok.QDRANT_TIMEOUT == 20.0
    assert prod_ok.QDRANT_PREFER_GRPC is True

    # Production fails closed on local mode, missing API key, or invalid URL/timeout
    for bad_kwargs in [
        {"APP_ENV": "production", "QDRANT_MODE": "local", "QDRANT_API_KEY": "k"},
        {"APP_ENV": "production", "QDRANT_MODE": "server", "QDRANT_URL": "http://qdrant:6333", "QDRANT_API_KEY": "   "},
        {"APP_ENV": "development", "QDRANT_MODE": "server", "QDRANT_URL": "ftp://bad-scheme:6333"},
        {"APP_ENV": "development", "QDRANT_MODE": "local", "QDRANT_TIMEOUT": 0},
        {"APP_ENV": "development", "BM25_BACKEND": "invalid_mode"},
    ]:
        try:
            app_config.Settings(_env_file=None, **bad_kwargs)
            raise AssertionError(f"Expected validation failure for {bad_kwargs}")
        except (ValidationError, ValueError):
            pass


def test_server_client_init_and_payload_indexes():
    """Verify QdrantClient passes api_key/timeout and creates keyword payload indexes on server mode."""
    recorded_init = []
    recorded_indexes = []
    existing_collections = []

    class FakeCollection:
        def __init__(self, name):
            self.name = name

    class FakeCollectionsResp:
        def __init__(self, names):
            self.collections = [FakeCollection(n) for n in names]

    class FakeQdrantClient:
        def __init__(self, **kwargs):
            recorded_init.append(kwargs)
        def get_collections(self):
            return FakeCollectionsResp(existing_collections)
        def create_collection(self, collection_name, vectors_config):
            existing_collections.append(collection_name)
        def create_payload_index(self, collection_name, field_name, field_schema):
            if (collection_name, field_name) in recorded_indexes:
                raise RuntimeError("Index already exists")
            recorded_indexes.append((collection_name, field_name, field_schema))
        def close(self):
            pass

    server_settings = app_config.Settings(
        _env_file=None,
        APP_ENV="production",
        QDRANT_MODE="server",
        QDRANT_URL="https://qdrant.prod.example:6333",
        QDRANT_API_KEY="prod-secret-key",
        QDRANT_TIMEOUT=25.0,
        QDRANT_PREFER_GRPC=True,
    )

    orig_singleton = vs_module._qdrant_client
    vs_module._qdrant_client = None
    try:
        with patch.object(vs_module, "QdrantClient", FakeQdrantClient), \
             patch.object(vs_module, "get_settings", return_value=server_settings):
            store = vs_module.VectorStore(settings=server_settings)
            assert store.is_connected() is True
            store.ensure_collection()
            # Calling ensure_collection again when collection & indexes already exist is idempotent
            store.ensure_collection()

        assert recorded_init == [{
            "url": "https://qdrant.prod.example:6333",
            "api_key": "prod-secret-key",
            "timeout": 25.0,
            "prefer_grpc": True,
        }]
        assert ("docuwise_chunks", "owner_id", PayloadSchemaType.KEYWORD) in recorded_indexes
        assert ("docuwise_chunks", "document_id", PayloadSchemaType.KEYWORD) in recorded_indexes
    finally:
        vs_module.reset_shared_client()
        vs_module._qdrant_client = orig_singleton


def test_deterministic_ids_and_idempotent_reprocessing():
    """Verify UUIDv5 deterministic IDs, in-place re-upsert, and stale tail pruning when chunks shrink."""
    tmp_dir = tempfile.mkdtemp(prefix="docuwise_p3b1_det_")
    try:
        shared_qdrant = QdrantClient(path=tmp_dir)
        cfg = app_config.Settings(_env_file=None, QDRANT_MODE="local", EMBEDDING_DIMENSIONS=4)
        store = vs_module.VectorStore(settings=cfg, client=shared_qdrant)
        store.ensure_collection()

        # Deterministic point ID stability
        assert (
            vs_module.deterministic_chunk_point_id("doc_1", 0)
            == vs_module.deterministic_chunk_point_id("doc_1", 0)
        )
        assert (
            vs_module.deterministic_chunk_point_id("doc_1", 0)
            != vs_module.deterministic_chunk_point_id("doc_1", 1)
        )

        # Initial upload: 4 chunks
        chunks_v1 = [
            {"chunk_index": i, "page_number": 1, "text": f"Version 1 chunk {i} Helios"}
            for i in range(4)
        ]
        vecs_v1 = [[0.5, 0.5, 0.5, 0.5] for _ in range(4)]
        ids_v1 = store.add_chunks("doc_1", "owner_a", chunks_v1, vecs_v1)
        assert len(ids_v1) == 4
        assert shared_qdrant.count(cfg.QDRANT_COLLECTION, exact=True).count == 4

        # Repeat exact upsert -> same deterministic IDs, total count stays 4
        ids_v1_repeat = store.add_chunks("doc_1", "owner_a", chunks_v1, vecs_v1)
        assert ids_v1_repeat == ids_v1
        assert shared_qdrant.count(cfg.QDRANT_COLLECTION, exact=True).count == 4

        # Reprocess shrinks document from 4 chunks down to 2 chunks -> chunks 2 & 3 must be pruned
        chunks_v2 = [
            {"chunk_index": 0, "page_number": 1, "text": "Version 2 updated chunk 0 KP-402-V"},
            {"chunk_index": 1, "page_number": 2, "text": "Version 2 updated chunk 1 Bengaluru"},
        ]
        vecs_v2 = [[0.6, 0.4, 0.5, 0.5], [0.4, 0.6, 0.5, 0.5]]
        ids_v2 = store.add_chunks("doc_1", "owner_a", chunks_v2, vecs_v2)
        assert ids_v2 == ids_v1[:2]
        assert shared_qdrant.count(cfg.QDRANT_COLLECTION, exact=True).count == 2

        stored = store.get_chunks_for_documents(["doc_1"])
        assert [c["text"] for c in stored["doc_1"]] == [
            "Version 2 updated chunk 0 KP-402-V",
            "Version 2 updated chunk 1 Bengaluru",
        ]

        # Delete cleans cleanly
        del_res = store.delete_document("doc_1")
        assert del_res == {"deleted": True, "remaining_points": 0}
        assert shared_qdrant.count(cfg.QDRANT_COLLECTION, exact=True).count == 0
    finally:
        shared_qdrant.close()
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_multi_worker_bm25_and_hybrid_parity_across_two_instances():
    """Simulate two completely separate FastAPI worker instances sharing one Qdrant backend."""
    tmp_dir = tempfile.mkdtemp(prefix="docuwise_p3b1_parity_")
    try:
        shared_qdrant = QdrantClient(path=tmp_dir)
        cfg = app_config.Settings(_env_file=None, QDRANT_MODE="local", EMBEDDING_DIMENSIONS=4, BM25_BACKEND="qdrant")

        # Two completely independent instances with separate in-memory objects
        store_a = vs_module.VectorStore(settings=cfg, client=shared_qdrant)
        bm25_a = BM25Service(vector_store=store_a, shared_qdrant=True)

        store_b = vs_module.VectorStore(settings=cfg, client=shared_qdrant)
        bm25_b = BM25Service(vector_store=store_b, shared_qdrant=True)

        store_a.ensure_collection()

        # Worker A indexes doc_slash (identifier + Hindi) and doc_note
        chunks_slash = [
            {"chunk_index": 0, "page_number": 1, "text": "Official notice KNIT/CSE/2026/01 examination schedule."},
            {"chunk_index": 1, "page_number": 2, "text": "यह प्रमाण पत्र सत्यापन हेतु जारी किया गया है।"},
        ]
        vecs_slash = [[0.9, 0.1, 0.0, 0.0], [0.8, 0.2, 0.0, 0.0]]
        store_a.add_chunks("doc_slash", "owner_u1", chunks_slash, vecs_slash)
        bm25_a.index_document("doc_slash", chunks_slash)

        chunks_note = [
            {"chunk_index": 0, "page_number": 1, "text": "Project Helios thermal telemetry Bengaluru validation."},
        ]
        store_a.add_chunks("doc_note", "owner_u1", chunks_note, [[0.1, 0.9, 0.0, 0.0]])
        bm25_a.index_document("doc_note", chunks_note)

        # Confirm Worker B has zero documents in local _documents RAM, yet returns identical results!
        assert bm25_b._documents == {}
        scope_ids = ["doc_slash", "doc_note"]

        for q in ["KNIT/CSE/2026/01", "प्रमाण", "Bengaluru"]:
            hits_a = bm25_a.search(q, allowed_document_ids=scope_ids, top_k=10)
            hits_b = bm25_b.search(q, allowed_document_ids=scope_ids, top_k=10)
            assert [(h["document_id"], h["chunk_index"]) for h in hits_a] == [
                (h["document_id"], h["chunk_index"]) for h in hits_b
            ], f"Mismatch across instances for {q!r}"
            assert len(hits_b) >= 1

            # Verify Hybrid RRF parity across Worker A and Worker B
            sem_a = store_a.search([0.85, 0.15, 0.0, 0.0], allowed_document_ids=scope_ids, top_k=10)
            sem_b = store_b.search([0.85, 0.15, 0.0, 0.0], allowed_document_ids=scope_ids, top_k=10)
            hyb_a = reciprocal_rank_fusion([hits_a, sem_a])
            hyb_b = reciprocal_rank_fusion([hits_b, sem_b])
            assert [(h["document_id"], h["chunk_index"]) for h in hyb_a] == [
                (h["document_id"], h["chunk_index"]) for h in hyb_b
            ]

        # Spelling correction also stays identical and owner-isolated on Worker B
        fixed_b, _ = bm25_b.resolve_query_spelling("Bengalru", allowed_document_ids=scope_ids)
        assert fixed_b.lower() == "bengaluru", f"Expected typo resolution on Worker B, got {fixed_b!r}"

        # Per-request scope deduplicates Qdrant calls within a single request
        scroll_calls = 0
        orig_get_chunks = store_b.get_chunks_for_documents
        def counting_get_chunks(doc_ids):
            nonlocal scroll_calls
            scroll_calls += 1
            return orig_get_chunks(doc_ids)

        store_b.get_chunks_for_documents = counting_get_chunks
        with bm25_b.request_scope():
            bm25_b.resolve_query_spelling("Bengalru", allowed_document_ids=scope_ids)
            bm25_b.search("Bengaluru", allowed_document_ids=scope_ids)
            bm25_b.get_document_chunks("doc_note", limit=1)
        assert scroll_calls == 1, f"Expected 1 scoped Qdrant query per request, got {scroll_calls}"
        store_b.get_chunks_for_documents = orig_get_chunks

        # Worker A deletes doc_note -> Worker B immediately stops seeing doc_note without restart
        store_a.delete_document("doc_note")
        assert bm25_b.search("Bengaluru", allowed_document_ids=scope_ids, top_k=10) == []

        # Worker A reprocesses doc_slash replacing text -> Worker B sees updated text immediately
        store_a.add_chunks(
            "doc_slash",
            "owner_u1",
            [{"chunk_index": 0, "page_number": 1, "text": "Reprocessed archive notice DW-2026-NEW"}],
            [[0.9, 0.1, 0.0, 0.0]],
        )
        assert len(bm25_b.search("DW-2026-NEW", allowed_document_ids=scope_ids, top_k=10)) == 1
        assert bm25_b.search("KNIT/CSE/2026/01", allowed_document_ids=scope_ids, top_k=10) == []
    finally:
        shared_qdrant.close()
        shutil.rmtree(tmp_dir, ignore_errors=True)


def run_all():
    tests = [
        ("1. Qdrant server configuration & fail-closed production validation", test_qdrant_config_and_fail_closed_validation),
        ("2. Qdrant server client auth/timeout & owner_id/document_id keyword indexes", test_server_client_init_and_payload_indexes),
        ("3. Deterministic UUIDv5 chunk IDs & idempotent stale-chunk pruning on reprocess", test_deterministic_ids_and_idempotent_reprocessing),
        ("4. Multi-worker shared retrieval state & keyword/hybrid search parity across two instances", test_multi_worker_bm25_and_hybrid_parity_across_two_instances),
    ]
    print("=" * 70)
    print("PHASE 3 BATCH 1: QDRANT SERVER & MULTI-WORKER RETRIEVAL TESTS")
    print("=" * 70)
    for label, fn in tests:
        fn()
        print(f"  PASSED: {label}")
    print("=" * 70)
    print(f"TOTAL: {len(tests)} | PASSED: {len(tests)} | FAILED: 0")
    print("=" * 70)


if __name__ == "__main__":
    run_all()
