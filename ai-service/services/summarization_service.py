from typing import List, Dict, Any, Optional

from services.ai_provider import get_ai_provider
from config import get_settings
from utils.logger import get_logger
import json
import asyncio

logger = get_logger(__name__)

class SummarizationService:
    """Generates document summaries using LLM."""
    
    def __init__(self):
        self._provider = None
    
    def _get_provider(self):
        if self._provider is None:
            self._provider = get_ai_provider()
        return self._provider
    
    async def summarize(
        self,
        text: str,
        max_length: int = 500,
        title: Optional[str] = None,
        ocr_confidence: Optional[float] = None,
        ocr_quality_warning: bool = False
    ) -> dict:
        """Generate a summary grounded in document text and OCR quality context."""
        if not text or not text.strip():
            return {
                'summary': 'No readable text could be extracted from this document.',
                'success': True
            }

        preview = text[:12000].strip()
        title_context = f"\nDocument Title/Filename: {title}" if title else ""
        
        # Build quality-guided instructions
        if ocr_quality_warning or (ocr_confidence is not None and ocr_confidence < 70):
            conf_str = f" ({ocr_confidence:.1f}% confidence)" if ocr_confidence else ""
            quality_instructions = f"""
IMPORTANT OCR QUALITY NOTICE:
This document has been flagged with LOW OCR CONFIDENCE{conf_str}. It appears to contain handwritten or degraded text that the OCR engine cannot transcribe with full accuracy.
Instructions:
1. Begin your summary with:
   '⚠️ **Low OCR Quality / Handwriting Detected:** This document was scanned with low OCR confidence{conf_str}. Local OCR cannot reliably transcribe cursive handwriting, and the extracted text contains gaps and partial words.'
2. Summarize the general theme or discernible statement (e.g. self-attestation, applicant declaration) based strictly on recognizable words.
3. Explicitly state that specific details may be uncertain and recommend checking the original document.
4. Do not invent missing facts or claim complete illegibility if identifiable phrases exist.
"""
        else:
            quality_instructions = """
Instructions:
1. Focus on the core content, purpose, and key factual details (e.g., certificate type, issuing authority, applicant/person name, relative names, location/district/tehsil, dates, registration numbers).
2. Ignore web browser print artifacts (such as print URLs, header timestamps) and focus on the document's substance.
3. Do NOT dismiss the document as unreadable or claim it has no meaningful information if structured fields or legible text exist.
4. Ground all statements strictly in the extracted document text; do not invent missing details.
"""

        prompt = f"""You are an expert document analysis assistant. Summarize the following document in {max_length} words or less.
{title_context}
{quality_instructions}

Document Text:
---
{preview}
---

Summary:"""
        
        try:
            provider = self._get_provider()
            summary = await asyncio.to_thread(provider.generate, prompt, 800, 0.2)
            return {'summary': summary.strip(), 'success': True}
        except Exception as e:
            logger.error(f"Summarization failed: {e}")
            return {'summary': '', 'success': False, 'error': str(e)}
    
    async def extract_key_points(
        self,
        text: str,
        max_points: int = 5,
        title: Optional[str] = None,
        ocr_quality_warning: bool = False
    ) -> list[str]:
        """Extract key points grounded in document text."""
        if not text or not text.strip():
            return []

        preview = text[:12000].strip()
        title_context = f"\nDocument Title/Filename: {title}" if title else ""
        
        if ocr_quality_warning:
            instructions = f"Extract up to {max_points} key observed facts or topics from the document. Acknowledge that text is partially transcribed from low-confidence OCR or handwriting. Respond with ONLY a JSON array of strings."
        else:
            instructions = f"Extract the {max_points} most important factual points from the document (ignore web URLs and print headers). Respond with ONLY a JSON array of strings."

        prompt = f"""{instructions}
{title_context}

Document:
---
{preview}
---

Key points (JSON array of strings):"""
        
        try:
            provider = self._get_provider()
            response = await asyncio.to_thread(provider.generate, prompt, 500, 0.2)
            
            clean = response.strip().strip('`').strip()
            if clean.startswith('json'):
                clean = clean[4:].strip()
            
            points = json.loads(clean)
            return points if isinstance(points, list) else []
        except Exception as e:
            logger.error(f"Key point extraction failed: {e}")
            return []
