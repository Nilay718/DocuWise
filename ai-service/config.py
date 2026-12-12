import os
from pydantic_settings import BaseSettings, SettingsConfigDict
from functools import lru_cache

_ENV_FILE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")

class Settings(BaseSettings):
    AI_PROVIDER: str = "gemini"
    GEMINI_API_KEY: str = ""
    GEMINI_MODEL: str = "gemini-2.0-flash"
    GROQ_API_KEY: str = ""
    GROQ_MODEL: str = "llama-3.1-70b-versatile"
    OLLAMA_BASE_URL: str = "http://localhost:11434"
    OLLAMA_MODEL: str = "llama3.2:3b"
    EMBEDDING_PROVIDER: str = "fastembed"
    EMBEDDING_MODEL: str = "BAAI/bge-small-en-v1.5"
    EMBEDDING_DIMENSIONS: int = 384
    QDRANT_MODE: str = "local"  # local or server
    QDRANT_PATH: str = "./qdrant_data"
    QDRANT_URL: str = "http://localhost:6333"
    QDRANT_COLLECTION: str = "docuwise_chunks"
    MAX_CHUNK_SIZE: int = 800
    CHUNK_OVERLAP: int = 150
    MAX_CONTEXT_TOKENS: int = 3000
    SEMANTIC_SCORE_THRESHOLD: float = 0.64
    LLM_TEMPERATURE: float = 0.1
    LOG_LEVEL: str = "INFO"
    CORS_ORIGINS: str = "http://localhost:5173,http://localhost:5000"
    AI_SERVICE_API_KEY: str = ""

    model_config = SettingsConfigDict(env_file=_ENV_FILE_PATH)

@lru_cache()
def get_settings():
    return Settings()
