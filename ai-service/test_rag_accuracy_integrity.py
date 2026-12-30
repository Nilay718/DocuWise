"""
Deterministic automated regression tests for RAG accuracy, entity attribution,
chunk boundary integrity, hybrid retrieval, and citation grounding (Tests 1-10).
Runs strictly isolated with PyMuPDF synthetic PDFs, local Qdrant, BM25, and FastEmbed.
"""

import asyncio
import os
import re
import sys
import tempfile
from unittest.mock import MagicMock, patch

import pymupdf as fitz

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("AI_SERVICE_API_KEY", "synthetic-rag-accuracy-test-key")

from qdrant_client import QdrantClient

import services.vector_store as vs_module
from services.bm25_service import BM25Service
from services.chunking_service import ChunkingService
from services.embedding_service import EmbeddingService
from services.rag_service import RAGService
from services.text_extractor import TextExtractor
from utils.text_cleaner import clean_text


def _build_barc_like_pdf(path: str):
    """Create a 3-page PDF reproducing the exact Page 1 candidate -> Page 2 UTTAR PRADESH + 7.3 % layout."""
    doc = fitz.open()
    p1 = doc.new_page()
    p1.insert_text(
        (50, 60),
        "\n".join([
            "Page 1 of 3",
            "Registration No. 27CS129343 | Application No. OC27CS129343",
            "Name",
            "Mr. Nilay Ranjan",
            "Date of Birth",
            "14/10/2003",
            "Mother's Name",
            "Vinita Devi",
            "Father's Name",
            "Anil Kumar",
            "PRELIMINARY REGISTRATION",
            "Stream: Engineering",
            "Applied Screening Discipline: Computer Science",
        ]),
    )
    p2 = doc.new_page()
    p2.insert_text(
        (50, 60),
        "\n".join([
            "Page 2 of 3",
            "Registration No. 27CS129343 | Application No. OC27CS129343",
            "COMMUNICATION DETAILS",
            "Permanent Address: Vill- Barwadih, Sonbhadra, State UTTAR PRADESH, Pin 231226",
            "Address for Correspondence: Type-IV-390, Anpara, Sonbhadra, State UTTAR PRADESH, Pin 231225",
            "ACADEMIC INFORMATION - OCES/DGFS-2027",
            "PRE-QUALIFYING EDUCATION - SSC (10TH)",
            "State of the Board / University: UTTAR PRADESH",
            "Name of the Board / University or Institute: CBSE",
            "Month & Year of Passing: 05/2019",
            "Marks in % / CGPA",
            "Aggregate Marks in %",
            "% of Marks / CGPA",
            "83.2 %",
            "PRE-QUALIFYING EDUCATION - HSC (12TH) / DIPLOMA",
            "State of the Board / University: UTTAR PRADESH",
            "Name of the Board / University or Institute: CBSE",
            "Month & Year of Passing: 07/2021",
            "Marks in % / CGPA",
            "Aggregate Marks in %",
            "% of Marks / CGPA",
            "83.6 %",
            "QUALIFYING EDUCATION - OCES/DGFS-2027",
            "OCES/DGFS Qualifying Degree: B.E. / B.Tech. / B.Sc. (Engg.)",
            "Name of the Qualifying Degree: Computer Science & Engineering",
            "State of the University: UTTAR PRADESH",
            "Name of the University / Institute: Dr. A.P.J. Abdul Kalam Technical University",
            "Aggregate Marks in % (upto the latest semester for which results is available)",
            "7.3 %",
        ]),
    )
    p3 = doc.new_page()
    p3.insert_text(
        (50, 60),
        "\n".join([
            "Page 3 of 3",
            "Registration No. 27CS129343 | Application No. OC27CS129343",
            "GATE DETAILS - GATE-2027",
            "Discipline: CS - Computer Science and Information Technology",
            "DECLARATION - OCES/DGFS-2027",
            "Application No. OC27CS129343 submitted on 27/12/2026",
        ]),
    )
    doc.save(path)
    doc.close()


