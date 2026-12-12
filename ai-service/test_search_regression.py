import asyncio
import os
import sys
import tempfile
from unittest.mock import patch

import httpx

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("AI_SERVICE_API_KEY", "synthetic-test-internal-key")

from qdrant_client import QdrantClient
import config as app_config
import services.vector_store as vs_module
import routers.search as search_router
from services.bm25_service import BM25Service
from services.embedding_service import EmbeddingService
from utils.text_cleaner import clean_text
from main import app


def make_async_client():
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    )


def get_auth_headers():
    key = (app_config.get_settings().AI_SERVICE_API_KEY or "").strip()
    return {"X-Internal-API-Key": key} if key else {}


def _seed_corpus(store: vs_module.VectorStore, bm25: BM25Service, embed: EmbeddingService, docs: dict):
    store.ensure_collection()
    for doc_id, owner_id, chunks in docs:
        embs = embed.generate_batch([c["text"] for c in chunks])
        store.add_chunks(doc_id, owner_id, chunks, embs)
        bm25.index_document(doc_id, chunks)


async def test_bm25_small_corpus_and_half_df():
    """Verify Keyword search returns results on 1-chunk and 2-chunk corpora (>=50% DF)."""
    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        orig_bm25 = search_router.bm25_service
        try:
            vs_module._qdrant_client = QdrantClient(path=tmpdir)
            store = vs_module.VectorStore()
            bm25 = BM25Service()
            search_router.bm25_service = bm25
            embed = EmbeddingService()

            # 1-chunk corpus
            _seed_corpus(store, bm25, embed, [
                ("doc1", "u1", [{"chunk_index": 0, "page_number": 1, "text": "DocuWise report on KNIT Sultanpur project."}]),
            ])
            async with make_async_client() as client:
                r1 = await client.post("/search", headers=get_auth_headers(), json={
                    "query": "DocuWise",
                    "search_type": "keyword",
                    "allowed_document_ids": ["doc1"],
                })
                assert r1.status_code == 200 and r1.json()["total"] == 1, f"1-chunk failed: {r1.json()}"

            # 2-chunk corpus where 'DocuWise' appears in 100% and 'Qdrant' appears in 50%
            _seed_corpus(store, bm25, embed, [
                ("doc2", "u1", [{"chunk_index": 0, "page_number": 1, "text": "DocuWise report on Qdrant vector search."}]),
            ])
            async with make_async_client() as client:
                for q in ["DocuWise", "Qdrant"]:
                    r2 = await client.post("/search", headers=get_auth_headers(), json={
                        "query": q,
                        "search_type": "keyword",
                        "allowed_document_ids": ["doc1", "doc2"],
                    })
                    assert r2.status_code == 200 and r2.json()["total"] >= 1, f"2-chunk {q!r} failed: {r2.json()}"
        finally:
            if vs_module._qdrant_client is not None:
                vs_module._qdrant_client.close()
            vs_module._qdrant_client = orig_client
            search_router.bm25_service = orig_bm25


