from typing import Optional
from config import get_settings
from utils.logger import get_logger

logger = get_logger(__name__)

class ChunkingService:
    """Implements page-aware recursive text chunking for RAG with word-boundary integrity."""
    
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

    @staticmethod
    def _word_safe_slice(text: str, max_size: int, step_fallback: Optional[int] = None) -> list[str]:
        """Split oversized unbroken text on whitespace boundaries where possible."""
        out: list[str] = []
        n = len(text)
        start = 0
        while start < n:
            if n - start <= max_size:
                tail = text[start:].strip()
                if tail:
                    out.append(tail)
                break
            end = start + max_size
            # Snap end backward to whitespace so words are not split mid-token
            if not text[end].isspace():
                ws = -1
                for pos in range(end - 1, start + max_size // 2 - 1, -1):
                    if text[pos].isspace():
                        ws = pos
                        break
                if ws > start:
                    end = ws
            piece = text[start:end].strip()
            if piece:
                out.append(piece)
            if step_fallback is not None and end == start + max_size:
                start = start + max(1, step_fallback)
            else:
                next_start = end
                while next_start < n and text[next_start].isspace():
                    next_start += 1
                start = max(start + 1, next_start)
        return out
    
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
                                chunks.extend(self._word_safe_slice(part, max_size))
                            current = ''
                        else:
                            current = part
                
                if current.strip():
                    chunks.append(current.strip())
                
                return [c for c in chunks if c]
        
        step = max(1, max_size - self.chunk_overlap)
        return self._word_safe_slice(text, max_size, step_fallback=step)

    @staticmethod
    def _word_safe_overlap(prev_text: str, overlap_size: int) -> str:
        """Take up to overlap_size trailing chars starting cleanly at a word boundary."""
        if not prev_text or overlap_size <= 0:
            return ''
        if len(prev_text) <= overlap_size:
            return prev_text.strip()
        start = len(prev_text) - overlap_size
        # Snap forward past any partial leading word (e.g., avoid 'UTTAR PR|ADESH' -> 'ADESH')
        if start > 0 and not prev_text[start - 1].isspace():
            while start < len(prev_text) and not prev_text[start - 1].isspace():
                start += 1
        return prev_text[start:].strip()
    
    def add_overlap(self, chunks: list[dict]) -> list[dict]:
        """Add word-safe text overlap between consecutive chunks from the same page."""
        result = []
        for i in range(len(chunks)):
            chunk = chunks[i].copy()
            if i > 0 and chunks[i]['page_number'] == chunks[i-1]['page_number']:
                prev_text = chunks[i-1]['text']
                overlap = self._word_safe_overlap(prev_text, self.chunk_overlap)
                # Don't add overlap if it's empty or already present
                if overlap and not chunk['text'].startswith(overlap[:20]):
                    chunk['text'] = overlap + " " + chunk['text']
            
            # Truncate cleanly at a word boundary if exceeding max budget
            max_combined = self.max_chunk_size + self.chunk_overlap
            if len(chunk['text']) > max_combined:
                cut = max_combined
                while cut > self.max_chunk_size and not chunk['text'][cut - 1].isspace():
                    cut -= 1
                chunk['text'] = chunk['text'][:cut].rstrip()
                 
            result.append(chunk)
        return result
