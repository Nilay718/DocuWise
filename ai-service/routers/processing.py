from fastapi import APIRouter, Depends, Path, Request
from fastapi.responses import JSONResponse
from models.schemas import (
    ProcessDocumentRequest,
    ProcessDocumentResponse,
    PrepareCollectionRequest,
    SwitchAliasRequest,
    CleanupUserRequest,
    CleanupUserResponse,
    BackfillWorkspaceRequest,
)
from services.text_extractor import TextExtractor
from services.ocr_service import OCRService
from services.chunking_service import ChunkingService
from services.classification_service import ClassificationService
from services.metadata_service import MetadataService
from services.embedding_service import EmbeddingService
from services.vector_store import VectorStore, VectorVersionMismatchError
from services.bm25_service import BM25Service
from services.s3_storage_service import S3StorageError, S3StorageService, _remove_file_quietly
from utils.text_cleaner import clean_text
from utils.logger import get_logger
from utils.internal_auth import verify_internal_api_key
from utils.file_validation import resolve_safe_upload_path, validate_file_signature
from utils.redis_lock import RedisCoordinationError, RedisLockClient
from config import get_settings
import asyncio
import os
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
s3_storage_service = S3StorageService()


class _OwnerIngestionCoordinator:
    """Coordinates in-flight document ingestion against concurrent owner deletion and duplicate retries."""

    def __init__(self, redis_url: str | None = None, lock_ttl_ms: int | None = None):
        self._lock = threading.RLock()
        self._commit_lock = threading.RLock()
        self._idle_cond = threading.Condition(self._lock)
        self._active_jobs: dict[str, dict[str, threading.Event]] = {}
        self._active_documents: dict[str, str] = {}
        self._blocked_owners: set[str] = set()
        self._heartbeats: dict[str, tuple[threading.Event, threading.Thread]] = {}
        self._lost_lock_jobs: set[str] = set()
        self._active_stages: dict[str, str] = {}
        self._redis_url_override = redis_url
        self._lock_ttl_ms_override = lock_ttl_ms

    def set_stage(self, document_id: str, stage: str) -> None:
        with self._lock:
            self._active_stages[str(document_id)] = str(stage)

    def get_stage(self, document_id: str) -> str | None:
        with self._lock:
            return self._active_stages.get(str(document_id))

    def clear_stage(self, document_id: str) -> None:
        with self._lock:
            self._active_stages.pop(str(document_id), None)

    def _get_redis_client(self) -> RedisLockClient | None:
        if self._redis_url_override is not None:
            url = (self._redis_url_override or "").strip()
        else:
            url = (getattr(get_settings(), "REDIS_URL", "") or "").strip()
        if not url:
            return None
        return RedisLockClient(url)

    def _get_lock_ttl_ms(self) -> int:
        if self._lock_ttl_ms_override is not None:
            return int(self._lock_ttl_ms_override)
        return int(getattr(get_settings(), "AI_PROCESS_LOCK_TTL_MS", 180000))

    @staticmethod
    def _doc_lock_key(owner_id: str, document_id: str) -> str:
        return f"docuwise:ai:lock:process:{owner_id}:{document_id}"

    @staticmethod
    def _owner_blocked_key(owner_id: str) -> str:
        return f"docuwise:owner:blocked:{owner_id}"

    @staticmethod
    def _doc_deleted_key(document_id: str) -> str:
        return f"docuwise:doc:deleted:{document_id}"

    def try_begin_job(self, owner_id: str, job_id: str):
        owner_key = str(owner_id)
        with self._lock:
            if owner_key in self._blocked_owners:
                return None
            cancel_event = threading.Event()
            self._active_jobs.setdefault(owner_key, {})[job_id] = cancel_event
            return cancel_event

    def try_begin_document_job(
        self,
        owner_id: str,
        job_id: str,
        document_id: str,
        auto_renew: bool = True,
    ):
        owner_key = str(owner_id)
        doc_key = str(document_id)
        with self._lock:
            if owner_key in self._blocked_owners:
                return None, "owner_blocked"
            if doc_key in self._active_documents:
                return None, "document_active"
            cancel_event = threading.Event()
            self._active_jobs.setdefault(owner_key, {})[job_id] = cancel_event
            self._active_documents[doc_key] = job_id

        redis_client = self._get_redis_client()
        if redis_client is not None:
            ttl_ms = self._get_lock_ttl_ms()
            try:
                if redis_client.exists_any(self._owner_blocked_key(owner_key)):
                    self._rollback_local_job(owner_key, job_id, doc_key)
                    return None, "owner_blocked"
                if redis_client.exists_any(self._doc_deleted_key(doc_key)):
                    self._rollback_local_job(owner_key, job_id, doc_key)
                    return None, "document_deleted"
                acquired = redis_client.acquire_lock(
                    self._doc_lock_key(owner_key, doc_key),
                    token=job_id,
                    ttl_ms=ttl_ms,
                )
                if not acquired:
                    self._rollback_local_job(owner_key, job_id, doc_key)
                    return None, "document_active"
                if auto_renew:
                    self._start_lock_heartbeat(owner_key, job_id, doc_key, ttl_ms)
            except RedisCoordinationError as exc:
                self._rollback_local_job(owner_key, job_id, doc_key)
                logger.error(f"Distributed Redis lock error for doc {doc_key}: {exc}")
                return None, "coordination_unavailable"

        return cancel_event, None

    def _mark_lock_lost(self, owner_key: str, job_id: str):
        with self._lock:
            self._lost_lock_jobs.add(job_id)
            cancel_ev = self._active_jobs.get(owner_key, {}).get(job_id)
            if cancel_ev is not None:
                cancel_ev.set()

    def is_lock_lost(self, job_id: str) -> bool:
        with self._lock:
            return job_id in self._lost_lock_jobs

    def _start_lock_heartbeat(self, owner_key: str, job_id: str, doc_key: str, ttl_ms: int):
        stop_event = threading.Event()
        lock_key = self._doc_lock_key(owner_key, doc_key)
        ttl_ms_safe = max(1000, int(ttl_ms))
        ttl_s = ttl_ms_safe / 1000.0
        base_interval_s = min(30.0, max(0.05, ttl_s / 3.0))

        def _renew_loop():
            last_renewed = time.monotonic()
            wait_s = base_interval_s
            while not stop_event.wait(timeout=wait_s):
                client = self._get_redis_client()
                if client is None:
                    break
                try:
                    if client.renew_lock(lock_key, token=job_id, ttl_ms=ttl_ms_safe):
                        last_renewed = time.monotonic()
                        wait_s = base_interval_s
                        continue
                    logger.error(
                        f"Lost distributed Redis lock ownership during processing for doc {doc_key} (job {job_id})"
                    )
                    self._mark_lock_lost(owner_key, job_id)
                    break
                except RedisCoordinationError as exc:
                    elapsed = time.monotonic() - last_renewed
                    if elapsed >= ttl_s:
                        logger.error(
                            f"Redis lock heartbeat failed past TTL ({ttl_s:.1f}s) for doc {doc_key} (job {job_id}): {exc}"
                        )
                        self._mark_lock_lost(owner_key, job_id)
                        break
                    logger.warning(f"Transient Redis lock renewal error for doc {doc_key}: {exc}")
                    wait_s = min(base_interval_s, max(0.05, (ttl_s - elapsed) / 3.0))

        thread = threading.Thread(
            target=_renew_loop,
            name=f"redis-lock-hb-{doc_key[:12]}",
            daemon=True,
        )
        with self._lock:
            if job_id not in self._active_jobs.get(owner_key, {}):
                stop_event.set()
                return
            self._heartbeats[job_id] = (stop_event, thread)
        thread.start()

    def _stop_lock_heartbeat(self, job_id: str):
        with self._lock:
            entry = self._heartbeats.pop(job_id, None)
        if entry is not None:
            stop_event, thread = entry
            stop_event.set()
            if thread.is_alive() and thread is not threading.current_thread():
                thread.join(timeout=2.0)

    def _rollback_local_job(self, owner_key: str, job_id: str, doc_key: str):
        self._stop_lock_heartbeat(job_id)
        with self._lock:
            self._lost_lock_jobs.discard(job_id)
            jobs = self._active_jobs.get(owner_key)
            if jobs and job_id in jobs:
                del jobs[job_id]
                if not jobs:
                    del self._active_jobs[owner_key]
            if self._active_documents.get(doc_key) == job_id:
                del self._active_documents[doc_key]
            self._idle_cond.notify_all()

    def is_cancelled(
        self,
        owner_id: str,
        cancel_event: threading.Event,
        document_id: str = None,
        strict_redis: bool = False,
    ) -> bool:
        owner_key = str(owner_id)
        with self._lock:
            if cancel_event.is_set() or (owner_key in self._blocked_owners):
                return True
        redis_client = self._get_redis_client()
        if redis_client is not None:
            try:
                keys = [self._owner_blocked_key(owner_key)]
                if document_id:
                    keys.append(self._doc_deleted_key(str(document_id)))
                if redis_client.exists_any(*keys):
                    return True
            except RedisCoordinationError:
                if strict_redis:
                    raise
        return False

    def finish_job(self, owner_id: str, job_id: str, document_id: str = None):
        owner_key = str(owner_id)
        released_doc = str(document_id) if document_id is not None else None
        self._stop_lock_heartbeat(job_id)
        with self._lock:
            self._lost_lock_jobs.discard(job_id)
            jobs = self._active_jobs.get(owner_key)
            if jobs and job_id in jobs:
                del jobs[job_id]
                if not jobs:
                    del self._active_jobs[owner_key]
            if released_doc is not None:
                if self._active_documents.get(released_doc) == job_id:
                    del self._active_documents[released_doc]
            else:
                for d_key, active_jid in list(self._active_documents.items()):
                    if active_jid == job_id:
                        del self._active_documents[d_key]
                        released_doc = d_key
            self._idle_cond.notify_all()

        if released_doc is not None:
            with self._lock:
                self._active_stages.pop(released_doc, None)
            redis_client = self._get_redis_client()
            if redis_client is not None:
                try:
                    redis_client.release_lock(self._doc_lock_key(owner_key, released_doc), token=job_id)
                except RedisCoordinationError as exc:
                    logger.warning(f"Failed to release Redis lock for doc {released_doc}: {exc}")

    def commit_indexed_chunks(
        self,
        owner_id: str,
        document_id: str,
        cancel_event: threading.Event,
        chunks: list[dict],
        embeddings: list[list[float]],
        target_collection: str | None = None,
        skip_bm25_update: bool = False,
        job_id: str | None = None,
        workspace_id: str | None = None,
    ) -> tuple[bool, str]:
        """Atomically verify lock ownership and owner/doc tombstones before writing Qdrant & BM25."""
        with self._commit_lock:
            if job_id and self.is_lock_lost(job_id):
                raise RedisCoordinationError("Document processing lock lost before vector commit")
            redis_client = self._get_redis_client()
            if redis_client is not None and job_id:
                still_owned = redis_client.renew_lock(
                    self._doc_lock_key(str(owner_id), str(document_id)),
                    token=job_id,
                    ttl_ms=self._get_lock_ttl_ms(),
                )
                if not still_owned:
                    self._mark_lock_lost(str(owner_id), job_id)
                    raise RedisCoordinationError("Document processing lock lost before vector commit")
            if self.is_cancelled(owner_id, cancel_event, document_id=document_id, strict_redis=True):
                return False, ""
            active_store = (
                VectorStore(settings=get_settings(), collection_name=target_collection)
                if target_collection
                else vector_store
            )
            resolved = active_store.ensure_collection()
            resolved_collection = resolved if isinstance(resolved, str) and resolved else active_store.collection_name
            if chunks and embeddings:
                active_store.add_chunks(
                    document_id=document_id,
                    owner_id=owner_id,
                    chunks=chunks,
                    embeddings=embeddings,
                    replace_existing=True,
                    workspace_id=workspace_id,
                )
                if not skip_bm25_update and not target_collection:
                    bm25_service.index_document(
                        document_id,
                        chunks,
                        owner_id=owner_id,
                        workspace_id=workspace_id,
                    )
            else:
                active_store.delete_document(document_id)
                if not skip_bm25_update and not target_collection:
                    bm25_service.remove_document(document_id)
            return True, resolved_collection or active_store.collection_name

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