async def test_document_codes_and_hindi_tokenization():
    """Verify exact codes (/, -, _) and Hindi Devanagari words tokenize accurately."""
    cleaned = clean_text("यह जाति प्रमाण पत्र क्रमांक KNIT/CSE/2026/01 है।")
    assert "प्रमाण" in cleaned and "पत्र" in cleaned, f"clean_text broke Hindi: {cleaned}"

    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        orig_bm25 = search_router.bm25_service
        try:
            vs_module._qdrant_client = QdrantClient(path=tmpdir)
            store = vs_module.VectorStore()
            bm25 = BM25Service()
            search_router.bm25_service = bm25
            embed = EmbeddingService()

            _seed_corpus(store, bm25, embed, [
                ("doc_slash", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Official notice KNIT/CSE/2026/01 academic schedule."}]),
                ("doc_hyphen", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Circular code KNIT-CSE-2026-01 examination instructions."}]),
                ("doc_noise_2026", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Annual sports meet 2026 and hostel 01 guidelines."}]),
                ("doc_hindi_ok", "u1", [{"chunk_index": 0, "page_number": 1, "text": "यह जाति प्रमाण पत्र उत्तर प्रदेश शासन द्वारा जारी किया गया है।"}]),
                ("doc_hindi_other", "u1", [{"chunk_index": 0, "page_number": 1, "text": "परम आदरणीय राम ने अपना काम समय पर पूरा किया।"}]),
            ])
            all_ids = ["doc_slash", "doc_hyphen", "doc_noise_2026", "doc_hindi_ok", "doc_hindi_other"]

            async with make_async_client() as client:
                # Exact slash code in Keyword and Hybrid
                for mode in ["keyword", "hybrid"]:
                    res = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "KNIT/CSE/2026/01",
                        "search_type": mode,
                        "allowed_document_ids": all_ids,
                    })
                    body = res.json()
                    doc_ids = [item["document_id"] for item in body["results"]]
                    assert doc_ids == ["doc_slash"], f"{mode} slash code expected ['doc_slash'], got {doc_ids}"

                # Exact hyphen code
                res_hyp = await client.post("/search", headers=get_auth_headers(), json={
                    "query": "KNIT-CSE-2026-01",
                    "search_type": "keyword",
                    "allowed_document_ids": all_ids,
                })
                assert [r["document_id"] for r in res_hyp.json()["results"]] == ["doc_hyphen"]

                # Partial component still works
                res_part = await client.post("/search", headers=get_auth_headers(), json={
                    "query": "2026",
                    "search_type": "keyword",
                    "allowed_document_ids": all_ids,
                })
                assert len(res_part.json()["results"]) == 3

                # Hindi query does not falsely match 'परम'/'राम'
                res_hin = await client.post("/search", headers=get_auth_headers(), json={
                    "query": "प्रमाण पत्र",
                    "search_type": "keyword",
                    "allowed_document_ids": all_ids,
                })
                assert [r["document_id"] for r in res_hin.json()["results"]] == ["doc_hindi_ok"]
        finally:
            if vs_module._qdrant_client is not None:
                vs_module._qdrant_client.close()
            vs_module._qdrant_client = orig_client
            search_router.bm25_service = orig_bm25


async def test_semantic_threshold_conceptual_and_gibberish():
    """Verify Semantic and Hybrid return conceptual hits, reject gibberish/unrelated, and preserve ownership."""
    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        orig_bm25 = search_router.bm25_service
        try:
            vs_module._qdrant_client = QdrantClient(path=tmpdir)
            store = vs_module.VectorStore()
            bm25 = BM25Service()
            search_router.bm25_service = bm25
            embed = EmbeddingService()

            _seed_corpus(store, bm25, embed, [
                ("doc_food", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Canteen menu includes tea, coffee, samosa, and snacks."}]),
                ("doc_tech", "u1", [{"chunk_index": 0, "page_number": 1, "text": "FastAPI microservice uses Qdrant vector database and JWT security."}]),
                ("doc_other_owner", "u2", [{"chunk_index": 0, "page_number": 1, "text": "Secret snack recipe for u2 only."}]),
            ])
            u1_ids = ["doc_food", "doc_tech"]

            async with make_async_client() as client:
                # Conceptual query without exact keyword overlap
                for mode in ["semantic", "hybrid"]:
                    res = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "snack food items",
                        "search_type": mode,
                        "allowed_document_ids": u1_ids,
                    })
                    body = res.json()
                    doc_ids = [r["document_id"] for r in body["results"]]
                    assert doc_ids == ["doc_food"], f"{mode} conceptual expected ['doc_food'], got {doc_ids}"
                    assert "doc_other_owner" not in doc_ids

                # Gibberish & out-of-domain rejected across all three modes
                for q in ["xyzzy_nonexistent_token_9999", "chocolate cake baking recipe ingredients"]:
                    for mode in ["keyword", "semantic", "hybrid"]:
                        res = await client.post("/search", headers=get_auth_headers(), json={
                            "query": q,
                            "search_type": mode,
                            "allowed_document_ids": u1_ids,
                        })
                        body = res.json()
                        assert body["total"] == 0 and body["results"] == [], (
                            f"{mode} should return 0 for {q!r}, got {body['results']}"
                        )
        finally:
            if vs_module._qdrant_client is not None:
                vs_module._qdrant_client.close()
            vs_module._qdrant_client = orig_client
            search_router.bm25_service = orig_bm25


async def test_reranker_gating_and_pagination_past_20():
    """Verify cross-encoder skips keyword mode and pagination returns results past 20."""
    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        orig_bm25 = search_router.bm25_service
        try:
            vs_module._qdrant_client = QdrantClient(path=tmpdir)
            store = vs_module.VectorStore()
            bm25 = BM25Service()
            search_router.bm25_service = bm25
            embed = EmbeddingService()

            docs = [
                (f"doc_p_{i}", "u1", [{"chunk_index": 0, "page_number": 1, "text": f"DocuWise pagination verification record number {i}."}])
                for i in range(28)
            ]
            _seed_corpus(store, bm25, embed, docs)
            doc_ids = [d[0] for d in docs]

            with patch.object(search_router.reranker_service, "rerank", wraps=search_router.reranker_service.rerank) as mock_rerank:
                async with make_async_client() as client:
                    # Keyword mode: page 2 (items 16..28) and rerank NOT called
                    res_kw = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "pagination",
                        "search_type": "keyword",
                        "allowed_document_ids": doc_ids,
                        "top_k": 30,
                        "page": 2,
                        "limit": 15,
                    })
                    body_kw = res_kw.json()
                    assert body_kw["total"] == 28, f"Expected total=28, got {body_kw['total']}"
                    assert len(body_kw["results"]) == 13, f"Expected 13 on page 2, got {len(body_kw['results'])}"
                    assert body_kw["search_type"] == "keyword"
                    assert mock_rerank.call_count == 0, "Reranker should NOT run for keyword search"

                    # Semantic mode: page 2 and rerank IS called
                    res_sem = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "pagination",
                        "search_type": "semantic",
                        "allowed_document_ids": doc_ids,
                        "top_k": 30,
                        "page": 2,
                        "limit": 15,
                    })
                    body_sem = res_sem.json()
                    assert body_sem["total"] == 28 and len(body_sem["results"]) == 13
                    assert body_sem["search_type"] == "semantic"
                    assert mock_rerank.call_count == 1
        finally:
            if vs_module._qdrant_client is not None:
                vs_module._qdrant_client.close()
            vs_module._qdrant_client = orig_client
            search_router.bm25_service = orig_bm25


