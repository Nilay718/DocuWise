from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from config import get_settings
from utils.logger import setup_logger
from routers import health, processing, search, chat
from services.embedding_service import EmbeddingService
from services.vector_store import VectorStore
from services.ocr_service import OCRService
from services.bm25_service import BM25Service

logger = setup_logger("main")
settings = get_settings()

app = FastAPI(title="DocuWise AI Service", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS.split(","),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(health.router)
app.include_router(processing.router)
app.include_router(search.router)
app.include_router(chat.router)

@app.on_event("startup")
async def startup_event():
    logger.info("Starting DocuWise AI Service...")
    if not (settings.AI_SERVICE_API_KEY or "").strip():
        logger.warning("AI_SERVICE_API_KEY is not set; internal service authentication is disabled.")
    
    # Check OCR Availability
    ocr = OCRService()
    if ocr.is_available():
        logger.info("OCR Service is available.")
    else:
        logger.warning("OCR Service is NOT available.")
        
    # Initialize Embedding Service (Lazy load the model)
    embed_service = EmbeddingService()
    try:
        embed_service._get_model()
        logger.info("Embedding model loaded successfully.")
    except Exception as e:
        logger.error(f"Failed to load embedding model: {e}")
        
    # Initialize Vector Store
    vector_store = VectorStore()
    try:
        vector_store.ensure_collection()
        logger.info("Vector store initialized successfully.")
    except Exception as e:
        logger.error(f"Failed to initialize vector store: {e}")
    
    # Rebuild BM25 index from persisted Qdrant chunks
    try:
        all_chunks = vector_store.get_all_chunks_by_document()
        bm25 = BM25Service.get_instance()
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
