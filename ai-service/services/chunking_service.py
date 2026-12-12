from typing import Optional
from config import get_settings
from utils.logger import get_logger

logger = get_logger(__name__)

class ChunkingService:
    """Implements page-aware recursive text chunking for RAG."""
    
    SEPARATORS = ['\n\n', '\n', '. ', ' ']
    
    def __init__(self, max_chunk_size: int = None, chunk_overlap: int = None):
        settings = get_settings()
        self.max_chunk_size = max_chunk_size or settings.MAX_CHUNK_SIZE
        self.chunk_overlap = chunk_overlap or settings.CHUNK_OVERLAP
    
    def chunk_document(self, text: str, pages: list[dict] = None) -> list[dict]:
        """Chunk a document into smaller pieces for embedding."""
        if pages:
            chunks = self._chunk_pages(pages)
            return self.add_overlap(chunks)
        else:
            raw_chunks = self.recursive_split(text)
            chunks = []
            for i, chunk_text in enumerate(raw_chunks):
                chunks.append({
                    'text': chunk_text,
                    'page_number': None,
                    'chunk_index': i,
                    'metadata': {}
                })
            return chunks
    
    def _chunk_pages(self, pages: list[dict]) -> list[dict]:
        """Page-aware chunking: split each page's text, preserving page numbers."""
        chunks = []
        global_index = 0
        
        for page in pages:
            if not page.get('text'):
                continue
            page_chunks = self.recursive_split(page['text'])
            for chunk_text in page_chunks:
                chunks.append({
                    'text': chunk_text,
                    'page_number': page.get('page_number'),
                    'chunk_index': global_index,
                    'metadata': {}
                })
                global_index += 1
        
        return chunks
    
    def recursive_split(self, text: str, max_size: int = None, separators: list[str] = None) -> list[str]:
        """Recursively split text using hierarchical separators."""
        max_size = max_size or self.max_chunk_size
        separators = separators or self.SEPARATORS
        
        if len(text) <= max_size:
            return [text] if text.strip() else []
        
        for sep in separators:
            if sep in text:
                parts = text.split(sep)
                chunks = []
                current = ''
                
                for part in parts:
                    candidate = current + sep + part if current else part
                    if len(candidate) <= max_size:
                        current = candidate
                    else:
                        if current:
                            chunks.append(current.strip())
                        if len(part) > max_size:
                            remaining_seps = separators[separators.index(sep)+1:]
                            if remaining_seps:
                                sub_chunks = self.recursive_split(part, max_size, remaining_seps)
                                chunks.extend(sub_chunks)
                            else:
                                for i in range(0, len(part), max_size):
                                    chunks.append(part[i:i+max_size].strip())
                            current = ''
                        else:
                            current = part
                
                if current.strip():
                    chunks.append(current.strip())
                
                return [c for c in chunks if c]
        
        step = max(1, max_size - self.chunk_overlap)
        return [text[i:i+max_size].strip() for i in range(0, len(text), step)]
    
    def add_overlap(self, chunks: list[dict]) -> list[dict]:
        """Add text overlap between consecutive chunks from the same page."""
        result = []
        for i in range(len(chunks)):
            chunk = chunks[i].copy()
            if i > 0 and chunks[i]['page_number'] == chunks[i-1]['page_number']:
                prev_text = chunks[i-1]['text']
                overlap = prev_text[-self.chunk_overlap:] if len(prev_text) > self.chunk_overlap else prev_text
                # Don't add overlap if it's already there
                if not chunk['text'].startswith(overlap[-10:]):
                    chunk['text'] = overlap + " " + chunk['text']
            
            # Truncate if exceeds max size
            if len(chunk['text']) > self.max_chunk_size + self.chunk_overlap:
                 chunk['text'] = chunk['text'][:self.max_chunk_size + self.chunk_overlap]
                 
            result.append(chunk)
        return result
