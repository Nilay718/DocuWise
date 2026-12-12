from services.ai_provider import get_ai_provider
from config import get_settings
from utils.logger import get_logger
import json
import re
import asyncio
from datetime import datetime

logger = get_logger(__name__)

class MetadataService:
    """Extracts structured metadata from document text using LLM."""
    
    def __init__(self):
        self._provider = None
    
    def _get_provider(self):
        if self._provider is None:
            self._provider = get_ai_provider()
        return self._provider
    
    async def extract(self, text: str, file_metadata: dict = None) -> dict:
        """Extract metadata from document text.
        
        Extracts: title, authors, dates, keywords, summary snippet, language.
        Merges with any existing file-level metadata.
        """
        preview = text[:2000] if text else ''
        
        prompt = f"""Analyze the following document and extract metadata.

Respond with ONLY a JSON object in this format:
{{
  "extracted_title": "The document's actual title if found",
  "authors": ["Author Name 1", "Author Name 2"],
  "dates": ["any dates found like 2024-01-15"],
  "keywords": ["keyword1", "keyword2", "keyword3", "keyword4", "keyword5"],
  "detected_language": "en",
  "summary_snippet": "One sentence summary of the document"
}}

If a field cannot be determined, use null or empty list.

Document text:
---
{preview}
---

JSON response:"""
        
        try:
            provider = self._get_provider()
            response = await asyncio.to_thread(provider.generate, prompt, max_tokens=300, temperature=0.1)
            
            clean = response.strip().strip('`').strip()
            if clean.startswith('json'):
                clean = clean[4:].strip()
            
            extracted = json.loads(clean)
            
            # Merge with file metadata
            metadata = file_metadata.copy() if file_metadata else {}
            metadata.update({
                'extracted_title': extracted.get('extracted_title', ''),
                'authors': extracted.get('authors', []),
                'dates': extracted.get('dates', []),
                'keywords': extracted.get('keywords', []),
                'detected_language': extracted.get('detected_language') or extracted.get('language') or 'en',
                'summary_snippet': extracted.get('summary_snippet', ''),
            })
            
            # Mix basic stats
            basic = self.extract_basic(text)
            metadata.update(basic)
            
            return metadata
        except Exception as e:
            logger.warning(f"Metadata extraction failed: {e}")
            fallback = file_metadata.copy() if file_metadata else {}
            fallback.update(self.extract_basic(text))
            return fallback
    
    def extract_basic(self, text: str) -> dict:
        """Extract basic metadata without LLM (regex-based).
        Faster fallback when LLM is not available."""
        metadata = {}
        
        # Extract emails
        emails = re.findall(r'[\w.+-]+@[\w-]+\.[\w.-]+', text[:5000])
        if emails:
            metadata['emails'] = list(set(emails))[:5]
        
        # Extract dates
        date_patterns = [
            r'\d{4}-\d{2}-\d{2}',
            r'\d{2}/\d{2}/\d{4}',
            r'\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w*\s+\d{4}',
        ]
        dates = []
        for pattern in date_patterns:
            found = re.findall(pattern, text[:5000])
            dates.extend(found)
        if dates:
            metadata['extracted_dates_regex'] = list(set(dates))[:10]
        
        # Extract word count
        words = text.split()
        metadata['word_count'] = len(words)
        metadata['char_count'] = len(text)
        
        return metadata
