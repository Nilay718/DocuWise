from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from models.schemas import (
    ChatRequest, ChatResponse, Source,
    SummarizeRequest, SummarizeResponse
)
from services.rag_service import RAGService
from services.summarization_service import SummarizationService
from config import get_settings
from utils.logger import get_logger
from utils.internal_auth import verify_internal_api_key

router = APIRouter(
    prefix="/chat",
    tags=["chat"],
    dependencies=[Depends(verify_internal_api_key)]
)
logger = get_logger(__name__)

rag_service = RAGService()
summarization_service = SummarizationService()

@router.post("", response_model=ChatResponse)
async def chat(request: ChatRequest):
    """Answer a question using RAG."""
    try:
        catalog_payload = (
            [item.model_dump() for item in request.document_catalog]
            if request.document_catalog else None
        )
        time_ctx_payload = (
            request.time_context.model_dump()
            if request.time_context else None
        )
        with rag_service.bm25_service.request_scope():
            result = await rag_service.answer(
                question=request.question,
                allowed_document_ids=request.allowed_document_ids,
                owner_id=request.owner_id,
                chat_history=request.chat_history,
                pending_clarification=request.pending_clarification,
                document_catalog=catalog_payload,
                time_context=time_ctx_payload,
                workspace_id=request.workspace_id,
                workspace_strict=request.workspace_strict,
            )

        if result.get('error_code') or result.get('error'):
            status_code = int(result.get('error_status') or 503)
            safe_error = result.get('error') or "Unable to process your question right now. Please try again."
            headers = {}
            if result.get('retry_after'):
                headers["Retry-After"] = str(int(result['retry_after']))
            return JSONResponse(
                status_code=status_code,
                headers=headers or None,
                content=ChatResponse(
                    success=False,
                    answer="",
                    sources=[],
                    has_sufficient_context=False,
                    response_time_ms=result.get('response_time_ms', 0),
                    error=safe_error,
                    error_code=result.get('error_code') or "AI_PROCESSING_ERROR",
                    retryable=bool(result.get('retryable', True)),
                ).model_dump(),
            )
        
        sources = [Source(**s) for s in result.get('sources', [])]
        
        return ChatResponse(
            success=True,
            answer=result['answer'],
            sources=sources,
            has_sufficient_context=result.get('has_sufficient_context', False),
            needs_clarification=result.get('needs_clarification', False),
            clarification_candidates=result.get('clarification_candidates', []),
            pending_clarification=result.get('pending_clarification'),
            token_count=result.get('token_count'),
            response_time_ms=result.get('response_time_ms', 0)
        )
    except Exception as e:
        logger.error(f"Chat failed: {e}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content=ChatResponse(
                success=False,
                answer="",
                sources=[],
                has_sufficient_context=False,
                error="Unable to process your question right now. Please try again.",
                error_code="AI_PROCESSING_ERROR",
                retryable=True,
            ).model_dump(),
        )

@router.post("/summarize", response_model=SummarizeResponse)
async def summarize(request: SummarizeRequest):
    """Summarize a document."""
    settings = get_settings()
    provider_name = (getattr(settings, "AI_PROVIDER", None) or "gemini").strip().lower()
    if provider_name == "gemini":
        model_name = getattr(settings, "GEMINI_MODEL", None)
    elif provider_name == "groq":
        model_name = getattr(settings, "GROQ_MODEL", None)
    elif provider_name == "ollama":
        model_name = getattr(settings, "OLLAMA_MODEL", None)
    else:
        model_name = None

    try:
        summary_result = await summarization_service.summarize(
            text=request.text,
            max_length=request.max_length or 500,
            title=request.title,
            ocr_confidence=request.ocr_confidence,
            ocr_quality_warning=request.ocr_quality_warning
        )
        if summary_result.get('success') is False:
            status_code = int(summary_result.get('error_status') or 503)
            headers = {}
            if summary_result.get('retry_after'):
                headers["Retry-After"] = str(int(summary_result['retry_after']))
            return JSONResponse(
                status_code=status_code,
                headers=headers or None,
                content=SummarizeResponse(
                    success=False,
                    summary='',
                    key_points=[],
                    model=model_name,
                    provider=provider_name,
                    error=summary_result.get('safe_error') or "Unable to summarize document right now. Please try again.",
                    error_code=summary_result.get('error_code') or "AI_SUMMARIZATION_FAILED",
                    retryable=bool(summary_result.get('retryable', True)),
                ).model_dump(),
            )
        
        key_points = await summarization_service.extract_key_points(
            text=request.text,
            title=request.title,
            ocr_quality_warning=request.ocr_quality_warning
        )
        
        return SummarizeResponse(
            success=True,
            summary=summary_result.get('summary', ''),
            key_points=key_points,
            model=model_name,
            provider=provider_name,
            token_count=summary_result.get('token_count'),
        )
    except Exception as e:
        logger.error(f"Summarize failed: {e}", exc_info=True)
        return JSONResponse(
            status_code=500,
            content=SummarizeResponse(
                success=False,
                summary='',
                key_points=[],
                model=model_name,
                provider=provider_name,
                error="Unable to summarize document right now. Please try again."
            ).model_dump(),
        )