async def test_rrf_duplicate_chunk_dedup_and_unmatched_identifier_hybrid():
    """Verify RRF deduplicates intra-list keys and Hybrid blocks unmatched pure identifier fallback."""
    from utils.rrf import reciprocal_rank_fusion

    # 1. Unit check: duplicate key inside BM25 list cannot beat cross-list dual match or higher BM25 rank
    bm25_list = [
        {"document_id": "doc_best_bm25", "chunk_index": 0, "text": "Primary RAG chunk"},
        {"document_id": "doc_dup", "chunk_index": 0, "text": "Legacy duplicate chunk"},
        {"document_id": "doc_dup", "chunk_index": 0, "text": "Legacy duplicate chunk"},
    ]
    sem_list = [
        {"document_id": "doc_best_bm25", "chunk_index": 0, "text": "Primary RAG chunk"},
        {"document_id": "doc_sem_only", "chunk_index": 0, "text": "Semantic match"},
    ]
    fused = reciprocal_rank_fusion([bm25_list, sem_list], k=60)
    scores_by_doc = {r["document_id"]: r["relevance_score"] for r in fused}
    # doc_best_bm25 gets 1/61 + 1/61 = 2/61
    assert abs(scores_by_doc["doc_best_bm25"] - (2.0 / 61.0)) < 1e-9, scores_by_doc
    # doc_dup appeared twice in bm25_list at rank 2 (index 1) and 3 -> must get ONLY 1/62, NOT 1/62 + 1/63
    assert abs(scores_by_doc["doc_dup"] - (1.0 / 62.0)) < 1e-9, f"Duplicate boost leaked: {scores_by_doc}"
    # doc_sem_only is rank 2 in semantic -> ties doc_dup at 1/62 (never beaten by duplicate shift)
    assert abs(scores_by_doc["doc_sem_only"] - (1.0 / 62.0)) < 1e-9, scores_by_doc

    # 2. End-to-end Hybrid check: unmatched pure identifiers (xyzzy9999, MISSING-CODE-9999) do not fall back to OCR/underscore noise
    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        orig_bm25 = search_router.bm25_service
        try:
            vs_module._qdrant_client = QdrantClient(path=tmpdir)
            store = vs_module.VectorStore()
            bm25 = BM25Service()
            search_router.bm25_service = bm25
            embed = EmbeddingService()

            _seed_corpus(store, bm25, embed, [
                ("doc_ocr_noise", "u1", [{"chunk_index": 0, "page_number": 6, "text": "te tS जा! छत fl कि instagram.cama: Tristan, We've disabled your account"}]),
                ("doc_underscores", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Date: ________________________ Place: KNIT Sultanpur | Department Seal"}]),
                ("doc_rag", "u1", [{"chunk_index": 0, "page_number": 2, "text": "Retrieval-Augmented Generation (RAG) mitigates hallucinations by grounding responses in source citations."}]),
            ])
            all_ids = ["doc_ocr_noise", "doc_underscores", "doc_rag"]

            async with make_async_client() as client:
                for q in ["xyzzy9999", "MISSING-CODE-9999"]:
                    res = await client.post("/search", headers=get_auth_headers(), json={
                        "query": q,
                        "search_type": "hybrid",
                        "allowed_document_ids": all_ids,
                    })
                    body = res.json()
                    assert body["total"] == 0 and body["results"] == [], (
                        f"Hybrid leaked fallback noise for unmatched identifier {q!r}: {body['results']}"
                    )

                # Valid natural-language conceptual query still returns relevant RAG doc in Hybrid & Semantic
                for mode in ["semantic", "hybrid"]:
                    res_rag = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "how does RAG prevent hallucinations",
                        "search_type": mode,
                        "allowed_document_ids": all_ids,
                    })
                    body_rag = res_rag.json()
                    assert body_rag["total"] >= 1 and body_rag["results"][0]["document_id"] == "doc_rag", (
                        f"{mode} failed conceptual RAG query: {body_rag}"
                    )
        finally:
            if vs_module._qdrant_client is not None:
                vs_module._qdrant_client.close()
            vs_module._qdrant_client = orig_client
            search_router.bm25_service = orig_bm25


