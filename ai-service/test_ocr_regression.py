import os
import sys
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from services.ocr_service import OCRService
from services.summarization_service import SummarizationService
from services.bm25_service import BM25Service
from services.text_extractor import TextExtractor

# Reliable test fixtures located relative to this test file
FIXTURES_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "test_fixtures")
HINDI_IMG = os.path.join(FIXTURES_DIR, "hindi_certificate.jpeg")
HW_IMG = os.path.join(FIXTURES_DIR, "handwritten_declaration.jpeg")

ocr_service = OCRService()
summarization_service = SummarizationService()
bm25_service = BM25Service.get_instance()
text_extractor = TextExtractor()

def test_tesseract_availability():
    """Verify Tesseract OCR and hin.traineddata are available."""
    assert ocr_service.is_available() is True
    lang = ocr_service._setup_tessdata()
    assert 'hin' in lang, f"Expected hin in tessdata, got {lang}"

def test_printed_hindi_ocr_quality():
    """Verify printed Hindi certificate OCR achieves high confidence and key phrase recovery."""
    assert os.path.exists(HINDI_IMG), f"Hindi image not found at {HINDI_IMG}"
    
    result = ocr_service.extract_with_quality(HINDI_IMG)
    text = result['text']
    conf = result['confidence']
    
    # Assert high confidence (>75%)
    assert conf >= 75.0, f"Expected Hindi certificate OCR confidence >= 75%, got {conf}%"
    
    # Assert key Hindi terms are preserved in Unicode (synthetic fixture)
    assert "उदाहरण राज्य" in text, "Missing 'उदाहरण राज्य' in extracted text"
    assert "निवास प्रमाण पत्र" in text, "Missing 'निवास प्रमाण पत्र' in extracted text"
    assert "आदर्श नगर" in text or "मॉडल टाउन" in text, "Missing synthetic district/tehsil details"
    assert "2099" in text, "Missing synthetic year in text"
    
    # Assert preprocessing preserves grayscale mode and does not force 1-bit thresholding
    im = Image.open(HINDI_IMG)
    prep = ocr_service.preprocess_image(im)
    assert prep.mode == 'L', f"Expected mode 'L' (grayscale), got {prep.mode}"

def test_handwritten_declaration_honest_handling():
    """Verify handwritten declaration does not produce 1,000+ words of noise and has honest confidence."""
    assert os.path.exists(HW_IMG), f"Handwritten image not found at {HW_IMG}"
    
    result = ocr_service.extract_with_quality(HW_IMG)
    text = result['text']
    conf = result['confidence']
    
    # Word count should be concise (not 1083 words of hallucinatory Devanagari noise)
    words = text.split()
    assert len(words) < 100, f"Expected < 100 words, got {len(words)} (possible thresholding noise)"
    
    # Confidence should reflect handwriting challenge (< 70%)
    assert conf < 70.0, f"Handwritten text confidence unexpectedly high: {conf}%"
    
    # Recognized text should contain real declaration fragments
    lower_text = text.lower()
    has_declaration_terms = any(t in lower_text for t in ["declare", "information", "form", "suppo", "whin", "suby"])
    assert has_declaration_terms, f"No declaration terms found in handwritten text: {text}"

async def test_summarization_grounding_hindi():
    """Verify synthetic Hindi certificate summary is grounded and not dismissed as unreadable noise."""
    hindi_sample = """
उदाहरण राज्य शासन
नमूना निवास प्रमाण पत्र
जिला: आदर्श नगर, तहसील: मॉडल टाउन, जारी दिनांक: 15/01/2099
आवेदन क्र०: TEST-9900-0001, प्रमाणपत्र क्र०: DEMO-0001-2099
प्रमाणित किया जाता है कि आरव शर्मा (Aarav Sharma)
पुत्र/पुत्री श्री राजेश शर्मा, माता का नाम श्रीमती मीरा शर्मा
निवासी मकान संख्या 42-बी, आदर्श विहार कॉलोनी, ग्राम मॉडल टाउन, जिला आदर्श नगर
उदाहरण राज्य के काल्पनिक निवासी हैं
"""
    res = await summarization_service.summarize(
        text=hindi_sample,
        title="नमूना निवास प्रमाण पत्र",
        ocr_confidence=88.3,
        ocr_quality_warning=False
    )
    assert res['success'] is True
    summary = res['summary']
    
    # Assert it was NOT rejected as illegible noise
    assert "impossible to provide a meaningful summary" not in summary.lower()
    assert "no meaningful information" not in summary.lower()
    
    # Assert key synthetic facts are reflected
    assert "Residence" in summary or "निवास प्रमाण पत्र" in summary or "Certificate" in summary
    assert "Aarav" in summary or "आरव" in summary or "Adarsh" in summary or "आदर्श" in summary