def _validate_resolved_signature(safe_file_path: str, file_type_val: str, document_id: str, label: str = "upload"):
    try:
        sig_ok, sig_err = validate_file_signature(safe_file_path, file_type_val)
    except ValueError as sig_val_err:
        sig_ok, sig_err = False, str(sig_val_err)
    if not sig_ok:
        logger.warning(f"Rejected unsafe or spoofed {label} signature for doc {document_id}: {sig_err}")
        return JSONResponse(
            status_code=400,
            content=ProcessDocumentResponse(
                success=False,
                document_id=document_id,
                error="Invalid or unsupported file content",
            ).model_dump(),
        )
    return None


async def _check_abort_processing(
    http_request: Request,
    owner_id: str,
    cancel_event: threading.Event,
    document_id: str,
    job_id: str | None = None,
):
    if job_id and ingestion_coordinator.is_lock_lost(job_id):
        return JSONResponse(
            status_code=503,
            content=ProcessDocumentResponse(
                success=False,
                document_id=document_id,
                error="Distributed processing lock lost before completion; retry shortly",
            ).model_dump(),
        )
    if ingestion_coordinator.is_cancelled(owner_id, cancel_event, document_id=document_id):
        return ProcessDocumentResponse(
            success=False,
            document_id=document_id,
            error="Processing cancelled because document or owner account is being deleted",
        )
    if http_request is not None and await http_request.is_disconnected():
        logger.info(f"Aborted document processing for {document_id} because caller disconnected")
        return JSONResponse(
            status_code=499,
            content=ProcessDocumentResponse(
                success=False,
                document_id=document_id,
                error="Processing cancelled because client disconnected",
            ).model_dump(),
        )
    return None