async def test_semantic_pure_identifier_lexical_confirmation():
    """Verify Semantic mode applies exact-token lexical confirmation ONLY to pure identifier queries."""
    # Unit checks for classifier boundary cases
    assert search_router._classify_pure_identifier_query("xyzzy9999") == (True, ["xyzzy9999"])
    assert search_router._classify_pure_identifier_query("_nilayranjan_09") == (True, ["_nilayranjan_09"])
    assert search_router._classify_pure_identifier_query("TEST-9900-0001") == (True, ["test-9900-0001"])
    assert search_router._classify_pure_identifier_query("good") == (False, [])
    assert search_router._classify_pure_identifier_query("how does RAG prevent hallucinations") == (False, [])
    assert search_router._classify_pure_identifier_query("no TEST-9900-0001") == (False, ["test-9900-0001"])

    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        orig_bm25 = search_router.bm25_service
        try:
            vs_module._qdrant_client = QdrantClient(path=tmpdir)
            store = vs_module.VectorStore()
            bm25 = BM25Service()
            search_router.bm25_service = bm25
            embed = EmbeddingService()

            _seed_corpus(store, bm25, embed, [
                ("doc_ocr_noise", "u1", [{"chunk_index": 0, "page_number": 6, "text": "te tS जा! छत fl कि instagram.cama: Tristan, We've disabled your account"}]),
                ("doc_underscores", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Date: ________________________ Place: KNIT Sultanpur | Department Seal"}]),
                ("doc_nilay_url", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Certificate for Nilay Ranjan issued at https://example.org/cert/09"}]),
                ("doc_partial_under", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Backup account my_nilayranjan_09_backup archived"}]),
                ("doc_exact_handle", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Profile handle @_nilayranjan_09 verified"}]),
                ("doc_apollo_exact", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Mission Apollo123 telemetry status nominal"}]),
                ("doc_apollo_partial", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Mission Apollo1234 telemetry status nominal"}]),
                ("doc_hyphen_lower", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Reference code test-9900-0001 approved for release"}]),
                ("doc_hyphen_extra", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Reference code TEST-9900-0001-EXTRA archived"}]),
                ("doc_hindi_cert", "u1", [{"chunk_index": 0, "page_number": 1, "text": "निवास प्रमाण पत्र उत्तर प्रदेश सरकार द्वारा जारी"}]),
                ("doc_rag", "u1", [{"chunk_index": 0, "page_number": 2, "text": "Retrieval-Augmented Generation (RAG) mitigates hallucinations by grounding responses in source citations."}]),
            ])
            all_ids = [
                "doc_ocr_noise",
                "doc_underscores",
                "doc_nilay_url",
                "doc_partial_under",
                "doc_exact_handle",
                "doc_apollo_exact",
                "doc_apollo_partial",
                "doc_hyphen_lower",
                "doc_hyphen_extra",
                "doc_hindi_cert",
                "doc_rag",
            ]

            async with make_async_client() as client:
                # 1. OOV / unmatched handle queries return 0 Semantic hits (no OCR/underscore noise)
                for q in ["xyzzy9999", "_unknown_handle_01"]:
                    res = await client.post("/search", headers=get_auth_headers(), json={
                        "query": q,
                        "search_type": "semantic",
                        "allowed_document_ids": all_ids,
                    })
                    assert res.status_code == 200
                    body = res.json()
                    assert body["total"] == 0 and body["results"] == [], (
                        f"Semantic leaked OOV false positives for {q!r}: {body['results']}"
                    )

                # 2. _nilayranjan_09 never returns partial-substring or subword/URL false positives
                res_handle = await client.post("/search", headers=get_auth_headers(), json={
                    "query": "_nilayranjan_09",
                    "search_type": "semantic",
                    "allowed_document_ids": all_ids,
                })
                assert res_handle.status_code == 200
                handle_docs = [r["document_id"] for r in res_handle.json()["results"]]
                assert "doc_nilay_url" not in handle_docs, handle_docs
                assert "doc_partial_under" not in handle_docs, handle_docs
                assert "doc_ocr_noise" not in handle_docs, handle_docs
                assert "doc_underscores" not in handle_docs, handle_docs
                assert handle_docs == ["doc_exact_handle"], f"Expected only exact @_nilayranjan_09 match, got: {handle_docs}"

                # 3. Valid alphanumeric & hyphenated codes match case-insensitively without substring leakage, preserving cosine score
                res_apollo = await client.post("/search", headers=get_auth_headers(), json={
                    "query": "Apollo123",
                    "search_type": "semantic",
                    "allowed_document_ids": all_ids,
                })
                apollo_results = res_apollo.json()["results"]
                assert [r["document_id"] for r in apollo_results] == ["doc_apollo_exact"], apollo_results
                assert 0.64 <= apollo_results[0]["relevance_score"] <= 1.0, apollo_results[0]

                res_hyphen = await client.post("/search", headers=get_auth_headers(), json={
                    "query": "TEST-9900-0001",
                    "search_type": "semantic",
                    "allowed_document_ids": all_ids,
                })
                hyphen_results = res_hyphen.json()["results"]
                assert [r["document_id"] for r in hyphen_results] == ["doc_hyphen_lower"], hyphen_results
                assert 0.64 <= hyphen_results[0]["relevance_score"] <= 1.0, hyphen_results[0]

                # 4. Non-identifier conceptual and Hindi queries remain unaffected in Semantic mode
                res_rag = await client.post("/search", headers=get_auth_headers(), json={
                    "query": "how does RAG prevent hallucinations",
                    "search_type": "semantic",
                    "allowed_document_ids": all_ids,
                })
                assert res_rag.json()["results"][0]["document_id"] == "doc_rag", res_rag.json()

                res_hi = await client.post("/search", headers=get_auth_headers(), json={
                    "query": "प्रमाण पत्र",
                    "search_type": "semantic",
                    "allowed_document_ids": all_ids,
                })
                assert res_hi.json()["results"][0]["document_id"] == "doc_hindi_cert", res_hi.json()
        finally:
            if vs_module._qdrant_client is not None:
                vs_module._qdrant_client.close()
            vs_module._qdrant_client = orig_client
            search_router.bm25_service = orig_bm25


async def test_hybrid_pagination_pool_consistency_and_page1_counts():
    """Verify Page 1 & 2 share the 100-candidate pool, Hybrid RRF stays consistent, and Keyword/Semantic report >20 on Page 1."""
    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        orig_bm25 = search_router.bm25_service
        try:
            vs_module._qdrant_client = QdrantClient(path=tmpdir)
            store = vs_module.VectorStore()
            bm25 = BM25Service()
            search_router.bm25_service = bm25
            embed = EmbeddingService()

            # Seed 45 chunks with varied lexical vs conceptual density so top-30 and top-40
            # branch slices diverge if hybrid_top_k expands between Page 1 and Page 2.
            docs = []
            for i in range(45):
                if i < 20:
                    text = f"Reciprocal Rank Fusion (RRF) combines BM25 and dense retrieval scores item {i}."
                elif i < 35:
                    text = f"Hybrid fusion ranks candidate passages using reciprocal rank combination method {i}."
                else:
                    text = f"Reciprocal rank fusion merges sparse keyword and vector semantic search lists entry {i}."
                docs.append((f"doc_hp_{i}", "u1", [{"chunk_index": 0, "page_number": 1, "text": text}]))

            _seed_corpus(store, bm25, embed, docs)
            doc_ids = [d[0] for d in docs]

            with (
                patch.object(bm25, "search", wraps=bm25.search) as spy_bm25,
                patch.object(vs_module.VectorStore, "search", wraps=store.search) as spy_vs,
            ):
                async with make_async_client() as client:
                    # 1. Hybrid Page 1 (top_k=20) vs Page 2 (top_k=40) both use candidate_top_k=100
                    res_h1 = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "Reciprocal Rank Fusion",
                        "search_type": "hybrid",
                        "allowed_document_ids": doc_ids,
                        "top_k": 20,
                        "page": 1,
                        "limit": 20,
                    })
                    assert spy_bm25.call_args.kwargs["top_k"] == 100
                    assert spy_vs.call_args.kwargs["top_k"] == 100
                    body_h1 = res_h1.json()

                    res_h2 = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "Reciprocal Rank Fusion",
                        "search_type": "hybrid",
                        "allowed_document_ids": doc_ids,
                        "top_k": 40,
                        "page": 2,
                        "limit": 20,
                    })
                    assert spy_bm25.call_args.kwargs["top_k"] == 100
                    assert spy_vs.call_args.kwargs["top_k"] == 100
                    body_h2 = res_h2.json()

                    assert body_h1["total"] == body_h2["total"] == 45, (
                        f"Hybrid total shifted between Page 1 ({body_h1['total']}) and Page 2 ({body_h2['total']})"
                    )
                    assert len(body_h1["results"]) == 20
                    assert len(body_h2["results"]) == 20
                    p1_ids = [r["document_id"] for r in body_h1["results"]]
                    p2_ids = [r["document_id"] for r in body_h2["results"]]
                    assert set(p1_ids).isdisjoint(p2_ids), "Overlap found between Hybrid Page 1 and Page 2"

                    # 2. Keyword Page 1 uses 100-candidate floor and reports >20 total matches
                    res_kw1 = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "Reciprocal Rank Fusion",
                        "search_type": "keyword",
                        "allowed_document_ids": doc_ids,
                        "top_k": 20,
                        "page": 1,
                        "limit": 20,
                    })
                    assert spy_bm25.call_args.kwargs["top_k"] == 100
                    body_kw1 = res_kw1.json()
                    assert body_kw1["total"] == 45, f"Keyword Page 1 truncated total: {body_kw1['total']}"
                    assert len(body_kw1["results"]) == 20

                    # 3. Semantic Page 1 uses 100-candidate floor and reports >20 total matches
                    res_sem1 = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "Reciprocal Rank Fusion",
                        "search_type": "semantic",
                        "allowed_document_ids": doc_ids,
                        "top_k": 20,
                        "page": 1,
                        "limit": 20,
                    })
                    assert spy_vs.call_args.kwargs["top_k"] == 100
                    body_sem1 = res_sem1.json()
                    assert body_sem1["total"] > 20, f"Semantic Page 1 truncated total: {body_sem1['total']}"
                    assert len(body_sem1["results"]) == 20
        finally:
            if vs_module._qdrant_client is not None:
                vs_module._qdrant_client.close()
            vs_module._qdrant_client = orig_client
            search_router.bm25_service = orig_bm25


