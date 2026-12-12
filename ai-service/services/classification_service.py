from services.ai_provider import get_ai_provider
from config import get_settings
from utils.logger import get_logger
import json
import asyncio

logger = get_logger(__name__)

class ClassificationService:
    """Classifies documents into categories using LLM."""
    
    CATEGORIES = [
        'Academic', 'Administrative', 'Legal', 'Financial',
        'Research', 'Notice', 'Report', 'Invoice', 'Technical',
        'Medical', 'Other'
    ]
    
    def __init__(self):
        self._provider = None
    
    def _get_provider(self):
        if self._provider is None:
            self._provider = get_ai_provider()
        return self._provider
    
    async def classify(self, text: str) -> dict:
        """Classify document text into one of the predefined categories.
        Uses first 1500 chars of text for efficiency.
        Returns: { category: str, confidence: float }"""
        
        preview = text[:1500] if text else ''
        
        prompt = f"""Classify the following document into EXACTLY ONE of these categories:
{', '.join(self.CATEGORIES)}

Respond with ONLY a JSON object in this format:
{{"category": "CategoryName", "confidence": 0.85}}

Confidence should be between 0.0 and 1.0.

Document text:
---
{preview}
---

JSON response:"""
        
        try:
            provider = self._get_provider()
            # The ai_provider's generate is synchronous, so we run it in a thread
            response = await asyncio.to_thread(provider.generate, prompt, max_tokens=100, temperature=0.1)
            
            # Parse JSON response
            # Strip markdown code blocks if present
            clean = response.strip().strip('`').strip()
            if clean.startswith('json'):
                clean = clean[4:].strip()
            
            result = json.loads(clean)
            category = result.get('category', 'Other')
            confidence = float(result.get('confidence', 0.5))
            
            # Validate category
            if category not in self.CATEGORIES:
                category = 'Other'
                confidence = 0.3
            
            return {'category': category, 'confidence': min(confidence, 1.0)}
        except Exception as e:
            logger.warning(f"Classification failed: {e}")
            return {'category': 'Other', 'confidence': 0.0}