async def test_summarization_honesty_handwriting():
    """Verify handwritten declaration summary displays explicit low OCR quality warning and caveat."""
    hw_sample = "suby declare that all Hu information the cp orm is correct dusend the suppot when required"
    res = await summarization_service.summarize(
        text=hw_sample,
        title="Handwritten Declaration",
        ocr_confidence=65.7,
        ocr_quality_warning=True
    )
    assert res['success'] is True
    summary = res['summary']
    
    # Assert explicit warning header is present
    assert "Low OCR Quality / Handwriting Detected" in summary
    assert "cursive handwriting" in summary.lower() or "handwriting" in summary.lower()
    
    # Assert recommendation to review original document
    assert "original" in summary.lower() or "manually" in summary.lower()

def test_reprocessing_bm25_deduplication():
    """Verify reprocessing replaces old chunks without creating duplicate entries in BM25."""
    test_doc_id = "test_dedup_doc_999"
    chunks_v1 = [
        {"chunk_id": f"{test_doc_id}_0", "text": "Version 1 chunk text for deduplication verification."}
    ]
    chunks_v2 = [
        {"chunk_id": f"{test_doc_id}_0", "text": "Version 2 updated chunk text replacing version 1."}
    ]
    
    # Index v1
    bm25_service.index_document(test_doc_id, chunks_v1)
    bm25_service._rebuild_index()
    v1_hits = [c for c in bm25_service._corpus_metadata if c.get("document_id") == test_doc_id]
    assert len(v1_hits) == 1
    assert v1_hits[0]["text"] == chunks_v1[0]["text"]
    
    # Reprocess with v2
    bm25_service.index_document(test_doc_id, chunks_v2)
    bm25_service._rebuild_index()
    v2_hits = [c for c in bm25_service._corpus_metadata if c.get("document_id") == test_doc_id]
    assert len(v2_hits) == 1, f"Expected 1 chunk after re-indexing, got {len(v2_hits)} (duplicate detected!)"
    assert v2_hits[0]["text"] == chunks_v2[0]["text"]

def test_digital_txt_preserves_clean_metadata():
    """Verify native digital text does not trigger OCR or false OCR quality warnings."""
    sample_text_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "temp_digital_test.txt")
    with open(sample_text_path, "w", encoding="utf-8") as f:
        f.write("Standard digital document text without scanning.")
    
    try:
        res = text_extractor.extract(sample_text_path, "txt")
        assert res["is_scanned"] is False
        assert len(res["needs_ocr_pages"]) == 0
        assert "Standard digital document" in res["text"]
    finally:
        if os.path.exists(sample_text_path):
            os.remove(sample_text_path)

if __name__ == "__main__":
    import asyncio
    tests = [
        ("Tesseract Availability", test_tesseract_availability, False),
        ("Printed Hindi OCR Quality", test_printed_hindi_ocr_quality, False),
        ("Handwritten Declaration Handling", test_handwritten_declaration_honest_handling, False),
        ("Summarization Grounding (Hindi)", test_summarization_grounding_hindi, True),
        ("Summarization Honesty (Handwriting)", test_summarization_honesty_handwriting, True),
        ("BM25 Reprocessing Deduplication", test_reprocessing_bm25_deduplication, False),
        ("Digital Text Preservation", test_digital_txt_preserves_clean_metadata, False),
    ]

    print("=" * 70)
    print("RUNNING DOCUWISE OCR REGRESSION TEST SUITE")
    print("=" * 70)

    passed = 0
    failed = 0

    for name, func, is_async in tests:
        sys.stdout.write(f"Running {name}... ")
        sys.stdout.flush()
        try:
            if is_async:
                asyncio.run(func())
            else:
                func()
            print("PASSED [OK]")
            passed += 1
        except Exception as e:
            print(f"FAILED [X]\n  Error: {e}")
            failed += 1

    print("=" * 70)
    print(f"TOTAL: {len(tests)} | PASSED: {passed} | FAILED: {failed}")
    print("=" * 70)
    if failed > 0:
        sys.exit(1)
