from fastapi import APIRouter, Depends, Path
from fastapi.responses import JSONResponse
from models.schemas import (
    ProcessDocumentRequest,
    ProcessDocumentResponse,
    CleanupUserRequest,
    CleanupUserResponse,
)
from services.text_extractor import TextExtractor
from services.ocr_service import OCRService
from services.chunking_service import ChunkingService
from services.classification_service import ClassificationService
from services.metadata_service import MetadataService
from services.embedding_service import EmbeddingService
from services.vector_store import VectorStore
from services.bm25_service import BM25Service
from utils.text_cleaner import clean_text
from utils.logger import get_logger
from utils.internal_auth import verify_internal_api_key
import asyncio
import threading
import time
import uuid

router = APIRouter(
    prefix="/process",
    tags=["processing"],
    dependencies=[Depends(verify_internal_api_key)]
)
logger = get_logger(__name__)
MAX_STORED_EXTRACTED_TEXT_CHARS = 100000

text_extractor = TextExtractor()
ocr_service = OCRService()
chunking_service = ChunkingService()
classification_service = ClassificationService()
metadata_service = MetadataService()
embedding_service = EmbeddingService()
vector_store = VectorStore()
bm25_service = BM25Service.get_instance()


class _OwnerIngestionCoordinator:
    """Coordinates in-flight document ingestion against concurrent owner deletion."""

    def __init__(self):
        self._lock = threading.RLock()
        self._commit_lock = threading.RLock()
        self._idle_cond = threading.Condition(self._lock)
        self._active_jobs: dict[str, dict[str, threading.Event]] = {}
        self._blocked_owners: set[str] = set()

    def try_begin_job(self, owner_id: str, job_id: str):
        owner_key = str(owner_id)
        with self._lock:
            if owner_key in self._blocked_owners:
                return None
            cancel_event = threading.Event()
            self._active_jobs.setdefault(owner_key, {})[job_id] = cancel_event
            return cancel_event

    def is_cancelled(self, owner_id: str, cancel_event: threading.Event) -> bool:
        owner_key = str(owner_id)
        with self._lock:
            return cancel_event.is_set() or (owner_key in self._blocked_owners)

    def finish_job(self, owner_id: str, job_id: str):
        owner_key = str(owner_id)
        with self._lock:
            jobs = self._active_jobs.get(owner_key)
            if jobs and job_id in jobs:
                del jobs[job_id]
                if not jobs:
                    del self._active_jobs[owner_key]
            self._idle_cond.notify_all()

    def commit_indexed_chunks(
        self,
        owner_id: str,
        document_id: str,
        cancel_event: threading.Event,
        chunks: list[dict],
        embeddings: list[list[float]],
    ) -> bool:
        """Atomically verify owner is not deleted/deleting before writing Qdrant & BM25."""
        with self._commit_lock:
            if self.is_cancelled(owner_id, cancel_event):
                return False
            vector_store.ensure_collection()
            vector_store.delete_document(document_id)
            if chunks and embeddings:
                vector_store.add_chunks(
                    document_id=document_id,
                    owner_id=owner_id,
                    chunks=chunks,
                    embeddings=embeddings,
                )
            if chunks:
                bm25_service.index_document(document_id, chunks)
            else:
                bm25_service.remove_document(document_id)
            return True

    def _wait_for_owner_idle_sync(self, owner_id: str, timeout_s: float) -> bool:
        owner_key = str(owner_id)
        deadline = time.monotonic() + max(0.0, timeout_s)
        with self._lock:
            self._blocked_owners.add(owner_key)
            for cancel_event in self._active_jobs.get(owner_key, {}).values():
                cancel_event.set()
            while self._active_jobs.get(owner_key):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self._idle_cond.wait(timeout=remaining)
            return True

    async def begin_owner_cleanup(self, owner_id: str, timeout_s: float = 15.0) -> bool:
        return await asyncio.to_thread(self._wait_for_owner_idle_sync, owner_id, timeout_s)

    def active_job_count(self, owner_id: str) -> int:
        with self._lock:
            return len(self._active_jobs.get(str(owner_id), {}))


ingestion_coordinator = _OwnerIngestionCoordinator()