async def test_pagination_expands_beyond_100_candidate_floor():
    """Verify queries with >100 matches use the 100 floor on Page 1 and expand cleanly when page*limit > 100."""
    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        orig_bm25 = search_router.bm25_service
        try:
            vs_module._qdrant_client = QdrantClient(path=tmpdir)
            store = vs_module.VectorStore()
            bm25 = BM25Service()
            search_router.bm25_service = bm25
            embed = EmbeddingService()

            chunks = [
                {
                    "chunk_index": i,
                    "page_number": (i // 5) + 1,
                    "text": f"Reciprocal Rank Fusion benchmark chunk number {i} for large pagination.",
                }
                for i in range(115)
            ]
            _seed_corpus(store, bm25, embed, [("doc_bulk_115", "u1", chunks)])

            with (
                patch.object(bm25, "search", wraps=bm25.search) as spy_bm25,
                patch.object(vs_module.VectorStore, "search", wraps=store.search) as spy_vs,
            ):
                async with make_async_client() as client:
                    # Page 1 stays at floor=100
                    res_kw1 = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "Reciprocal Rank Fusion",
                        "search_type": "keyword",
                        "allowed_document_ids": ["doc_bulk_115"],
                        "top_k": 20,
                        "page": 1,
                        "limit": 20,
                    })
                    assert spy_bm25.call_args.kwargs["top_k"] == 100
                    body_kw1 = res_kw1.json()
                    assert body_kw1["total"] == 100, f"Expected keyword floor total=100, got {body_kw1['total']}"
                    assert len(body_kw1["results"]) == 20

                    res_p1 = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "Reciprocal Rank Fusion",
                        "search_type": "hybrid",
                        "allowed_document_ids": ["doc_bulk_115"],
                        "top_k": 20,
                        "page": 1,
                        "limit": 20,
                    })
                    assert spy_bm25.call_args.kwargs["top_k"] == 100
                    assert spy_vs.call_args.kwargs["top_k"] == 100
                    body_p1 = res_p1.json()
                    assert 100 <= body_p1["total"] <= 115, f"Unexpected hybrid Page 1 total: {body_p1['total']}"
                    assert len(body_p1["results"]) == 20

                    # Page 6 (page*limit = 120 > 100) expands candidate_top_k to 120
                    res_p6 = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "Reciprocal Rank Fusion",
                        "search_type": "hybrid",
                        "allowed_document_ids": ["doc_bulk_115"],
                        "top_k": 120,
                        "page": 6,
                        "limit": 20,
                    })
                    assert spy_bm25.call_args.kwargs["top_k"] == 120
                    assert spy_vs.call_args.kwargs["top_k"] == 120
                    body_p6 = res_p6.json()
                    assert body_p6["total"] == 115, f"Expected expanded total=115 on page 6, got {body_p6['total']}"
                    assert len(body_p6["results"]) == 15, f"Expected 15 items on page 6, got {len(body_p6['results'])}"
        finally:
            if vs_module._qdrant_client is not None:
                vs_module._qdrant_client.close()
            vs_module._qdrant_client = orig_client
            search_router.bm25_service = orig_bm25


