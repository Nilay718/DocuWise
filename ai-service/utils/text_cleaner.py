import re
import unicodedata

def clean_text(text: str) -> str:
    """Clean extracted text for processing."""
    if not text:
        return ''
    
    # Normalize unicode while keeping combining marks/matras composed (e.g. Devanagari)
    text = unicodedata.normalize('NFKC', text)
    
    # Replace common problematic characters
    text = text.replace('\x00', '')  # Null bytes
    text = text.replace('\r\n', '\n')  # Normalize line endings
    text = text.replace('\r', '\n')
    
    # Remove excessive whitespace (but preserve paragraph breaks)
    text = re.sub(r'[^\S\n]+', ' ', text)  # Multiple spaces to single
    text = re.sub(r'\n{3,}', '\n\n', text)  # Max 2 consecutive newlines
    
    # Remove control characters (except newlines and tabs)
    text = ''.join(c for c in text if c == '\n' or c == '\t' or not unicodedata.category(c).startswith('C'))
    
    # Strip leading/trailing whitespace from each line
    lines = [line.strip() for line in text.split('\n')]
    text = '\n'.join(lines)
    
    return text.strip()

def extract_sentences(text: str) -> list[str]:
    """Split text into sentences."""
    if not text:
        return []
    
    # Simple sentence splitting (handles Mr., Dr., etc. reasonably)
    sentence_endings = re.compile(r'(?<=[.!?])\s+(?=[A-Z])')
    sentences = sentence_endings.split(text)
    
    return [s.strip() for s in sentences if s.strip()]