@router.post("", response_model=ProcessDocumentResponse)
async def process_document(request: ProcessDocumentRequest):
    """Process an uploaded document: extract text, OCR if needed, chunk, classify, embed, store."""
    start_time = time.time()
    job_id = str(uuid.uuid4())
    cancel_event = ingestion_coordinator.try_begin_job(request.owner_id, job_id)
    if cancel_event is None:
        logger.info(f"Rejected processing for deleted/deleting owner {request.owner_id} (doc {request.document_id})")
        return ProcessDocumentResponse(
            success=False,
            document_id=request.document_id,
            error="Owner account has been deleted or is being deleted",
        )

    try:
        # Step 1: Extract text
        file_type_val = request.file_type.value if hasattr(request.file_type, 'value') else request.file_type
        extraction_result = await asyncio.to_thread(
            text_extractor.extract,
            request.file_path,
            file_type_val
        )

        if ingestion_coordinator.is_cancelled(request.owner_id, cancel_event):
            return ProcessDocumentResponse(
                success=False,
                document_id=request.document_id,
                error="Processing cancelled because owner account is being deleted",
            )
        
        # Step 2: OCR for scanned pages
        confidence_scores = []
        if extraction_result.get('needs_ocr_pages') and ocr_service.is_available():
            for page_num in extraction_result['needs_ocr_pages']:
                if ingestion_coordinator.is_cancelled(request.owner_id, cancel_event):
                    return ProcessDocumentResponse(
                        success=False,
                        document_id=request.document_id,
                        error="Processing cancelled because owner account is being deleted",
                    )
                try:
                    # Load page image bytes (directly for image uploads, via PyMuPDF for PDF pages)
                    file_ext = str(file_type_val).lower()
                    if file_ext in ['png', 'jpg', 'jpeg']:
                        with open(request.file_path, 'rb') as f:
                            img_bytes = f.read()
                    else:
                        img_bytes = await asyncio.to_thread(
                            text_extractor.get_pdf_page_as_image,
                            request.file_path,
                            page_num
                        )
                    
                    # Extract text and measure quality in single pass
                    ocr_result = await asyncio.to_thread(ocr_service.extract_with_quality, img_bytes)
                    page_confidence = ocr_result.get('confidence', 0.0)
                    ocr_text = ocr_result.get('text', '')
                    
                    if page_confidence > 0:
                        confidence_scores.append(page_confidence)
                    if page_confidence < 50:
                        logger.warning(f"Low OCR confidence ({page_confidence:.1f}%) on page {page_num} of document {request.document_id}")
                        
                    # Update page text
                    for page in extraction_result['pages']:
                        if page['page_number'] == page_num:
                            page['text'] = ocr_text
                            page['needs_ocr'] = False
                            break
                except Exception as e:
                    logger.warning(f"OCR failed for page {page_num}: {e}")
            
            # Rebuild full text
            extraction_result['text'] = '\n\n'.join(
                p['text'] for p in extraction_result['pages'] if p.get('text')
            )
        
        # Step 3: Clean text
        cleaned_text = clean_text(extraction_result['text'])
        
        # Step 4: Chunk document
        chunks = chunking_service.chunk_document(cleaned_text, extraction_result.get('pages'))
        
        if ingestion_coordinator.is_cancelled(request.owner_id, cancel_event):
            return ProcessDocumentResponse(
                success=False,
                document_id=request.document_id,
                error="Processing cancelled because owner account is being deleted",
            )

        # Step 5: Classify document
        classification = await classification_service.classify(cleaned_text)
        
        # Step 6: Extract metadata
        metadata = await metadata_service.extract(cleaned_text, extraction_result.get('metadata', {}))
        
        # Inject OCR confidence into metadata
        if extraction_result.get('is_scanned'):
            avg_confidence = (sum(confidence_scores) / len(confidence_scores)) if confidence_scores else 0.0
            metadata['ocr_confidence'] = round(avg_confidence, 2)
            if metadata['ocr_confidence'] < 70:
                metadata['ocr_quality_warning'] = True
        
        # Propagate document metadata flags into chunk metadata for downstream RAG and search
        ocr_warning = metadata.get('ocr_quality_warning', False)
        ocr_conf = metadata.get('ocr_confidence')
        for c in chunks:
            c_meta = c.setdefault('metadata', {})
            if ocr_warning:
                c_meta['ocr_quality_warning'] = True
            if ocr_conf is not None:
                c_meta['ocr_confidence'] = ocr_conf

        if ingestion_coordinator.is_cancelled(request.owner_id, cancel_event):
            return ProcessDocumentResponse(
                success=False,
                document_id=request.document_id,
                error="Processing cancelled because owner account is being deleted",
            )

        # Step 7: Generate embeddings
        chunk_texts = [c['text'] for c in chunks]
        embeddings = await asyncio.to_thread(embedding_service.generate_batch, chunk_texts) if chunk_texts else []
        
        # Step 8 & 9: Atomically store in Qdrant and BM25 only if owner is still active
        committed = ingestion_coordinator.commit_indexed_chunks(
            owner_id=request.owner_id,
            document_id=request.document_id,
            cancel_event=cancel_event,
            chunks=chunks,
            embeddings=embeddings,
        )
        if not committed:
            logger.info(
                f"Aborted Qdrant/BM25 commit for document {request.document_id} "
                f"because owner {request.owner_id} is deleted/deleting"
            )
            return ProcessDocumentResponse(
                success=False,
                document_id=request.document_id,
                error="Processing cancelled because owner account is being deleted",
            )
        
        return ProcessDocumentResponse(
            success=True,
            document_id=request.document_id,
            extracted_text=cleaned_text[:MAX_STORED_EXTRACTED_TEXT_CHARS],
            page_count=extraction_result.get('page_count', 1),
            is_ocr=extraction_result.get('is_scanned', False),
            metadata=metadata,
            predicted_category=classification.get('category', 'Other'),
            classification_confidence=classification.get('confidence', 0.0),
            chunk_count=len(chunks),
            processing_time_ms=int((time.time() - start_time) * 1000)
        )
    except Exception as e:
        logger.error(f"Processing failed for document {request.document_id}: {e}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content=ProcessDocumentResponse(
                success=False,
                document_id=request.document_id,
                error="Unable to process document right now. Please try again."
            ).model_dump(),
        )
    finally:
        ingestion_coordinator.finish_job(request.owner_id, job_id)