async def test_spelling_tolerance_misspelled_names_and_safety():
    """Verify Nilam/Nilya->Nilay & Hindi निलम->निलय, unrelated/gibberish rejection, identifier protection, and user isolation."""
    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        orig_bm25 = search_router.bm25_service
        try:
            vs_module._qdrant_client = QdrantClient(path=tmpdir)
            store = vs_module.VectorStore()
            bm25 = BM25Service()
            search_router.bm25_service = bm25
            embed = EmbeddingService()

            _seed_corpus(store, bm25, embed, [
                ("doc_nilay_cert", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Certificate for Nilay Ranjan issued at KNIT Sultanpur."}]),
                ("doc_nilay_report", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Nilay Ranjan CSE Student DocuWise Technical Report."}]),
                ("doc_hindi_nilay", "u1", [{"chunk_index": 0, "page_number": 1, "text": "निवास प्रमाण पत्र निलय रंजन उत्तर प्रदेश"}]),
                ("doc_apollo", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Mission Apollo123 telemetry status nominal."}]),
                ("doc_codes", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Reference code TEST-9900-0001 and KNIT/CSE/2026/01 verified."}]),
                ("doc_user_b", "u2", [{"chunk_index": 0, "page_number": 1, "text": "Quarterly budget summary report for User B."}]),
            ])
            u1_ids = ["doc_nilay_cert", "doc_nilay_report", "doc_hindi_nilay", "doc_apollo", "doc_codes"]
            u1_eng_ids = ["doc_nilay_cert", "doc_nilay_report", "doc_apollo", "doc_codes"]

            # Direct resolver verification
            resolved_nilam, map_nilam = bm25.resolve_query_spelling("Nilam", u1_eng_ids)
            assert resolved_nilam == "Nilay" and map_nilam == {"nilam": "nilay"}, (resolved_nilam, map_nilam)
            resolved_nilya, _ = bm25.resolve_query_spelling("Nilya", u1_eng_ids)
            assert resolved_nilya == "Nilay", resolved_nilya
            resolved_hi, map_hi = bm25.resolve_query_spelling("निलम", ["doc_hindi_nilay"])
            assert resolved_hi == "निलय" and map_hi == {"निलम": "निलय"}, (resolved_hi, map_hi)

            async with make_async_client() as client:
                # 1. Misspelled Nilam & Nilya retrieve Nilay docs in ALL THREE modes (threshold remains 0.64)
                for q in ["Nilam", "Nilya"]:
                    for mode in ["keyword", "semantic", "hybrid"]:
                        res = await client.post("/search", headers=get_auth_headers(), json={
                            "query": q,
                            "search_type": mode,
                            "allowed_document_ids": u1_eng_ids,
                        })
                        body = res.json()
                        assert body["query"] == q
                        doc_hits = {r["document_id"] for r in body["results"]}
                        assert "doc_nilay_cert" in doc_hits or "doc_nilay_report" in doc_hits, (
                            f"{q!r} failed to match Nilay in {mode}: {body}"
                        )
                        assert doc_hits.issubset({"doc_nilay_cert", "doc_nilay_report"}), (
                            f"{q!r} leaked unrelated docs in {mode}: {doc_hits}"
                        )

                # 2. Hindi spelling resolution (निलम -> निलय) retrieves doc_hindi_nilay in Keyword & Hybrid
                for mode in ["keyword", "hybrid"]:
                    res_hi = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "निलम",
                        "search_type": mode,
                        "allowed_document_ids": u1_ids,
                    })
                    body_hi = res_hi.json()
                    assert [r["document_id"] for r in body_hi["results"]] == ["doc_hindi_nilay"], (
                        f"Hindi spelling resolution failed in {mode}: {body_hi}"
                    )

                # 3. Unrelated names, pure-alpha gibberish, and OOV codes/identifiers return 0 across all 3 modes
                for neg_q in ["Rohan", "Nikhil", "Nitin", "Amit", "qzxwvp", "xyzzy9999", "Apollo124"]:
                    assert bm25.resolve_query_spelling(neg_q, u1_ids)[0] == neg_q
                    for mode in ["keyword", "semantic", "hybrid"]:
                        res_neg = await client.post("/search", headers=get_auth_headers(), json={
                            "query": neg_q,
                            "search_type": mode,
                            "allowed_document_ids": u1_ids,
                        })
                        body_neg = res_neg.json()
                        assert body_neg["total"] == 0 and body_neg["results"] == [], (
                            f"False positive for {neg_q!r} in {mode}: {body_neg['results']}"
                        )

                # 4. Exact identifiers remain untouched and match accurately
                for code_q in ["TEST-9900-0001", "KNIT/CSE/2026/01"]:
                    assert bm25.resolve_query_spelling(code_q, u1_ids)[0] == code_q
                    for mode in ["keyword", "semantic", "hybrid"]:
                        res_code = await client.post("/search", headers=get_auth_headers(), json={
                            "query": code_q,
                            "search_type": mode,
                            "allowed_document_ids": u1_ids,
                        })
                        assert [r["document_id"] for r in res_code.json()["results"]] == ["doc_codes"]

                # 5. Cross-user isolation: User B cannot resolve Nilam -> Nilay using User A's documents
                assert bm25.resolve_query_spelling("Nilam", ["doc_user_b"]) == ("Nilam", {})
                for mode in ["keyword", "semantic", "hybrid"]:
                    res_iso = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "Nilam",
                        "search_type": mode,
                        "allowed_document_ids": ["doc_user_b"],
                    })
                    body_iso = res_iso.json()
                    assert body_iso["total"] == 0 and body_iso["results"] == [], (
                        f"Cross-user isolation breached in {mode}: {body_iso}"
                    )
        finally:
            if vs_module._qdrant_client is not None:
                vs_module._qdrant_client.close()
            vs_module._qdrant_client = orig_client
            search_router.bm25_service = orig_bm25