def _build_resume_pdf(path: str):
    """Create a 1-page resume with candidate header at top and B.Tech CGPA: 7.31/10 at bottom."""
    doc = fitz.open()
    p1 = doc.new_page()
    p1.insert_text(
        (50, 50),
        "\n".join([
            "Nilay Ranjan",
            "Full-Stack Developer | B.Tech CSE | nilayranjan@example.com",
            "SUMMARY",
            "Computer Science undergraduate at Kamla Nehru Institute of Technology (KNIT), Sultanpur.",
            "PROJECTS",
            "ChatterBox | Real-Time Chat Application | React, Tailwind CSS, Node.js, Express, MongoDB, Socket.io",
            "Built real-time messaging, JWT auth, Cloudinary file sharing, and presence tracking.",
            "DocuWise | AI-Powered Document Management System | React, Express, MongoDB, FastAPI, Qdrant",
            "Designed hybrid search, bilingual English/Hindi OCR, and RAG citation architecture.",
            "UPI Scam Shield | Rule-Based UPI Scam Detection | Python, FastAPI, Tesseract OCR, SQLite, Docker",
            "Implemented phishing link, OTP fraud, and remote-access scam detection with REST endpoints.",
            "PhaseBound | 2D Cyberpunk Gravity Runner | Godot Engine, GDScript",
            "Created 30 levels across five worlds with automated gameplay regression checks.",
            "TECHNICAL SKILLS",
            "Languages: C++, JavaScript, Python, SQL | Backend: Node.js, Express, FastAPI, MongoDB, Qdrant",
            "Core CS: OOP, DBMS, Operating Systems, Data Structures and Algorithms",
            "ACHIEVEMENTS",
            "Semi-Finalist, ET Gen AI Hackathon 2026",
            "EDUCATION",
            "Kamla Nehru Institute of Technology (KNIT), Sultanpur (2022 - Present)",
            "B.Tech. in Computer Science and Engineering",
            "CGPA: 7.31/10",
            "Kendriya Vidyalaya (2020 - 2021) Class XII: 83.6%",
        ]),
    )
    doc.save(path)
    doc.close()


def _index_pdf(
    pdf_path: str,
    doc_id: str,
    owner_id: str,
    store: vs_module.VectorStore,
    bm25: BM25Service,
    embed: EmbeddingService,
    extractor: TextExtractor,
    chunker: ChunkingService,
) -> list[dict]:
    ext = extractor.extract(pdf_path, "pdf")
    cleaned = clean_text(ext["text"])
    chunks = chunker.chunk_document(cleaned, ext["pages"])
    embs = embed.generate_batch([c["text"] for c in chunks])
    store.add_chunks(doc_id, owner_id, chunks, embs)
    bm25.index_document(doc_id, chunks, owner_id=owner_id)
    return chunks