@router.post("/cleanup-user", response_model=CleanupUserResponse)
async def cleanup_user_data(request: CleanupUserRequest):
    """Delete all Qdrant vectors and BM25 entries belonging to a deleted user."""
    try:
        drained = await ingestion_coordinator.begin_owner_cleanup(request.owner_id, timeout_s=15.0)
        if not drained:
            return JSONResponse(
                status_code=503,
                content=CleanupUserResponse(
                    success=False,
                    owner_id=request.owner_id,
                    error="Timed out waiting for in-flight document ingestion to stop",
                ).model_dump(),
            )

        qdrant_result = vector_store.delete_user_documents(request.owner_id)
        target_doc_ids = sorted(
            {str(d) for d in (request.document_ids or []) if d}
            | {str(d) for d in qdrant_result.get("affected_document_ids", []) if d}
        )
        bm25_result = bm25_service.remove_documents(target_doc_ids, rebuild=request.rebuild_bm25)

        remaining_points = int(qdrant_result.get("remaining_points", 0))
        qdrant_ok = bool(qdrant_result.get("deleted")) and remaining_points == 0
        bm25_ok = int(bm25_result.get("remaining_documents", 0)) == 0
        active_left = ingestion_coordinator.active_job_count(request.owner_id)
        overall_ok = qdrant_ok and bm25_ok and active_left == 0

        payload = CleanupUserResponse(
            success=overall_ok,
            owner_id=request.owner_id,
            qdrant_deleted=qdrant_ok,
            remaining_qdrant_points=remaining_points,
            bm25_removed_documents=int(bm25_result.get("removed_documents", 0)),
            bm25_rebuilt=bool(bm25_result.get("rebuilt", False)),
            error=None if overall_ok else "Partial vector/BM25 cleanup failure",
        )
        if not overall_ok:
            return JSONResponse(status_code=500, content=payload.model_dump())
        logger.info(
            f"Cleaned up user {request.owner_id}: docs={len(target_doc_ids)}, "
            f"bm25_removed={payload.bm25_removed_documents}"
        )
        return payload
    except Exception as e:
        logger.error(f"Failed to clean up user data for {request.owner_id}: {e}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content=CleanupUserResponse(
                success=False,
                owner_id=request.owner_id,
                error="Unable to clean up user data right now. Please try again.",
            ).model_dump(),
        )

@router.post("/bm25/rebuild")
async def rebuild_bm25_index():
    """Rebuild the in-memory BM25 index from Qdrant payloads."""
    try:
        all_chunks = vector_store.get_all_chunks_by_document()
        stats = bm25_service.rebuild_from_documents(all_chunks)
        return {"success": True, **stats}
    except Exception as e:
        logger.error(f"Failed to rebuild BM25 index: {e}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content={"success": False, "error": "Unable to rebuild search index right now. Please try again."},
        )

@router.delete("/{document_id}")
async def delete_document(
    document_id: str = Path(..., min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]{1,64}$")
):
    """Delete all chunks for a document from vector store and BM25 index."""
    try:
        qdrant_result = vector_store.delete_document(document_id)
        bm25_result = bm25_service.remove_documents([document_id], rebuild=True)

        remaining_points = int(qdrant_result.get("remaining_points", 0))
        qdrant_ok = bool(qdrant_result.get("deleted")) and remaining_points == 0
        bm25_ok = int(bm25_result.get("remaining_documents", 0)) == 0

        if not (qdrant_ok and bm25_ok):
            logger.error(
                f"Partial document deletion failure for {document_id}: "
                f"remaining_points={remaining_points}, bm25_remaining={bm25_result.get('remaining_documents')}"
            )
            return JSONResponse(
                status_code=500,
                content={
                    "success": False,
                    "document_id": document_id,
                    "error": "Unable to delete document index right now. Please try again.",
                },
            )

        logger.info(
            f"Successfully deleted vector and BM25 data for document {document_id} "
            f"(bm25_removed={bm25_result.get('removed_documents', 0)})"
        )
        return {
            "success": True,
            "document_id": document_id,
            "qdrant_deleted": True,
            "remaining_qdrant_points": 0,
            "bm25_removed_documents": int(bm25_result.get("removed_documents", 0)),
            "bm25_rebuilt": bool(bm25_result.get("rebuilt", False)),
        }
    except Exception as e:
        logger.error(f"Failed to delete document data for {document_id}: {e}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content={
                "success": False,
                "document_id": document_id,
                "error": "Unable to delete document index right now. Please try again.",
            },
        )