async def test_spelling_tolerance_exact_precedence_ambiguity_and_pagination():
    """Verify exact Nilam precedence, ambiguity refusal, and consistent multi-page results."""
    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        orig_bm25 = search_router.bm25_service
        try:
            vs_module._qdrant_client = QdrantClient(path=tmpdir)
            store = vs_module.VectorStore()
            bm25 = BM25Service()
            search_router.bm25_service = bm25
            embed = EmbeddingService()

            # Corpus A: Exact Nilam exists alongside Nilay
            _seed_corpus(store, bm25, embed, [
                ("doc_exact_nilam", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Transcript for Nilam Sharma at Lucknow University."}]),
                ("doc_other_nilay", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Certificate for Nilay Ranjan at KNIT Sultanpur."}]),
                # Corpus B: Ambiguous dist=1 candidates (Nilay and Nilan)
                ("doc_ambig_1", "u2", [{"chunk_index": 0, "page_number": 1, "text": "Report authored by Nilay in department archive."}]),
                ("doc_ambig_2", "u2", [{"chunk_index": 0, "page_number": 1, "text": "Report authored by Nilan in department archive."}]),
                # Corpus C: 25 Nilay docs for pagination verification under spelling resolution
                *[(f"doc_np_{i}", "u3", [{"chunk_index": 0, "page_number": 1, "text": f"Nilay Ranjan CSE Student DocuWise Record {i}."}]) for i in range(25)],
            ])

            async with make_async_client() as client:
                # 1. Exact Nilam match takes precedence when present (never rewritten to Nilay)
                exact_ids = ["doc_exact_nilam", "doc_other_nilay"]
                assert bm25.resolve_query_spelling("Nilam", exact_ids) == ("Nilam", {})
                for mode in ["keyword", "semantic", "hybrid"]:
                    res_ex = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "Nilam",
                        "search_type": mode,
                        "allowed_document_ids": exact_ids,
                    })
                    hits_ex = [r["document_id"] for r in res_ex.json()["results"]]
                    assert hits_ex and hits_ex[0] == "doc_exact_nilam", f"Exact precedence broken in {mode}: {hits_ex}"
                    if mode == "keyword":
                        assert hits_ex == ["doc_exact_nilam"]

                # 2. Ambiguous candidates (Nilay + Nilan both dist=1 from Nilam) must NOT rewrite
                ambig_ids = ["doc_ambig_1", "doc_ambig_2"]
                assert bm25.resolve_query_spelling("Nilam", ambig_ids) == ("Nilam", {})
                for mode in ["keyword", "semantic", "hybrid"]:
                    res_amb = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "Nilam",
                        "search_type": mode,
                        "allowed_document_ids": ambig_ids,
                    })
                    assert res_amb.json()["total"] == 0, f"Ambiguous query unexpectedly matched in {mode}"

                # 3. Pagination consistency across Page 1 & Page 2 when Nilam resolves -> Nilay (25 docs)
                np_ids = [f"doc_np_{i}" for i in range(25)]
                for mode in ["keyword", "hybrid"]:
                    p1 = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "Nilam",
                        "search_type": mode,
                        "allowed_document_ids": np_ids,
                        "top_k": 20,
                        "page": 1,
                        "limit": 20,
                    })
                    p2 = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "Nilam",
                        "search_type": mode,
                        "allowed_document_ids": np_ids,
                        "top_k": 40,
                        "page": 2,
                        "limit": 20,
                    })
                    b1, b2 = p1.json(), p2.json()
                    assert b1["total"] == b2["total"] == 25, f"{mode} total mismatch: {b1['total']} vs {b2['total']}"
                    assert len(b1["results"]) == 20 and len(b2["results"]) == 5
                    assert set(r["document_id"] for r in b1["results"]).isdisjoint(
                        r["document_id"] for r in b2["results"]
                    )
        finally:
            if vs_module._qdrant_client is not None:
                vs_module._qdrant_client.close()
            vs_module._qdrant_client = orig_client
            search_router.bm25_service = orig_bm25