@router.post("", response_model=ProcessDocumentResponse)
async def process_document(request: ProcessDocumentRequest, http_request: Request):
    """Process an uploaded document: extract text, OCR if needed, chunk, classify, embed, store."""
    start_time = time.time()
    job_id = str(uuid.uuid4())
    cancel_event, rejection_reason = ingestion_coordinator.try_begin_document_job(
        request.owner_id,
        job_id,
        request.document_id,
    )
    if cancel_event is None:
        if rejection_reason == "coordination_unavailable":
            return JSONResponse(
                status_code=503,
                content=ProcessDocumentResponse(
                    success=False,
                    document_id=request.document_id,
                    error="Distributed ingestion coordination unavailable; retry shortly",
                ).model_dump(),
            )
        if rejection_reason == "document_active":
            logger.info(f"Rejected overlapping /process call for active document {request.document_id}")
            return JSONResponse(
                status_code=409,
                content=ProcessDocumentResponse(
                    success=False,
                    document_id=request.document_id,
                    error="Document processing is already in progress; retry shortly",
                ).model_dump(),
            )
        if rejection_reason == "document_deleted":
            return JSONResponse(
                status_code=409,
                content=ProcessDocumentResponse(
                    success=False,
                    document_id=request.document_id,
                    error="Document has been deleted",
                ).model_dump(),
            )
        logger.info(f"Rejected processing for deleted/deleting owner {request.owner_id} (doc {request.document_id})")
        return ProcessDocumentResponse(
            success=False,
            document_id=request.document_id,
            error="Owner account has been deleted or is being deleted",
        )

    temp_file_path = None
    try:
        # Step 0: Resolve local or S3 source safely and verify file signatures
        file_type_val = request.file_type.value if hasattr(request.file_type, 'value') else request.file_type
        if request.storage_provider == "s3":
            try:
                temp_file_path = await asyncio.to_thread(
                    s3_storage_service.download_to_temp_file,
                    request.storage_key,
                    file_type_val,
                    bucket=request.storage_bucket,
                )
            except S3StorageError as s3_err:
                logger.warning(f"S3 retrieval failed for doc {request.document_id}: {s3_err}")
                return JSONResponse(
                    status_code=s3_err.status_code,
                    content=ProcessDocumentResponse(
                        success=False,
                        document_id=request.document_id,
                        error=str(s3_err),
                    ).model_dump(),
                )
            except ValueError as key_err:
                logger.warning(f"Rejected invalid S3 key for doc {request.document_id}: {key_err}")
                return JSONResponse(
                    status_code=400,
                    content=ProcessDocumentResponse(
                        success=False,
                        document_id=request.document_id,
                        error="Invalid storage key",
                    ).model_dump(),
                )
            safe_file_path = temp_file_path
            sig_rejection = _validate_resolved_signature(safe_file_path, file_type_val, request.document_id, label="S3 upload")
            if sig_rejection is not None:
                return sig_rejection
        else:
            try:
                upload_root = os.environ.get("UPLOAD_DIR") or get_settings().UPLOAD_DIR
                safe_file_path = resolve_safe_upload_path(request.file_path, upload_root)
            except ValueError as path_err:
                logger.warning(f"Rejected invalid file_path for doc {request.document_id}: {path_err}")
                return JSONResponse(
                    status_code=400,
                    content=ProcessDocumentResponse(
                        success=False,
                        document_id=request.document_id,
                        error="Invalid file path",
                    ).model_dump(),
                )

            if os.path.exists(safe_file_path):
                sig_rejection = _validate_resolved_signature(safe_file_path, file_type_val, request.document_id, label="upload")
                if sig_rejection is not None:
                    return sig_rejection

        # Step 1: Extract text
        ingestion_coordinator.set_stage(request.document_id, "extracting")
        try:
            extraction_result = await asyncio.to_thread(
                text_extractor.extract,
                safe_file_path,
                file_type_val
            )
        except ValueError as val_err:
            logger.warning(f"Terminal extraction rejection for doc {request.document_id}: {val_err}")
            return JSONResponse(
                status_code=400,
                content=ProcessDocumentResponse(
                    success=False,
                    document_id=request.document_id,
                    error=str(val_err),
                ).model_dump(),
            )

        abort_resp = await _check_abort_processing(http_request, request.owner_id, cancel_event, request.document_id, job_id=job_id)
        if abort_resp is not None:
            return abort_resp
        
        # Step 2: OCR for scanned pages
        confidence_scores = []
        if extraction_result.get('needs_ocr_pages') and ocr_service.is_available():
            for page_num in extraction_result['needs_ocr_pages']:
                abort_resp = await _check_abort_processing(http_request, request.owner_id, cancel_event, request.document_id, job_id=job_id)
                if abort_resp is not None:
                    return abort_resp
                try:
                    # Load page image bytes (directly for image uploads, via PyMuPDF for PDF pages)
                    file_ext = str(file_type_val).lower()
                    if file_ext in ['png', 'jpg', 'jpeg']:
                        with open(safe_file_path, 'rb') as f:
                            img_bytes = f.read()
                    else:
                        img_bytes = await asyncio.to_thread(
                            text_extractor.get_pdf_page_as_image,
                            safe_file_path,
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
        ingestion_coordinator.set_stage(request.document_id, "processing")
        cleaned_text = clean_text(extraction_result['text'])
        
        # Step 4: Chunk document
        chunks = chunking_service.chunk_document(cleaned_text, extraction_result.get('pages'))
        
        abort_resp = await _check_abort_processing(http_request, request.owner_id, cancel_event, request.document_id, job_id=job_id)
        if abort_resp is not None:
            return abort_resp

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
            if request.revision_number is not None:
                c_meta['revision_number'] = int(request.revision_number)
            if ocr_warning:
                c_meta['ocr_quality_warning'] = True
            if ocr_conf is not None:
                c_meta['ocr_confidence'] = ocr_conf

        abort_resp = await _check_abort_processing(http_request, request.owner_id, cancel_event, request.document_id, job_id=job_id)
        if abort_resp is not None:
            return abort_resp

        # Step 7: Generate embeddings
        ingestion_coordinator.set_stage(request.document_id, "embedding")
        chunk_texts = [c['text'] for c in chunks]
        embeddings = await asyncio.to_thread(embedding_service.generate_batch, chunk_texts) if chunk_texts else []
        
        abort_resp = await _check_abort_processing(http_request, request.owner_id, cancel_event, request.document_id, job_id=job_id)
        if abort_resp is not None:
            return abort_resp

        # Step 8 & 9: Atomically store in Qdrant and BM25 only if lock & tombstones are valid
        ingestion_coordinator.set_stage(request.document_id, "indexing")
        try:
            commit_outcome = ingestion_coordinator.commit_indexed_chunks(
                owner_id=request.owner_id,
                document_id=request.document_id,
                cancel_event=cancel_event,
                chunks=chunks,
                embeddings=embeddings,
                target_collection=request.target_collection,
                skip_bm25_update=request.skip_bm25_update,
                job_id=job_id,
                workspace_id=request.workspace_id,
            )
        except RedisCoordinationError as lock_err:
            logger.warning(f"Aborted vector commit for document {request.document_id} due to Redis coordination loss: {lock_err}")
            return JSONResponse(
                status_code=503,
                content=ProcessDocumentResponse(
                    success=False,
                    document_id=request.document_id,
                    error="Distributed ingestion coordination unavailable or lock lost; retry shortly",
                ).model_dump(),
            )
        except VectorVersionMismatchError as ver_err:
            logger.warning(f"Rejected incompatible vector commit for document {request.document_id}: {ver_err}")
            return JSONResponse(
                status_code=409,
                content=ProcessDocumentResponse(
                    success=False,
                    document_id=request.document_id,
                    error=str(ver_err),
                ).model_dump(),
            )

        if isinstance(commit_outcome, tuple):
            committed, resolved_collection = commit_outcome
        else:
            committed = bool(commit_outcome)
            resolved_collection = request.target_collection or vector_store.versioned_collection_name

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
            embedding_model=embedding_service.model_name,
            embedding_dimensions=embedding_service.dimensions,
            index_version=request.index_version or embedding_service.index_version,
            indexed_collection=resolved_collection,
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
        if temp_file_path:
            _remove_file_quietly(temp_file_path)
        ingestion_coordinator.finish_job(request.owner_id, job_id, request.document_id)

@router.get("/stage/{document_id}")
async def get_processing_stage(
    document_id: str = Path(..., min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]{1,64}$")
):
    """Return current in-flight processing stage for a document (or None if idle)."""
    return {
        "document_id": document_id,
        "stage": ingestion_coordinator.get_stage(document_id),
    }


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

@router.get("/collections/status")
async def get_collections_status():
    """Inspect active alias, versioned collections, configured model, and OCR settings."""
    try:
        return {"success": True, **vector_store.get_migration_inventory()}
    except Exception as e:
        logger.error(f"Failed to read Qdrant collection status: {e}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content={"success": False, "error": "Unable to inspect vector collections right now."},
        )


@router.post("/collections/prepare")
async def prepare_target_collection(request: PrepareCollectionRequest):
    """Create the versioned green collection and payload indexes without switching active aliases."""
    try:
        target = request.target_collection or vector_store.versioned_collection_name
        green_store = VectorStore(settings=get_settings(), collection_name=target)
        created_name = green_store.ensure_collection(use_versioned_alias=False)
        info = green_store.get_collection_info()
        return {
            "success": True,
            "target_collection": created_name or target,
            "index_version": green_store.current_index_version,
            "embedding_model": embedding_service.model_name,
            "embedding_dimensions": embedding_service.dimensions,
            "info": info,
        }
    except Exception as e:
        logger.error(f"Failed to prepare versioned collection: {e}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content={"success": False, "error": "Unable to prepare target collection right now."},
        )


@router.get("/collections/{collection_name}/verify")
async def verify_target_collection(
    collection_name: str = Path(..., min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.-]{1,128}$")
):
    """Verify target collection health, point count, and payload indexes before alias switch."""
    try:
        scoped = VectorStore(settings=get_settings(), collection_name=collection_name)
        info = scoped.get_collection_info()
        if info.get("status") == "not_found":
            return JSONResponse(
                status_code=404,
                content={"success": False, "collection": collection_name, "error": "Collection not found"},
            )
        inv = scoped.get_migration_inventory()
        col_detail = next((c for c in inv.get("collections", []) if c.get("name") == collection_name), {})
        return {
            "success": True,
            "collection": collection_name,
            "info": info,
            "detail": col_detail,
        }
    except Exception as e:
        logger.error(f"Failed to verify collection {collection_name}: {e}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content={"success": False, "error": "Unable to verify target collection right now."},
        )


@router.post("/collections/switch-alias")
async def switch_collection_alias(request: SwitchAliasRequest):
    """Atomically switch the active collection alias to a verified versioned collection."""
    try:
        result = vector_store.switch_collection_alias(
            target_collection=request.target_collection,
            alias_name=request.alias_name,
            drop_legacy_collection=request.drop_legacy_collection,
        )
        bm25_stats = None
        if request.rebuild_bm25 and not bm25_service.uses_qdrant_source():
            all_chunks = vector_store.get_all_chunks_by_document()
            bm25_stats = bm25_service.rebuild_from_documents(all_chunks)
        return {"success": True, **result, "bm25": bm25_stats}
    except ValueError as val_err:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": str(val_err)},
        )
    except Exception as e:
        logger.error(f"Failed to switch collection alias: {e}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content={"success": False, "error": "Unable to switch vector collection alias right now."},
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


@router.post("/backfill-workspace")
async def backfill_workspace_payloads(request: BackfillWorkspaceRequest):
    """Paginated, idempotent Qdrant workspace_id backfill + in-memory BM25 sync without re-embedding."""
    try:
        results = []
        any_conflict = False
        all_complete = True
        need_bm25_sync = (not request.dry_run) and (not bm25_service.uses_qdrant_source())

        for item in request.mappings:
            qdrant_res = await asyncio.to_thread(
                vector_store.backfill_workspace_for_owner,
                item.owner_id,
                item.workspace_id,
                dry_run=request.dry_run,
            )
            bm25_res = None
            if qdrant_res.get("conflict"):
                any_conflict = True
                all_complete = False
            else:
                if need_bm25_sync:
                    bm25_res = bm25_service.backfill_workspace(
                        item.owner_id,
                        item.workspace_id,
                        rebuild=False,
                    )
                    if bm25_res.get("conflict"):
                        any_conflict = True
                        all_complete = False
                if not qdrant_res.get("complete"):
                    all_complete = False

            results.append({
                **qdrant_res,
                **({"bm25": bm25_res} if bm25_res is not None else {}),
            })

        if need_bm25_sync and request.rebuild_bm25 and not any_conflict:
            bm25_service._rebuild_index()

        status_code = 409 if any_conflict else 200
        return JSONResponse(
            status_code=status_code,
            content={
                "success": not any_conflict,
                "dry_run": bool(request.dry_run),
                "complete": bool(all_complete),
                "results": results,
            },
        )
    except Exception as e:
        logger.error(f"Workspace backfill failed: {e}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content={"success": False, "error": "Unable to backfill workspace metadata right now."},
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