async def run_all_tests():
    with tempfile.TemporaryDirectory() as tmpdir:
        orig_client = vs_module._qdrant_client
        orig_shared = vs_module.BM25Service if hasattr(vs_module, "BM25Service") else None
        _ = orig_shared
        try:
            vs_module._qdrant_client = QdrantClient(path=os.path.join(tmpdir, "qdrant"))
            store = vs_module.VectorStore()
            store.ensure_collection()
            bm25 = BM25Service()
            embed = EmbeddingService()
            extractor = TextExtractor()
            chunker = ChunkingService()

            rag = RAGService()
            rag.vector_store = store
            rag.bm25_service = bm25
            rag.embedding_service = embed

            barc_pdf = os.path.join(tmpdir, "Application_OC27CS129343_BARC.pdf")
            resume_pdf = os.path.join(tmpdir, "Nilay_Ranjan_Res.pdf")
            _build_barc_like_pdf(barc_pdf)
            _build_resume_pdf(resume_pdf)

            owner_u1 = "owner_user_1"
            barc_id = "doc_barc_1"
            resume_id = "doc_resume_1"
            distractor_id = "doc_notes_1"

            # Include long repetitive address text inside a separate multi-chunk test to verify overlap boundaries
            barc_chunks = _index_pdf(barc_pdf, barc_id, owner_u1, store, bm25, embed, extractor, chunker)
            resume_chunks = _index_pdf(resume_pdf, resume_id, owner_u1, store, bm25, embed, extractor, chunker)

            distractor_chunks = [
                {
                    "chunk_index": 0,
                    "page_number": 1,
                    "text": "PS C:\\Users\\nilay\\OneDrive\\Desktop\\docuwise> docker ps -a\nInform logs about container health.",
                    "metadata": {},
                }
            ]
            d_emb = embed.generate_batch([c["text"] for c in distractor_chunks])
            store.add_chunks(distractor_id, owner_u1, distractor_chunks, d_emb)
            bm25.index_document(distractor_id, distractor_chunks, owner_id=owner_u1)

            # Force a mid-word overlap edge test on ChunkingService directly ("UTTAR PRADESH")
            tight_chunker = ChunkingService(max_chunk_size=120, chunk_overlap=40)
            p1_text = "Permanent Address State UTTAR PRADESH\nSecond paragraph starts right after header details."
            overlap_chunks = tight_chunker.chunk_document(p1_text, [{"page_number": 2, "text": p1_text}])
            for oc in overlap_chunks:
                assert not re.match(r"^ADESH\b", oc["text"].strip()), f"Overlap sliced UTTAR PRADESH mid-word: {oc}"

            # ------------------------------------------------------------------
            # Test 1: Candidate identity on BARC PDF chunks + zero 'Adesh' leakage
            # ------------------------------------------------------------------
            barc_indexed_chunks = store.get_document_chunks(barc_id, limit=20)
            assert any("Nilay Ranjan" in c["text"] for c in barc_indexed_chunks if c.get("page_number") == 1)
            for c in barc_indexed_chunks:
                assert not re.search(r"\bAdesh\b", c["text"], flags=re.IGNORECASE), (
                    f"BARC chunk must never contain truncated 'Adesh': {c['text']}"
                )
            anchors = rag._collect_doc_anchors(
                [c for c in barc_indexed_chunks if c.get("page_number") == 2],
                owner_id=owner_u1,
                allowed_set={barc_id},
            )
            assert barc_id in anchors and "Nilay Ranjan" in anchors[barc_id], (
                f"Page 2 chunk must receive Page 1 Nilay Ranjan document anchor: {anchors}"
            )
            print("  PASSED: Test 1 - Candidate identity & word-safe overlap")

            catalog_u1 = [
                {
                    "document_id": barc_id,
                    "title": "Application OC27CS129343 - BARC",
                    "filename": "Application OC27CS129343 - BARC.pdf",
                    "category": "Education",
                },
                {
                    "document_id": resume_id,
                    "title": "Nilay_Ranjan_Res",
                    "filename": "Nilay_Ranjan_Res.pdf",
                    "category": "Resume",
                },
                {
                    "document_id": distractor_id,
                    "title": "PS terminal notes",
                    "filename": "notes.txt",
                    "category": "Other",
                },
            ]
            u1_allowed = [barc_id, resume_id, distractor_id]

            # ------------------------------------------------------------------
            # Test 2: Exact CGPA retrieval (7.31/10 from Resume, NOT 7.3% from BARC)
            # ------------------------------------------------------------------
            captured_prompts = []

            def smart_provider(prompt: str, max_tokens: int = 1000, temp: float = 0.1):
                captured_prompts.append(prompt)
                if "Document Context:" not in prompt:
                    return "MATCHING_DOCS: NONE"
                q_line = prompt.split("User Question:")[-1].strip().lower()
                ctx_section = prompt.split("Document Context:")[1].split("User Question:")[0]
                blocks = [b.strip() for b in ctx_section.split("\n---\n") if b.strip()]
                if "cgpa" in q_line:
                    for blk in blocks:
                        m = re.match(r"\[Source (\d+)\b", blk)
                        if m and "7.31/10" in blk:
                            src_idx = m.group(1)
                            return f"Nilay Ranjan's B.Tech CGPA is 7.31/10 [Source {src_idx}].\n[CITED_SOURCES: {src_idx}]"
                if "aggregate" in q_line:
                    for blk in blocks:
                        m = re.match(r"\[Source (\d+)\b", blk)
                        if m and "Aggregate Marks in %" in blk and "7.3 %" in blk:
                            src_idx = m.group(1)
                            return (
                                f"For Nilay Ranjan's qualifying B.E./B.Tech. degree in the BARC application, "
                                f"the Aggregate Marks in % is 7.3 % [Source {src_idx}].\n[CITED_SOURCES: {src_idx}]"
                            )
                return "The uploaded documents do not contain enough information to answer this question.\n[NO_CITATIONS]"

            mock_prov = MagicMock()
            mock_prov.generate.side_effect = smart_provider

            with patch.object(rag, "_get_provider", return_value=mock_prov):
                for q_cgpa in (
                    "What is Nilay Ranjan's CGPA?",
                    "can you tell me any inform regarding college cgpa!?",
                    "dont you have any inform about Nilay cgpa!?",
                ):
                    res_cgpa = await rag.answer(
                        question=q_cgpa,
                        allowed_document_ids=u1_allowed,
                        owner_id=owner_u1,
                        document_catalog=catalog_u1,
                    )
                    assert res_cgpa["has_sufficient_context"] is True, f"Query {q_cgpa!r} failed: {res_cgpa}"
                    assert "7.31/10" in res_cgpa["answer"], f"Expected 7.31/10 for {q_cgpa!r}, got: {res_cgpa['answer']}"
                    assert "7.3%" not in res_cgpa["answer"] and "7.3 %" not in res_cgpa["answer"], (
                        f"BARC 7.3% leaked into CGPA answer: {res_cgpa}"
                    )
                    assert len(res_cgpa["sources"]) == 1, f"Expected single resume source: {res_cgpa['sources']}"
                    assert res_cgpa["sources"][0]["document_id"] == resume_id
                    assert res_cgpa["sources"][0]["document_title"] == "Nilay_Ranjan_Res"
            print("  PASSED: Test 2 - Exact CGPA retrieval (7.31/10 from Resume across all query variants)")

            # ------------------------------------------------------------------
            # Test 3: Aggregate marks distinction (7.3 % from BARC page 2)
            # ------------------------------------------------------------------
            with patch.object(rag, "_get_provider", return_value=mock_prov):
                res_agg = await rag.answer(
                    question="What is the aggregate marks percentage in the BARC application?",
                    allowed_document_ids=u1_allowed,
                    owner_id=owner_u1,
                    document_catalog=catalog_u1,
                )
                assert res_agg["has_sufficient_context"] is True, res_agg
                assert "7.3 %" in res_agg["answer"] and "Aggregate Marks" in res_agg["answer"], res_agg
                assert res_agg["sources"][0]["document_id"] == barc_id
                assert res_agg["sources"][0]["page_number"] == 2
            print("  PASSED: Test 3 - Aggregate marks distinction (7.3 % from BARC page 2)")

            # ------------------------------------------------------------------
            # Test 4: Missing evidence abstention (no fabricated academic metrics)
            # ------------------------------------------------------------------
            with patch.object(rag, "_get_provider", return_value=mock_prov):
                res_missing = await rag.answer(
                    question="What is Nilay Ranjan's CAT percentile score and GRE verbal score?",
                    allowed_document_ids=u1_allowed,
                    owner_id=owner_u1,
                    document_catalog=catalog_u1,
                )
                assert res_missing["has_sufficient_context"] is False
                assert res_missing["sources"] == []
                assert not re.search(r"\b\d+(?:\.\d+)?\b", res_missing["answer"]), (
                    f"Abstention must not fabricate numbers: {res_missing['answer']}"
                )
            print("  PASSED: Test 4 - Missing academic value triggers abstention")

            # ------------------------------------------------------------------
            # Test 5: Citation integrity (reject fabricated/mismatched numbers against cited chunk)
            # ------------------------------------------------------------------
            bad_numeric_provider = MagicMock()
            bad_numeric_provider.generate.return_value = (
                "Nilay Ranjan's CGPA is 9.45/10 [Source 1].\n[CITED_SOURCES: 1]"
            )
            with patch.object(rag, "_get_provider", return_value=bad_numeric_provider):
                res_bad_num = await rag.answer(
                    question="What is Nilay Ranjan's CGPA?",
                    allowed_document_ids=[resume_id],
                    owner_id=owner_u1,
                    document_catalog=[catalog_u1[1]],
                )
                assert res_bad_num["has_sufficient_context"] is False, (
                    f"Hallucinated 9.45/10 absent from cited resume chunk must be rejected: {res_bad_num}"
                )
                assert res_bad_num["sources"] == [] and "9.45" not in res_bad_num["answer"]
            print("  PASSED: Test 5 - Citation integrity rejects unsupported numbers")

            # ------------------------------------------------------------------
            # Test 6: Duplicate evidence handling (same-page dedup & independent multi-page)
            # ------------------------------------------------------------------
            mock_chunks_same_doc = [
                {"document_id": barc_id, "document_title": "BARC Application", "chunk_index": 0, "page_number": 1, "text": "Candidate Name: Mr. Nilay Ranjan. Reg No: 27CS129343.", "owner_id": owner_u1, "score": 0.9, "metadata": {}},
                {"document_id": barc_id, "document_title": "BARC Application", "chunk_index": 1, "page_number": 1, "text": "Fee exemption SC certificate 704224003694.", "owner_id": owner_u1, "score": 0.85, "metadata": {}},
                {"document_id": barc_id, "document_title": "BARC Application", "chunk_index": 4, "page_number": 2, "text": "Qualifying Degree Aggregate Marks in %: 7.3 %.", "owner_id": owner_u1, "score": 0.88, "metadata": {}},
            ]
            # 6a. Same page (p.1 chunks 1 & 2) + non-supporting page padding for single metric -> collapsed cleanly
            p_dup_provider = MagicMock()
            p_dup_provider.generate.return_value = (
                "Aggregate Marks in % for Nilay Ranjan is 7.3 % [Sources 1, 2, 3].\n[CITED_SOURCES: 1, 2, 3]"
            )
            with patch.object(rag.vector_store, "search", return_value=mock_chunks_same_doc), \
                 patch.object(rag.bm25_service, "search", return_value=[]), \
                 patch.object(rag.reranker, "rerank", return_value=mock_chunks_same_doc), \
                 patch.object(rag, "_get_provider", return_value=p_dup_provider):
                res_dup = await rag.answer(
                    question="What is the aggregate marks?",
                    allowed_document_ids=[barc_id],
                    owner_id=owner_u1,
                )
                assert res_dup["has_sufficient_context"] is True
                assert len(res_dup["sources"]) == 1, f"Expected single supporting p.2 card, got: {res_dup['sources']}"
                assert res_dup["sources"][0]["page_number"] == 2
                assert "[Source 1]" in res_dup["answer"] and "[Sources" not in res_dup["answer"]

            # 6b. Two distinct pages EACH independently supporting separate facts -> preserve BOTH page citations
            p_indep_provider = MagicMock()
            p_indep_provider.generate.return_value = (
                "Candidate registration number is 27CS129343 [Source 1]. "
                "Aggregate Marks in % is 7.3 % [Source 3].\n[CITED_SOURCES: 1, 3]"
            )
            with patch.object(rag.vector_store, "search", return_value=mock_chunks_same_doc), \
                 patch.object(rag.bm25_service, "search", return_value=[]), \
                 patch.object(rag.reranker, "rerank", return_value=mock_chunks_same_doc), \
                 patch.object(rag, "_get_provider", return_value=p_indep_provider):
                res_indep = await rag.answer(
                    question="State registration number and aggregate marks.",
                    allowed_document_ids=[barc_id],
                    owner_id=owner_u1,
                )
                assert res_indep["has_sufficient_context"] is True
                assert [(s["document_id"], s["page_number"]) for s in res_indep["sources"]] == [
                    (barc_id, 1),
                    (barc_id, 2),
                ]

            # 6c. Two chunks on the SAME page where chunk 2 holds an extra metric -> merged into 1 source AND verified
            same_page_chunks = [
                {"document_id": barc_id, "document_title": "BARC Application", "chunk_index": 5, "page_number": 2, "text": "B.Tech Aggregate Marks in %: 7.3 %.", "owner_id": owner_u1, "score": 0.9, "metadata": {}},
                {"document_id": barc_id, "document_title": "BARC Application", "chunk_index": 4, "page_number": 2, "text": "SSC Aggregate Marks in %: 83.2 %. HSC Aggregate Marks in %: 28.6 %.", "owner_id": owner_u1, "score": 0.88, "metadata": {}},
            ]
            p_same_page_provider = MagicMock()
            p_same_page_provider.generate.return_value = (
                "Qualifying degree marks: 7.3 % [Source 1]. HSC marks: 28.6 % [Source 2].\n[CITED_SOURCES: 1, 2]"
            )
            with patch.object(rag.vector_store, "search", return_value=same_page_chunks), \
                 patch.object(rag.bm25_service, "search", return_value=[]), \
                 patch.object(rag.reranker, "rerank", return_value=same_page_chunks), \
                 patch.object(rag, "_get_provider", return_value=p_same_page_provider):
                res_same_p = await rag.answer(
                    question="What are the aggregate marks on page 2?",
                    allowed_document_ids=[barc_id],
                    owner_id=owner_u1,
                )
                assert res_same_p["has_sufficient_context"] is True, res_same_p
                assert len(res_same_p["sources"]) == 1 and res_same_p["sources"][0]["page_number"] == 2
                assert "[Source 1]" in res_same_p["answer"] and "[Source 2]" not in res_same_p["answer"]
            print("  PASSED: Test 6 - Duplicate same-page dedup & independent multi-page preservation")

            # ------------------------------------------------------------------
            # Test 7: Cross-document identity (no contamination between different people)
            # ------------------------------------------------------------------
            other_person_id = "doc_priya_1"
            priya_chunks = [{
                "chunk_index": 0,
                "page_number": 1,
                "text": "Candidate Name: Priya Verma\nUniversity: IIT Kanpur\nB.Tech CSE\nCGPA: 9.12/10",
                "metadata": {},
            }]
            p_emb = embed.generate_batch([c["text"] for c in priya_chunks])
            store.add_chunks(other_person_id, owner_u1, priya_chunks, p_emb)
            bm25.index_document(other_person_id, priya_chunks, owner_id=owner_u1)
            catalog_cross = catalog_u1 + [{
                "document_id": other_person_id,
                "title": "Priya_Verma_CV",
                "filename": "Priya_Verma_CV.pdf",
                "category": "Resume",
            }]

            def cross_provider(prompt: str, max_tokens: int = 1000, temp: float = 0.1):
                q_line = prompt.split("User Question:")[-1].strip().lower()
                ctx_section = prompt.split("Document Context:")[1].split("User Question:")[0]
                blocks = [b.strip() for b in ctx_section.split("\n---\n") if b.strip()]
                if "priya" in q_line:
                    for blk in blocks:
                        m = re.match(r"\[Source (\d+)\b", blk)
                        if m and "Priya Verma" in blk and "9.12/10" in blk:
                            src_idx = m.group(1)
                            return f"Priya Verma's CGPA is 9.12/10 [Source {src_idx}].\n[CITED_SOURCES: {src_idx}]"
                return smart_provider(prompt, max_tokens, temp)

            mock_cross = MagicMock()
            mock_cross.generate.side_effect = cross_provider
            with patch.object(rag, "_get_provider", return_value=mock_cross):
                res_priya = await rag.answer(
                    question="What is Priya Verma's CGPA?",
                    allowed_document_ids=u1_allowed + [other_person_id],
                    owner_id=owner_u1,
                    document_catalog=catalog_cross,
                )
                assert res_priya["has_sufficient_context"] is True
                assert "9.12/10" in res_priya["answer"] and "7.31" not in res_priya["answer"]
                assert res_priya["sources"][0]["document_id"] == other_person_id

                res_nilay = await rag.answer(
                    question="What is Nilay Ranjan's CGPA?",
                    allowed_document_ids=u1_allowed + [other_person_id],
                    owner_id=owner_u1,
                    document_catalog=catalog_cross,
                )
                assert res_nilay["has_sufficient_context"] is True
                assert "7.31/10" in res_nilay["answer"] and "9.12" not in res_nilay["answer"]
                assert res_nilay["sources"][0]["document_id"] == resume_id
            print("  PASSED: Test 7 - Cross-document identity isolation between Nilay & Priya")

            # ------------------------------------------------------------------
            # Test 8: Multi-user isolation (User 2 cannot read User 1's documents/chunks)
            # ------------------------------------------------------------------
            owner_u2 = "owner_user_2"
            u2_doc = "doc_u2_only"
            u2_chunks = [{
                "chunk_index": 0,
                "page_number": 1,
                "text": "User 2 Handbook: Workspace orientation guide.",
                "metadata": {},
            }]
            u2_emb = embed.generate_batch([c["text"] for c in u2_chunks])
            store.add_chunks(u2_doc, owner_u2, u2_chunks, u2_emb)
            bm25.index_document(u2_doc, u2_chunks, owner_id=owner_u2)

            with patch.object(rag, "_get_provider", return_value=mock_prov):
                res_u2 = await rag.answer(
                    question="What is Nilay Ranjan's CGPA?",
                    allowed_document_ids=[u2_doc],
                    owner_id=owner_u2,
                    document_catalog=[{"document_id": u2_doc, "title": "Handbook", "filename": "handbook.txt"}],
                )
                assert res_u2["has_sufficient_context"] is False
                assert res_u2["sources"] == []
                assert "7.31" not in res_u2["answer"]

                # Even without explicit allowed_document_ids, owner_id isolation must exclude owner_u1 chunks
                res_u2_owner_only = await rag.answer(
                    question="What is Nilay Ranjan's CGPA?",
                    allowed_document_ids=None,
                    owner_id=owner_u2,
                )
                assert res_u2_owner_only["has_sufficient_context"] is False
                assert res_u2_owner_only["sources"] == []
            print("  PASSED: Test 8 - Multi-user isolation blocks cross-tenant retrieval & citations")

            # ------------------------------------------------------------------
            # Test 9: Citation preview snippet centers around supporting evidence (not byte 0)
            # ------------------------------------------------------------------
            long_resume_tail_chunk = {
                "document_id": resume_id,
                "document_title": "Nilay_Ranjan_Res",
                "chunk_index": 3,
                "page_number": 1,
                "owner_id": owner_u1,
                "score": 0.95,
                "metadata": {},
                "text": (
                    "\nTECHNICAL SKILLS\nLanguages: C++, JavaScript, Python, SQL\n"
                    "Frontend: HTML, CSS, Tailwind CSS, React.js\n"
                    "Backend: Node.js, Express.js, FastAPI, REST APIs "
                    "Databases: MongoDB, SQLite, Qdrant\n"
                    "AI/ML Concepts: RAG, Embeddings, Vector Search, LLM Integration\n"
                    "Tools: Git, GitHub, Docker, Render, Linux, Gemini API\n"
                    "Core CS: OOP, DBMS, Operating Systems, Data Structures and Algorithms\n"
                    "Testing: Manual End-to-End Testing, API Testing\n"
                    "ACHIEVEMENTS\nSemi-Finalist, ET Gen AI Hackathon 2026\n"
                    "CERTIFICATIONS\nDevSecOps Basic Course (120 Hours)\n"
                    "EDUCATION\nKamla Nehru Institute of Technology (KNIT), Sultanpur\n"
                    "2022 – Present\nB.Tech. in Computer Science and Engineering\n"
                    "CGPA: 7.31/10\nKendriya Vidyalaya\n2020 – 2021\nClass XII (PCM)\n83.6%"
                ),
            }
            long_barc_tail_chunk = {
                "document_id": barc_id,
                "document_title": "Application OC27CS129343 - BARC",
                "chunk_index": 4,
                "page_number": 2,
                "owner_id": owner_u1,
                "score": 0.91,
                "metadata": {},
                "text": (
                    "Name of the Board / University or Institute CBSE\n"
                    "Month & Year of Passing 05/2019 Marks in % / CGPA Aggregate Marks in % 83.2 %\n"
                    "PRE-QUALIFYING EDUCATION - HSC (12TH) / DIPLOMA CBSE 07/2021 28.6 %\n"
                    "QUALIFYING EDUCATION - OCES/DGFS-2027 Applied OCES/DGFS Screening Discipline Computer Science\n"
                    "Name of the Qualifying Degree Computer Science & Engineering\n"
                    "Status Appearing Expected Date of Passing 31/05/2027\n"
                    "Name of the University / Institute Dr. A.P.J. Abdul Kalam Technical University\n"
                    "Aggregate Marks in % (upto the latest semester for which results is available)\n7.3 %"
                ),
            }
            sources_built = rag.build_sources(
                [long_resume_tail_chunk, long_barc_tail_chunk],
                query="can you tell me any inform regarding college cgpa!?",
                answer_text=(
                    "Nilay Ranjan's B.Tech CGPA is 7.31/10 [Source 1]. "
                    "The BARC qualifying degree aggregate marks in % is 7.3 % [Source 2]."
                ),
            )
            assert "7.31/10" in sources_built[0]["chunk_text"], (
                f"Resume preview missed CGPA: {sources_built[0]['chunk_text']}"
            )
            assert sources_built[0]["chunk_text"].find("7.31/10") < 120, (
                f"CGPA should appear early in snippet: {sources_built[0]['chunk_text']}"
            )
            assert not sources_built[0]["chunk_text"].lstrip(".").startswith("TECHNICAL SKILLS"), (
                f"Resume preview should not start from unrelated header: {sources_built[0]['chunk_text']}"
            )
            assert "7.3 %" in sources_built[1]["chunk_text"], (
                f"BARC preview missed 7.3 %: {sources_built[1]['chunk_text']}"
            )
            assert sources_built[1]["chunk_text"].find("7.3 %") < 120, (
                f"7.3 % should appear early in snippet: {sources_built[1]['chunk_text']}"
            )
            assert "83.2 %" not in sources_built[1]["chunk_text"], (
                f"BARC preview should center on 7.3 % rather than 83.2 %: {sources_built[1]['chunk_text']}"
            )
            # Also verify multi-metric BARC answer prioritizes primary metric (7.3 %) mentioned first
            sources_multi_barc = rag.build_sources(
                [long_barc_tail_chunk],
                query="What is the aggregate marks in BARC application?",
                answer_text=(
                    "The qualifying degree aggregate marks in % in the BARC application is 7.3 % [Source 1]. "
                    "SSC marks is 83.2 % and HSC is 28.6 % [Source 1]."
                ),
            )
            assert "7.3 %" in sources_multi_barc[0]["chunk_text"], (
                f"Multi-metric BARC preview should center on primary 7.3 %: {sources_multi_barc[0]['chunk_text']}"
            )
            print("  PASSED: Test 9 - Citation preview snippets center on supporting evidence")

            # ------------------------------------------------------------------
            # Test 10: Reprocessing safely replaces old/stale chunks without duplicates
            # ------------------------------------------------------------------
            reproc_doc_id = "6b351378685bb7269fc29999"
            stale_chunks = [
                {"chunk_index": 0, "page_number": 1, "text": "Page 1 Applicant: Mr. Nilay Ranjan.", "metadata": {}},
                {"chunk_index": 1, "page_number": 2, "text": "ADESH Name of the Board CBSE 83.2 %", "metadata": {}},
                {"chunk_index": 2, "page_number": 2, "text": "Aggregate Marks in % 7.3 %", "metadata": {}},
                {"chunk_index": 3, "page_number": 3, "text": "Extra stale trailing chunk to be pruned.", "metadata": {}},
            ]
            stale_emb = embed.generate_batch([c["text"] for c in stale_chunks])
            store.add_chunks(reproc_doc_id, owner_u1, stale_chunks, stale_emb, replace_existing=True)
            bm25.index_document(reproc_doc_id, stale_chunks, owner_id=owner_u1)

            fresh_text = (
                "Page 1 Applicant: Mr. Nilay Ranjan.\n\n"
                "Page 2 State: UTTAR PRADESH\nName of the Board CBSE\n"
                "Dr. A.P.J. Abdul Kalam Technical University Aggregate Marks in % 7.3 %"
            )
            fresh_pages = [
                {"page_number": 1, "text": "Page 1 Applicant: Mr. Nilay Ranjan."},
                {"page_number": 2, "text": "State: UTTAR PRADESH\nName of the Board CBSE\nAggregate Marks in % 7.3 %"},
            ]
            rechunked = ChunkingService(max_chunk_size=65, chunk_overlap=25).chunk_document(fresh_text, fresh_pages)
            fresh_emb = embed.generate_batch([c["text"] for c in rechunked])
            store.add_chunks(reproc_doc_id, owner_u1, rechunked, fresh_emb, replace_existing=True)
            bm25.index_document(reproc_doc_id, rechunked, owner_id=owner_u1)

            stored_after = store.get_document_chunks(reproc_doc_id, limit=50)
            assert len(stored_after) == len(rechunked), (
                f"Expected exact chunk count {len(rechunked)} after reprocess, got {len(stored_after)}"
            )
            assert not any(c["text"].lstrip().startswith("ADESH") for c in stored_after), f"Stale ADESH survived in Qdrant: {stored_after}"
            assert all("Extra stale" not in c["text"] for c in stored_after), "Excess old chunk was not pruned"
            bm25_after = bm25.get_document_chunks(reproc_doc_id, owner_id=owner_u1, limit=50)
            assert len(bm25_after) == len(rechunked) and not any(c["text"].lstrip().startswith("ADESH") for c in bm25_after)
            print("  PASSED: Test 10 - Reprocessing replaces old chunks safely without stale leftovers")
        finally:
            if vs_module._qdrant_client is not None:
                vs_module._qdrant_client.close()
            vs_module._qdrant_client = orig_client


def main():
    print("=" * 72)
    print("RAG ACCURACY & EVIDENCE INTEGRITY REGRESSION SUITE (10 TESTS)")
    print("=" * 72)
    asyncio.run(run_all_tests())
    print("=" * 72)
    print("TOTAL: 10 | PASSED: 10 | FAILED: 0")
    print("=" * 72)


if __name__ == "__main__":
    main()