async def test_unmatched_hyphen_code_no_subtoken_degradation():
    """Verify unmatched identifier queries like TEST-9900-0001 never degrade to ordinary sub-tokens like 'test'."""
    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        orig_bm25 = search_router.bm25_service
        try:
            vs_module._qdrant_client = QdrantClient(path=tmpdir)
            store = vs_module.VectorStore()
            bm25 = BM25Service()
            search_router.bm25_service = bm25
            embed = EmbeddingService()

            _seed_corpus(store, bm25, embed, [
                ("doc_test_prose", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Vendor test document with unit test suite and 9900 batch 0001 summary."}]),
                ("doc_test_extra", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Nilay Ranjan verification test run report."}]),
            ])
            u1_ids = ["doc_test_prose", "doc_test_extra"]

            async with make_async_client() as client:
                # 1. Missing TEST-9900-0001 must return 0 in ALL THREE modes (never fall back to 'test', '9900', '0001')
                for q in ["TEST-9900-0001", "Directive TEST-9900-0001", "KNIT/CSE/2099/99"]:
                    for mode in ["keyword", "semantic", "hybrid"]:
                        res = await client.post("/search", headers=get_auth_headers(), json={
                            "query": q,
                            "search_type": mode,
                            "allowed_document_ids": u1_ids,
                        })
                        body = res.json()
                        assert body["total"] == 0 and body["results"] == [], (
                            f"Unmatched identifier {q!r} degraded in {mode}: {body['results']}"
                        )

                # 2. Spelling tolerance for alphabetic name Nilam -> Nilay still works across all 3 modes
                for mode in ["keyword", "semantic", "hybrid"]:
                    res_nilam = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "Nilam",
                        "search_type": mode,
                        "allowed_document_ids": u1_ids,
                    })
                    assert [r["document_id"] for r in res_nilam.json()["results"]] == ["doc_test_extra"]

                # 3. Adding a document with exact TEST-9900-0001 returns ONLY that document
                _seed_corpus(store, bm25, embed, [
                    ("doc_exact_code", "u1", [{"chunk_index": 0, "page_number": 1, "text": "Official Directive TEST-9900-0001 approved."}]),
                ])
                all_ids = u1_ids + ["doc_exact_code"]
                for mode in ["keyword", "semantic", "hybrid"]:
                    res_hit = await client.post("/search", headers=get_auth_headers(), json={
                        "query": "TEST-9900-0001",
                        "search_type": mode,
                        "allowed_document_ids": all_ids,
                    })
                    assert [r["document_id"] for r in res_hit.json()["results"]] == ["doc_exact_code"], (
                        f"Expected only doc_exact_code in {mode}: {res_hit.json()['results']}"
                    )
        finally:
            if vs_module._qdrant_client is not None:
                vs_module._qdrant_client.close()
            vs_module._qdrant_client = orig_client
            search_router.bm25_service = orig_bm25


async def main():
    tests = [
        ("BM25 Small Corpus & >=50% DF", test_bm25_small_corpus_and_half_df),
        ("Exact Document Codes & Hindi Tokenization", test_document_codes_and_hindi_tokenization),
        ("Semantic Threshold, Conceptual & Gibberish", test_semantic_threshold_conceptual_and_gibberish),
        ("Reranker Gating & Pagination Past 20", test_reranker_gating_and_pagination_past_20),
        ("RRF Duplicate Dedup & Unmatched Code Hybrid Guard", test_rrf_duplicate_chunk_dedup_and_unmatched_identifier_hybrid),
        ("Semantic Pure Identifier Lexical Confirmation", test_semantic_pure_identifier_lexical_confirmation),
        ("Hybrid Pagination Pool Consistency & Page 1 Counts", test_hybrid_pagination_pool_consistency_and_page1_counts),
        ("Pagination Expansion Beyond 100-Candidate Floor", test_pagination_expands_beyond_100_candidate_floor),
        ("Spelling Tolerance Misspelled Names & Safety", test_spelling_tolerance_misspelled_names_and_safety),
        ("Spelling Tolerance Exact Precedence Ambiguity & Pagination", test_spelling_tolerance_exact_precedence_ambiguity_and_pagination),
        ("Unmatched Hyphen Code No Subtoken Degradation", test_unmatched_hyphen_code_no_subtoken_degradation),
    ]
    print("=" * 70)
    print("RUNNING DOCUWISE SEARCH FIXES REGRESSION SUITE (AI-SERVICE)")
    print("=" * 70)
    passed = 0
    failed = 0
    for name, fn in tests:
        print(f"  Running: {name}...")
        try:
            await fn()
            print(f"  PASSED: {name}")
            passed += 1
        except Exception as e:
            print(f"  FAILED: {name} -> {e}")
            import traceback
            traceback.print_exc()
            failed += 1
    print("=" * 70)
    print(f"TOTAL: {len(tests)} | PASSED: {passed} | FAILED: {failed}")
    print("=" * 70)
    if failed > 0:
        sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
