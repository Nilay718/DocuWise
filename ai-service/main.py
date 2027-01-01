from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from config import get_settings, parse_cors_origins, validate_startup_security
from utils.logger import setup_logger
from routers import health, processing, search, chat, studio
from services.embedding_service import EmbeddingService
from services.vector_store import VectorStore
from services.ocr_service import OCRService
from services.bm25_service import BM25Service

logger = setup_logger("main")
settings = get_settings()

app = FastAPI(title="DocuWise AI Service", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=parse_cors_origins(settings.CORS_ORIGINS),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(health.router)
app.include_router(processing.router)
app.include_router(search.router)
app.include_router(chat.router)
app.include_router(studio.router)

@app.on_event("startup")
async def startup_event():
    logger.info("Starting DocuWise AI Service...")
    current_settings = get_settings()
    validate_startup_security(current_settings)
    if current_settings.APP_ENV == "production" and not (current_settings.REDIS_URL or "").strip():
        logger.warning(
            "REDIS_URL is not configured in production; /process locking is single-process only. "
            "Set REDIS_URL and AI_REQUIRE_DISTRIBUTED_LOCK=true before scaling workers or replicas."
        )
    if not (current_settings.AI_SERVICE_API_KEY or "").strip():
        logger.warning("AI_SERVICE_API_KEY is not set; internal requests will fail closed until configured.")
    
    # Check OCR Availability & validate configured language packs (fail clearly if requested packs are missing)
    ocr = OCRService()
    if getattr(settings, "OCR_VALIDATE_ON_STARTUP", True):
        ocr_info = ocr.validate_languages()
        logger.info(
            f"OCR languages validated: {ocr_info['configured']} (tessdata={ocr_info['tessdata_dir'] or 'system'})"
        )
    if ocr.is_available():
        logger.info("OCR Service is available.")
    else:
        logger.warning("OCR Service binary is NOT available on PATH; text extraction only.")
        
    # Initialize Embedding Service (Lazy load the model)
    embed_service = EmbeddingService()
    try:
        embed_service._get_model()
        logger.info("Embedding model loaded successfully.")
    except Exception as e:
        logger.error(f"Failed to load embedding model: {e}")
        
    # Initialize Vector Store and BM25 strategy
    vector_store = VectorStore()
    try:
        vector_store.ensure_collection()
        logger.info("Vector store initialized successfully.")
    except Exception as e:
        logger.error(f"Failed to initialize vector store: {e}")

    bm25 = BM25Service.get_instance()
    if bm25.uses_qdrant_source():
        logger.info("BM25 operating in shared Qdrant-backed multi-worker mode.")
    else:
        try:
            all_chunks = vector_store.get_all_chunks_by_document()
            for doc_id, chunks in all_chunks.items():
                bm25.index_document(doc_id, chunks)
            total_docs = len(all_chunks)
            total_chunks = sum(len(c) for c in all_chunks.values())
            logger.info(f"BM25 index rebuilt: {total_docs} documents, {total_chunks} chunks.")
        except Exception as e:
            logger.error(f"Failed to rebuild BM25 index: {e}")

@app.on_event("shutdown")
async def shutdown_event():
    logger.info("Shutting down DocuWise AI Service...")
    try:
        from services.vector_store import reset_shared_client
        reset_shared_client()
    except Exception:
        pass
