from fastapi import APIRouter
from config import get_settings
from models.schemas import HealthResponse
from services.embedding_service import EmbeddingService
from services.vector_store import VectorStore
from services.ocr_service import OCRService

router = APIRouter(prefix="/health", tags=["health"])

_embedding_service = EmbeddingService()
_vector_store = VectorStore()
_ocr_service = OCRService()


def _check_llm_status() -> str:
    settings = get_settings()
    provider = (settings.AI_PROVIDER or "gemini").lower()
    if provider == "gemini":
        return "configured:gemini" if bool(settings.GEMINI_API_KEY) else "misconfigured:gemini"
    if provider == "groq":
        return "configured:groq" if bool(settings.GROQ_API_KEY) else "misconfigured:groq"
    if provider == "ollama":
        return "configured:ollama" if bool(settings.OLLAMA_BASE_URL) else "misconfigured:ollama"
    return f"misconfigured:{provider}"


@router.get("", response_model=HealthResponse)
async def health_check():
    embedding_loaded = _embedding_service.is_loaded()
    vector_connected = _vector_store.is_connected()
    ocr_available = _ocr_service.is_available()
    llm_status = _check_llm_status()

    collection_status = "unknown"
    if vector_connected:
        info = _vector_store.get_collection_info()
        collection_status = info.get("status", "unknown")

    is_healthy = (
        embedding_loaded
        and vector_connected
        and collection_status != "not_found"
        and llm_status.startswith("configured:")
    )

    return HealthResponse(
        status="ok" if is_healthy else "degraded",
        version="1.0.0",
        services={
            "embedding_model": "loaded" if embedding_loaded else "not_loaded",
            "embedding_version": _embedding_service.index_version,
            "vector_store": f"connected ({collection_status})" if vector_connected else "disconnected",
            "ocr": "available" if ocr_available else "unavailable",
            "ocr_languages": _ocr_service.get_configured_languages(),
            "llm": llm_status,
        }
    )
