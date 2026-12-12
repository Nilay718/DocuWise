from enum import Enum

class FileType(str, Enum):
    pdf = "pdf"
    docx = "docx"
    txt = "txt"
    jpg = "jpg"
    jpeg = "jpeg"
    png = "png"

class SearchType(str, Enum):
    keyword = "keyword"
    semantic = "semantic"
    hybrid = "hybrid"

class ProcessingStatus(str, Enum):
    pending = "pending"
    extracting = "extracting"
    ocr = "ocr"
    chunking = "chunking"
    embedding = "embedding"
    completed = "completed"
    failed = "failed"

class AIProvider(str, Enum):
    gemini = "gemini"
    groq = "groq"
    ollama = "ollama"
