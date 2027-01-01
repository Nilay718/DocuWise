from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from config import get_settings
from models.schemas import SearchRequest, SearchResponse, SearchResult
from services.ai_provider import extract_provider_error_details
from services.embedding_service import EmbeddingService
from services.vector_store import VectorStore
from services.bm25_service import BM25Service
from services.reranker_service import RerankerService
from utils.logger import get_logger
from utils.internal_auth import verify_internal_api_key
from utils.rrf import reciprocal_rank_fusion
import asyncio
import re
import time

router = APIRouter(
    prefix="/search",
    tags=["search"],
    dependencies=[Depends(verify_internal_api_key)]
)
logger = get_logger(__name__)
CANDIDATE_POOL_FLOOR = 100

embedding_service = EmbeddingService()
vector_store = VectorStore()
bm25_service = BM25Service.get_instance()
reranker_service = RerankerService()


def _classify_pure_identifier_query(query: str) -> tuple[bool, list[str]]:
    """
    Detect queries composed exclusively of code/handle/identifier tokens.
    Returns (is_pure_identifier_query, identifier_tokens).
    """
    identifier_tokens = bm25_service.extract_query_identifiers(query)
    if not identifier_tokens:
        return False, []
    query_tokens = bm25_service._tokenize(query)
    id_components = set(identifier_tokens)
    for id_tok in identifier_tokens:
        for part in re.split(r"[-/.]", id_tok):
            if part:
                id_components.add(part)
    meaningful_non_id = [t for t in query_tokens if t not in id_components]
    return len(meaningful_non_id) == 0, identifier_tokens


def _has_strict_code_identifier(identifier_tokens: list[str]) -> bool:
    """Return True when identifier_tokens contains explicit code/slash/digit identifiers."""
    return any('/' in tok or any(ch.isdigit() for ch in tok) for tok in identifier_tokens)

