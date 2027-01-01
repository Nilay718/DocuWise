from enum import Enum

class FileType(str, Enum):
    pdf = "pdf"
    docx = "docx"
    txt = "txt"
    md = "md"
    csv = "csv"
    xlsx = "xlsx"
    pptx = "pptx"
    jpg = "jpg"
    jpeg = "jpeg"
    png = "png"

class SearchType(str, Enum):
    keyword = "keyword"
    semantic = "semantic"
    hybrid = "hybrid"

class ProcessingStatus(str, Enum):
    queued = "queued"
    pending = "pending"
    extracting = "extracting"
    processing = "processing"
    ocr = "ocr"
    chunking = "chunking"
    embedding = "embedding"
    indexing = "indexing"
    completed = "completed"
    failed = "failed"

class AIProvider(str, Enum):
    gemini = "gemini"
    groq = "groq"
    ollama = "ollama"