@router.post("", response_model=SearchResponse)
async def search(request: SearchRequest):
    """Search documents using keyword, semantic, or hybrid search."""
    start_time = time.time()
    settings = get_settings()
    
    try:
        normalized_query = re.sub(r"\s+", " ", request.query).strip()
        if not normalized_query or not re.search(r"[A-Za-z0-9\u0900-\u097F]", normalized_query):
            search_type_val = request.search_type.value if hasattr(request.search_type, 'value') else str(request.search_type)
            return SearchResponse(
                success=True,
                results=[],
                total=0,
                query=request.query,
                search_type=search_type_val,
                search_time_ms=int((time.time() - start_time) * 1000),
            )

        with bm25_service.request_scope():
            results = []
            page = max(1, request.page or 1)
            limit = max(1, request.limit or 10)
            effective_top_k = max(request.top_k or 20, page * limit)
            # Keep retrieval pool consistent across early pages (<=100) so totals/RRF stay stable
            candidate_top_k = max(CANDIDATE_POOL_FLOOR, effective_top_k)
            score_threshold = settings.SEMANTIC_SCORE_THRESHOLD

            effective_query, _ = bm25_service.resolve_query_spelling(
                normalized_query,
                request.allowed_document_ids,
                owner_id=request.owner_id,
                workspace_id=request.workspace_id,
                workspace_strict=request.workspace_strict,
            )

            if request.search_type == 'keyword':
                # BM25 only
                results = bm25_service.search(
                    query=effective_query,
                    allowed_document_ids=request.allowed_document_ids,
                    owner_id=request.owner_id,
                    top_k=candidate_top_k,
                    workspace_id=request.workspace_id,
                    workspace_strict=request.workspace_strict,
                )
                for r in results:
                    r['relevance_score'] = r.get('score', 0)

            elif request.search_type == 'semantic':
                # Dense vector search only (with calibrated similarity floor)
                is_pure_id, id_tokens = _classify_pure_identifier_query(effective_query)
                require_id_match = is_pure_id or _has_strict_code_identifier(id_tokens)
                fetch_k = max(candidate_top_k * 3, 60) if require_id_match else candidate_top_k
                query_embedding = await asyncio.to_thread(embedding_service.generate_embedding, effective_query)
                results = await asyncio.to_thread(
                    vector_store.search,
                    query_embedding=query_embedding,
                    allowed_document_ids=request.allowed_document_ids,
                    owner_id=request.owner_id,
                    top_k=fetch_k,
                    score_threshold=score_threshold,
                    workspace_id=request.workspace_id,
                    workspace_strict=request.workspace_strict,
                )
                if require_id_match:
                    results = [
                        r for r in results
                        if any(itok in set(bm25_service._tokenize(r.get('text', ''))) for itok in id_tokens)
                    ][:candidate_top_k]
                for r in results:
                    r['relevance_score'] = r.pop('score', 0)

            elif request.search_type == 'hybrid':
                # BM25 + Semantic + RRF
                hybrid_top_k = candidate_top_k
                bm25_results = bm25_service.search(
                    query=effective_query,
                    allowed_document_ids=request.allowed_document_ids,
                    owner_id=request.owner_id,
                    top_k=hybrid_top_k,
                    workspace_id=request.workspace_id,
                    workspace_strict=request.workspace_strict,
                )

                query_embedding = await asyncio.to_thread(embedding_service.generate_embedding, effective_query)
                semantic_results = await asyncio.to_thread(
                    vector_store.search,
                    query_embedding=query_embedding,
                    allowed_document_ids=request.allowed_document_ids,
                    owner_id=request.owner_id,
                    top_k=hybrid_top_k,
                    score_threshold=score_threshold,
                    workspace_id=request.workspace_id,
                    workspace_strict=request.workspace_strict,
                )

                # Prevent flooding exact-code/identifier queries with unrelated semantic tail matches
                is_pure_identifier_query, identifier_tokens = _classify_pure_identifier_query(effective_query)

                if identifier_tokens and bm25_results:
                    bm25_keys = {f"{r['document_id']}_{r.get('chunk_index', 0)}" for r in bm25_results}
                    filtered_semantic = [
                        r for r in semantic_results
                        if f"{r['document_id']}_{r.get('chunk_index', 0)}" in bm25_keys
                    ]
                    results = reciprocal_rank_fusion([bm25_results, filtered_semantic])
                elif (
                    is_pure_identifier_query
                    or _has_strict_code_identifier(identifier_tokens)
                ) and not bm25_results:
                    results = []
                else:
                    results = reciprocal_rank_fusion([bm25_results, semantic_results])

            # Rerank top candidates for semantic/hybrid only (never overwrite keyword BM25 order)
            if request.search_type != 'keyword' and results and len(results) > 3:
                top_candidates = results[:15]  # Rerank top 15
                reranked = await asyncio.to_thread(
                    reranker_service.rerank,
                    query=effective_query,
                    candidates=top_candidates,
                    top_n=len(top_candidates)
                )
                results = reranked + results[len(top_candidates):]  # Append remaining
        
        # Paginate
        start = (page - 1) * limit
        paginated = results[start:start + limit]
        
        # Convert to response model
        search_results = []
        for r in paginated:
            search_results.append(SearchResult(
                document_id=r.get('document_id', ''),
                document_title=r.get('document_title', ''),
                chunk_text=r.get('text', ''),
                page_number=r.get('page_number'),
                relevance_score=r.get('relevance_score', r.get('score', 0)),
                file_type=r.get('file_type', ''),
                ocr_quality_warning=r.get('metadata', {}).get('ocr_quality_warning', False)
            ))
        
        search_type_val = request.search_type.value if hasattr(request.search_type, 'value') else str(request.search_type)
        elapsed_ms = int((time.time() - start_time) * 1000)
        logger.info(
            "Search completed",
            extra={
                "search_type": search_type_val,
                "result_count": len(results),
                "returned_count": len(search_results),
                "search_time_ms": elapsed_ms,
                "scoped_doc_count": len(request.allowed_document_ids) if request.allowed_document_ids is not None else None,
            },
        )
        return SearchResponse(
            success=True,
            results=search_results,
            total=len(results),
            query=request.query,
            search_type=search_type_val,
            search_time_ms=elapsed_ms
        )
    except Exception as e:
        error_code, status_code, retryable, retry_after, safe_msg = extract_provider_error_details(e)
        logger.error(f"Search failed ({error_code}): {e}", exc_info=True)
        headers = {"Retry-After": str(int(retry_after))} if retry_after else None
        return JSONResponse(
            status_code=status_code if status_code in (429, 502, 503, 504) else 500,
            headers=headers,
            content=SearchResponse(
                success=False,
                results=[],
                total=0,
                query=request.query,
                error=safe_msg if status_code in (429, 502, 503, 504) else "Unable to complete search right now. Please try again.",
                error_code=error_code,
                retryable=retryable,
            ).model_dump(),
        )
