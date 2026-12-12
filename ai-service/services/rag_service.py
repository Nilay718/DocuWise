from datetime import date, datetime, time as dt_time, timedelta, timezone, tzinfo
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from typing import List, Dict, Any
import math
import re
import time
import asyncio

from services.ai_provider import get_ai_provider
from services.embedding_service import EmbeddingService
from services.vector_store import VectorStore
from services.bm25_service import BM25Service
from services.reranker_service import RerankerService
from utils.rrf import reciprocal_rank_fusion
from config import get_settings
from utils.logger import get_logger

logger = get_logger(__name__)


def _nth_weekday_of_month(year: int, month: int, weekday: int, n: int) -> date:
    """Return the n-th weekday (n > 0) or last weekday (n == -1) of a calendar month."""
    if n > 0:
        first = date(year, month, 1)
        days_ahead = (weekday - first.weekday()) % 7
        return first + timedelta(days=days_ahead + 7 * (n - 1))
    next_first = date(year + (1 if month == 12 else 0), 1 if month == 12 else month + 1, 1)
    last_day = next_first - timedelta(days=1)
    days_back = (last_day.weekday() - weekday) % 7
    return last_day - timedelta(days=days_back)


class _RuleDSTZone(tzinfo):
    """Pure-Python per-timestamp DST tzinfo fallback when system tzdata is unavailable."""

    def __init__(
        self,
        key: str,
        std_minutes: int,
        dst_minutes: int,
        start_month: int,
        start_nth: int,
        start_hour: int,
        start_is_utc: bool,
        end_month: int,
        end_nth: int,
        end_hour: int,
        end_is_utc: bool,
    ):
        self.key = key
        self._std_td = timedelta(minutes=std_minutes)
        self._dst_td = timedelta(minutes=dst_minutes)
        self._start_month = start_month
        self._start_nth = start_nth
        self._start_hour = start_hour
        self._start_is_utc = start_is_utc
        self._end_month = end_month
        self._end_nth = end_nth
        self._end_hour = end_hour
        self._end_is_utc = end_is_utc

    def _bounds_utc(self, year: int) -> tuple[datetime, datetime]:
        s_day = _nth_weekday_of_month(year, self._start_month, 6, self._start_nth)
        s_dt = datetime.combine(s_day, dt_time(self._start_hour, 0))
        if not self._start_is_utc:
            s_dt -= self._std_td

        e_day = _nth_weekday_of_month(year, self._end_month, 6, self._end_nth)
        e_dt = datetime.combine(e_day, dt_time(self._end_hour, 0))
        if not self._end_is_utc:
            e_dt -= self._dst_td
        return s_dt, e_dt

    def _is_dst_utc(self, u_naive: datetime) -> bool:
        start_utc, end_utc = self._bounds_utc(u_naive.year)
        if start_utc <= end_utc:
            return start_utc <= u_naive < end_utc
        return u_naive < end_utc or u_naive >= start_utc

    def fromutc(self, dt: datetime) -> datetime:
        u_naive = dt.replace(tzinfo=None)
        in_dst = self._is_dst_utc(u_naive)
        offset = self._dst_td if in_dst else self._std_td
        fold = 1 if (not in_dst and self._is_dst_utc(u_naive - (self._dst_td - self._std_td))) else 0
        return (u_naive + offset).replace(tzinfo=self, fold=fold)

    def utcoffset(self, dt: datetime | None) -> timedelta:
        if dt is None:
            return self._std_td
        naive = dt.replace(tzinfo=None)
        in_std = self._is_dst_utc(naive - self._std_td)
        in_dst = self._is_dst_utc(naive - self._dst_td)
        if in_std and in_dst:
            return self._dst_td
        if not in_std and not in_dst:
            return self._std_td
        return self._std_td if getattr(dt, "fold", 0) == 1 else self._dst_td

    def dst(self, dt: datetime | None) -> timedelta:
        return self.utcoffset(dt) - self._std_td

    def tzname(self, dt: datetime | None) -> str:
        return self.key


_US_DST = (3, 2, 2, False, 11, 1, 2, False)
_EU_DST = (3, -1, 1, True, 10, -1, 1, True)
_AU_DST = (10, 1, 2, False, 4, 1, 3, False)

_FALLBACK_DST_ZONES: dict[str, _RuleDSTZone] = {
    "America/New_York": _RuleDSTZone("America/New_York", -300, -240, *_US_DST),
    "US/Eastern": _RuleDSTZone("US/Eastern", -300, -240, *_US_DST),
    "America/Toronto": _RuleDSTZone("America/Toronto", -300, -240, *_US_DST),
    "America/Detroit": _RuleDSTZone("America/Detroit", -300, -240, *_US_DST),
    "America/Chicago": _RuleDSTZone("America/Chicago", -360, -300, *_US_DST),
    "US/Central": _RuleDSTZone("US/Central", -360, -300, *_US_DST),
    "America/Denver": _RuleDSTZone("America/Denver", -420, -360, *_US_DST),
    "US/Mountain": _RuleDSTZone("US/Mountain", -420, -360, *_US_DST),
    "America/Los_Angeles": _RuleDSTZone("America/Los_Angeles", -480, -420, *_US_DST),
    "US/Pacific": _RuleDSTZone("US/Pacific", -480, -420, *_US_DST),
    "America/Vancouver": _RuleDSTZone("America/Vancouver", -480, -420, *_US_DST),
    "America/Anchorage": _RuleDSTZone("America/Anchorage", -540, -480, *_US_DST),
    "Europe/London": _RuleDSTZone("Europe/London", 0, 60, *_EU_DST),
    "Europe/Dublin": _RuleDSTZone("Europe/Dublin", 0, 60, *_EU_DST),
    "Europe/Lisbon": _RuleDSTZone("Europe/Lisbon", 0, 60, *_EU_DST),
    "Europe/Berlin": _RuleDSTZone("Europe/Berlin", 60, 120, *_EU_DST),
    "Europe/Paris": _RuleDSTZone("Europe/Paris", 60, 120, *_EU_DST),
    "Europe/Amsterdam": _RuleDSTZone("Europe/Amsterdam", 60, 120, *_EU_DST),
    "Europe/Brussels": _RuleDSTZone("Europe/Brussels", 60, 120, *_EU_DST),
    "Europe/Madrid": _RuleDSTZone("Europe/Madrid", 60, 120, *_EU_DST),
    "Europe/Rome": _RuleDSTZone("Europe/Rome", 60, 120, *_EU_DST),
    "Europe/Zurich": _RuleDSTZone("Europe/Zurich", 60, 120, *_EU_DST),
    "Europe/Athens": _RuleDSTZone("Europe/Athens", 120, 180, *_EU_DST),
    "Europe/Bucharest": _RuleDSTZone("Europe/Bucharest", 120, 180, *_EU_DST),
    "Australia/Sydney": _RuleDSTZone("Australia/Sydney", 600, 660, *_AU_DST),
    "Australia/Melbourne": _RuleDSTZone("Australia/Melbourne", 600, 660, *_AU_DST),
}

_FALLBACK_FIXED_MINUTES: dict[str, int] = {
    "UTC": 0, "Etc/UTC": 0, "GMT": 0, "Etc/GMT": 0,
    "Asia/Kolkata": 330, "Asia/Calcutta": 330, "Asia/Colombo": 330,
    "Asia/Kathmandu": 345, "Asia/Dhaka": 360, "Asia/Karachi": 300,
    "Asia/Dubai": 240, "Asia/Riyadh": 180, "Asia/Singapore": 480,
    "Asia/Shanghai": 480, "Asia/Hong_Kong": 480, "Asia/Taipei": 480,
    "Asia/Tokyo": 540, "Asia/Seoul": 540, "Asia/Bangkok": 420,
    "Asia/Jakarta": 420, "America/Phoenix": -420, "America/Sao_Paulo": -180,
    "Africa/Johannesburg": 120, "Pacific/Honolulu": -600,
}


class RAGService:
    """Retrieval-Augmented Generation service for document Q&A.
    
    Pipeline:
    1. Resolve pending clarification or contextualize follow-up queries using history
    2. Retrieve top-K relevant chunks (permission-filtered, with near-match clarification check)
    3. Rerank using cross-encoder
    4. Build context from top chunks
    5. Generate grounded answer, ambiguity clarification, or abstention with verified citations
    """

    _AFFIRMATIVE_REPLIES = {
        "yes", "yeah", "yep", "yup", "sure", "ok", "okay", "correct", "right",
        "exact", "exactly", "confirm", "confirmed", "yes please", "that one",
        "that's the one", "thats the one", "this one", "it is", "haan", "ha"
    }
    _NEGATIVE_REPLIES = {
        "no", "nope", "nah", "not that", "not that one", "neither", "none",
        "none of them", "cancel", "nevermind", "never mind", "wrong", "nahi"
    }
    _ANAPHOR_RE = re.compile(
        r"\b(it|its|they|their|them|that|those|this|these|there|same|above|former|latter)\b",
        flags=re.IGNORECASE,
    )
    _FOLLOWUP_START_RE = re.compile(
        r"^(what about|how about|and what|and when|and where|tell me more|more details|when was|where is|why was|who is it|elaborate|explain more)\b",
        flags=re.IGNORECASE,
    )
    _MULTI_DOC_SUMMARY_RE = re.compile(
        r"\b(summarize|summarise|summary|overview|compare|consolidate|synthesize)\b.*\b(all|every|multiple|these|those|my|documents?|files?|pdfs?|certificates?|records?|exams?|examinations?|ids?)\b"
        r"|\bacross\s+(?:all\s+)?(?:my\s+|the\s+)?(?:uploaded\s+)?(?:documents?|files?)\b"
        r"|\b(summarize|summarise)\s+all\b",
        flags=re.IGNORECASE,
    )
    _DISCOVERY_QUERY_RE = re.compile(
        r"\b(do i have|have i uploaded|is there any|are there any|which documents?|what documents?|which files?|what files?|list all|show all|find all|all my|any uploaded)\b",
        flags=re.IGNORECASE,
    )
    _CATEGORY_NOUN_RE = re.compile(
        r"\b(documents?|files?|pdfs?|ids?|id cards?|identity documents?|certificates?|records?|exams?|examinations?)\b",
        flags=re.IGNORECASE,
    )
    _UPLOAD_DATE_QUERY_RE = re.compile(
        r"\b(?:did\s+(?:i|we|you)|have\s+(?:i|we|you)|has\s+\w+|were|was)\s+(?:ever\s+)?upload(?:ed|ing)?\b"
        r"|\bupload(?:ed|ing|s)?\s+(?:on|in|within|during|for|before|after|between|from|this|last|past|today|yesterday|tomorrow|the\s+day\s+before\s+yesterday|day\s+before\s+yesterday)\b"
        r"|\b(?:documents?|files?|pdfs?|certificates?|records?|images?)\s+(?:that\s+|which\s+)?(?:were\s+|did\s+(?:i|we|user)\s+)?(?:uploaded|added)\s+(?:on|in|within|during|this|last|past|today|yesterday|tomorrow|the\s+day\s+before\s+yesterday|day\s+before\s+yesterday)\b"
        r"|^\s*(?:documents?|files?|pdfs?)\s+uploaded\b",
        flags=re.IGNORECASE,
    )
    _CONTENT_DATE_PREDICATE_RE = re.compile(
        r"\b(?:due|deadline|deadlines|expir(?:e|es|ed|ing|y)|issue\s+date|issued|valid\s+(?:until|till|through|from)|dated|effective|submitted|submission|scheduled)\b",
        flags=re.IGNORECASE,
    )
    _MONTH_MAP = {
        "jan": 1, "january": 1, "feb": 2, "february": 2, "mar": 3, "march": 3,
        "apr": 4, "april": 4, "may": 5, "jun": 6, "june": 6, "jul": 7, "july": 7,
        "aug": 8, "august": 8, "sep": 9, "sept": 9, "september": 9,
        "oct": 10, "october": 10, "nov": 11, "november": 11, "dec": 12, "december": 12,
    }
    _SPECIFIC_FACT_INTERROGATIVE_RE = re.compile(
        r"^\s*(who|when|where|why|how much|how many|what is the|what are the|what does)\b",
        flags=re.IGNORECASE,
    )
    _DISCOVERY_STOPWORDS = {
        "a", "an", "and", "any", "are", "all", "about", "across", "can", "could",
        "do", "does", "documents", "document", "every", "file", "files", "find",
        "for", "from", "have", "how", "i", "in", "information", "is", "list", "me",
        "my", "of", "on", "or", "pdf", "pdfs", "please", "regarding", "related",
        "show", "summarise", "summarize", "summary", "tell", "that", "the",
        "there", "these", "this", "those", "to", "uploaded", "what", "which",
        "with", "would", "you", "your",
    }
    
    def __init__(self):
        self.embedding_service = EmbeddingService()
        self.vector_store = VectorStore()
        self.bm25_service = BM25Service.get_instance()
        self.reranker = RerankerService()
        self._provider = None
    
    def _get_provider(self):
        if self._provider is None:
            self._provider = get_ai_provider()
        return self._provider
    
    async def answer(self, question: str, allowed_document_ids: list[str] = None, 
                     owner_id: str = None, chat_history: list = None,
                     pending_clarification: dict = None,
                     document_catalog: list[dict] = None,
                     time_context: dict = None) -> dict:
        """Generate an answer, clarification prompt, or grounded abstention using RAG."""
        start_time = time.time()
        
        try:
            settings = get_settings()
            norm_time_ctx = self._normalize_time_context(time_context)
            retrieval_query = question
            prompt_question = question
            clarification_resolved = False

            allowed_set = {str(d) for d in allowed_document_ids} if allowed_document_ids is not None else None
            scoped_catalog = []
            catalog_by_id = {}
            for item in (document_catalog or []):
                if not isinstance(item, dict):
                    continue
                doc_id = str(item.get('document_id') or '').strip()
                if not doc_id or (allowed_set is not None and doc_id not in allowed_set):
                    continue
                if doc_id in catalog_by_id:
                    continue
                clean_item = {
                    'document_id': doc_id,
                    'title': str(item.get('title') or item.get('filename') or 'Document').strip(),
                    'filename': str(item.get('filename') or '').strip(),
                    'category': str(item.get('category') or '').strip(),
                    'keywords': [str(k).strip() for k in (item.get('keywords') or []) if str(k).strip()][:8],
                    'summary_snippet': str(item.get('summary_snippet') or '').strip()[:300],
                    'uploaded_at': str(item.get('uploaded_at') or '').strip(),
                    'uploaded_local_date': str(item.get('uploaded_local_date') or '').strip(),
                }
                derived_local_date = self._item_upload_local_date(clean_item, norm_time_ctx)
                if derived_local_date is not None:
                    clean_item['uploaded_local_date'] = derived_local_date.isoformat()
                scoped_catalog.append(clean_item)
                catalog_by_id[doc_id] = clean_item

            # Step 0A: Handle active pending clarification state from previous turn
            if pending_clarification and isinstance(pending_clarification, dict):
                status, res_retrieval, res_prompt, immediate = self._resolve_pending_clarification(
                    question, pending_clarification
                )
                if immediate is not None:
                    immediate['response_time_ms'] = int((time.time() - start_time) * 1000)
                    return immediate
                if status == "resolved":
                    retrieval_query = res_retrieval
                    prompt_question = res_prompt
                    clarification_resolved = True

            # Step 0B: Contextualize follow-up queries when conversation history exists
            if not clarification_resolved and chat_history:
                retrieval_query, prompt_question = await self._contextualize_followup(
                    question, chat_history, time_context=norm_time_ctx
                )

            raw_id_tokens = self.bm25_service.extract_query_identifiers(retrieval_query)
            matched_filename_docs, matched_filename_tokens, scoped_query = (
                self._match_catalog_filenames(retrieval_query, scoped_catalog)
                if (not clarification_resolved and scoped_catalog)
                else ([], set(), retrieval_query)
            )
            identifier_tokens = [t for t in raw_id_tokens if t not in matched_filename_tokens]
            discovery_intent = (
                'standard' if (clarification_resolved or identifier_tokens or matched_filename_docs)
                else self._classify_discovery_intent(retrieval_query)
            )
            upload_date_range = (
                self._extract_upload_date_filter(retrieval_query, norm_time_ctx)
                if (not clarification_resolved and scoped_catalog)
                else None
            )

            # Step 1: Embed the effective retrieval query
            query_embedding = await asyncio.to_thread(
                self.embedding_service.generate_embedding,
                retrieval_query
            )

            discovery_used = False
            reranked = []

            # Explicit upload-date catalog filtering (distinct from dates mentioned inside document text)
            if upload_date_range is not None:
                matched_upload_docs = self._filter_catalog_by_upload_date(
                    scoped_catalog, upload_date_range, norm_time_ctx
                )
                if matched_filename_docs:
                    matched_upload_docs = [d for d in matched_upload_docs if d in matched_filename_docs]
                if matched_upload_docs:
                    reranked = await self._retrieve_chunks_for_documents(
                        query=scoped_query if matched_filename_docs else retrieval_query,
                        query_embedding=query_embedding,
                        document_ids=matched_upload_docs,
                        catalog_by_id=catalog_by_id,
                        owner_id=owner_id,
                        max_context_tokens=settings.MAX_CONTEXT_TOKENS,
                    )
                    discovery_used = True
                    discovery_intent = 'multi_doc_summary'
                else:
                    return {
                        'answer': "I couldn't find any uploaded documents matching that date range.",
                        'sources': [],
                        'has_sufficient_context': False,
                        'needs_clarification': False,
                        'clarification_candidates': [],
                        'pending_clarification': None,
                        'response_time_ms': int((time.time() - start_time) * 1000)
                    }
            # Phase 1: Document-scoped retrieval when query explicitly references catalog filename(s)/title(s)
            elif matched_filename_docs and not identifier_tokens:
                reranked = await self._retrieve_chunks_for_documents(
                    query=scoped_query,
                    query_embedding=query_embedding,
                    document_ids=matched_filename_docs,
                    catalog_by_id=catalog_by_id,
                    owner_id=owner_id,
                    max_context_tokens=settings.MAX_CONTEXT_TOKENS,
                )
                discovery_used = True
            # Upfront document-level discovery for inventory, category-based, and multi-doc summary queries
            elif discovery_intent in ('discovery', 'multi_doc_summary') and scoped_catalog:
                matched_doc_ids = await self._discover_matching_documents(
                    retrieval_query,
                    scoped_catalog,
                    query_embedding=query_embedding,
                )
                if matched_doc_ids:
                    reranked = await self._retrieve_chunks_for_documents(
                        query=retrieval_query,
                        query_embedding=query_embedding,
                        document_ids=matched_doc_ids,
                        catalog_by_id=catalog_by_id,
                        owner_id=owner_id,
                        max_context_tokens=settings.MAX_CONTEXT_TOKENS,
                    )
                    discovery_used = True
                else:
                    return {
                        'answer': "I couldn't find any uploaded documents matching that category or request.",
                        'sources': [],
                        'has_sufficient_context': False,
                        'needs_clarification': False,
                        'clarification_candidates': [],
                        'pending_clarification': None,
                        'response_time_ms': int((time.time() - start_time) * 1000)
                    }

            if not discovery_used:
                effective_allowed_ids = (
                    matched_filename_docs if matched_filename_docs else allowed_document_ids
                )
                # Step 2: Hybrid retrieval with calibrated similarity threshold and ownership filter
                semantic_results = await asyncio.to_thread(
                    self.vector_store.search,
                    query_embedding=query_embedding,
                    allowed_document_ids=effective_allowed_ids,
                    owner_id=owner_id,
                    top_k=15,
                    score_threshold=settings.SEMANTIC_SCORE_THRESHOLD
                )

                bm25_results = []
                if effective_allowed_ids is not None or not owner_id:
                    bm25_results = self.bm25_service.search(
                        query=scoped_query if matched_filename_docs else retrieval_query,
                        allowed_document_ids=effective_allowed_ids,
                        top_k=15
                    )

                # Near-match identifier/handle clarification before falling back or abstaining
                if not clarification_resolved and identifier_tokens and not bm25_results:
                    near_candidates = self.bm25_service.find_identifier_candidates(
                        retrieval_query,
                        allowed_document_ids=effective_allowed_ids,
                        limit=3
                    )
                    if near_candidates:
                        cand_strings = [c['candidate'] for c in near_candidates]
                        if len(cand_strings) == 1:
                            clar_msg = (
                                f"I couldn't find an exact match for \"{question.strip()}\", "
                                f"but your uploaded documents mention \"{cand_strings[0]}\". "
                                f"Are you referring to {cand_strings[0]}?"
                            )
                        else:
                            clar_msg = (
                                f"I couldn't find an exact match for \"{question.strip()}\", "
                                f"but found these possible matches in your uploaded documents: "
                                f"{', '.join(cand_strings)}. Which one are you referring to?"
                            )
                        return {
                            'answer': clar_msg,
                            'sources': [],
                            'has_sufficient_context': False,
                            'needs_clarification': True,
                            'clarification_candidates': cand_strings,
                            'pending_clarification': {
                                'original_question': question.strip(),
                                'clarification_question': clar_msg,
                                'candidates': cand_strings,
                                'type': 'identifier_match',
                            },
                            'response_time_ms': int((time.time() - start_time) * 1000)
                        }

                if bm25_results and semantic_results:
                    if identifier_tokens:
                        bm25_keys = {f"{r['document_id']}_{r.get('chunk_index', 0)}" for r in bm25_results}
                        filtered_semantic = [
                            r for r in semantic_results
                            if f"{r['document_id']}_{r.get('chunk_index', 0)}" in bm25_keys
                        ]
                        raw_results = reciprocal_rank_fusion([bm25_results, filtered_semantic])
                    else:
                        raw_results = reciprocal_rank_fusion([bm25_results, semantic_results])
                elif identifier_tokens and not bm25_results:
                    # Prevent unrelated semantic tail hits for unmatched exact identifiers/codes
                    raw_results = []
                else:
                    raw_results = semantic_results or bm25_results

                # Zero-hit conceptual fallback via catalog discovery (skipped for identifier queries)
                if not raw_results and not identifier_tokens and not clarification_resolved and scoped_catalog:
                    matched_doc_ids = await self._discover_matching_documents(
                        retrieval_query,
                        scoped_catalog,
                        query_embedding=query_embedding,
                    )
                    if matched_doc_ids:
                        reranked = await self._retrieve_chunks_for_documents(
                            query=retrieval_query,
                            query_embedding=query_embedding,
                            document_ids=matched_doc_ids,
                            catalog_by_id=catalog_by_id,
                            owner_id=owner_id,
                            max_context_tokens=settings.MAX_CONTEXT_TOKENS,
                        )
                        discovery_used = bool(reranked)

                if not discovery_used:
                    if not raw_results:
                        return {
                            'answer': "I don't have enough information in the uploaded documents to answer this question. Please upload relevant documents or ask a question about their contents.",
                            'sources': [],
                            'has_sufficient_context': False,
                            'needs_clarification': False,
                            'clarification_candidates': [],
                            'pending_clarification': None,
                            'response_time_ms': int((time.time() - start_time) * 1000)
                        }

                    # Step 3: Rerank using cross-encoder (if available; falls back cleanly otherwise)
                    reranked = await asyncio.to_thread(
                        self.reranker.rerank,
                        query=retrieval_query,
                        candidates=raw_results,
                        top_n=5  # Use top 5 for context
                    )

            if not reranked:
                return {
                    'answer': "I don't have enough information in the uploaded documents to answer this question. Please upload relevant documents or ask a question about their contents.",
                    'sources': [],
                    'has_sufficient_context': False,
                    'needs_clarification': False,
                    'clarification_candidates': [],
                    'pending_clarification': None,
                    'response_time_ms': int((time.time() - start_time) * 1000)
                }

            for chunk in reranked:
                doc_id = str(chunk.get('document_id') or '')
                if not chunk.get('document_title') and doc_id in catalog_by_id:
                    chunk['document_title'] = catalog_by_id[doc_id]['title']

            is_multi_doc = discovery_used and (
                discovery_intent == 'multi_doc_summary'
                or len({str(c.get('document_id') or '') for c in reranked}) > 1
            )

            # Step 4: Build context
            context = self.build_context(reranked, catalog_by_id=catalog_by_id)

            # Step 5: Build prompt with chat history and time context
            prompt = self.build_prompt(
                prompt_question,
                context,
                chat_history,
                allow_clarification=not clarification_resolved and not discovery_used,
                multi_doc_mode=is_multi_doc or discovery_used,
                time_context=norm_time_ctx,
            )

            # Step 6: Generate answer (provider.generate is sync, run in thread)
            provider = self._get_provider()
            raw_answer = await asyncio.to_thread(
                provider.generate,
                prompt,
                1500 if is_multi_doc else 1000,
                settings.LLM_TEMPERATURE
            )

            # Step 7: Validate grounding, ambiguity clarification, and attach ONLY supporting citations
            clean_answer, explicit_no_citations, _, clar_candidates = self._extract_citation_control(raw_answer)

            if clar_candidates and not clarification_resolved:
                grounded_cands = self._filter_grounded_candidates(clar_candidates, reranked)
                if grounded_cands:
                    return {
                        'answer': clean_answer,
                        'sources': [],
                        'has_sufficient_context': False,
                        'needs_clarification': True,
                        'clarification_candidates': grounded_cands,
                        'pending_clarification': {
                            'original_question': question.strip(),
                            'clarification_question': clean_answer,
                            'candidates': grounded_cands,
                            'type': 'entity_disambiguation',
                        },
                        'response_time_ms': int((time.time() - start_time) * 1000)
                    }

            cited_indices = self._resolve_cited_indices(raw_answer, reranked)
            cited_chunks = [reranked[idx - 1] for idx in cited_indices]
            has_context = self._has_sufficient_context(cited_chunks, clean_answer, explicit_no_citations)
            final_answer, aligned_indices = self._sanitize_and_align_citations(
                clean_answer,
                cited_indices=cited_indices if has_context else [],
                reranked_chunks=reranked,
                has_sufficient_context=has_context,
            )
            if has_context and aligned_indices:
                sources = self.build_sources([reranked[idx - 1] for idx in aligned_indices])
                if not self._verify_citation_alignment(final_answer, sources):
                    has_context = False
                    sources = []
                    final_answer = self._DEFAULT_ABSTENTION_ANSWER
            else:
                has_context = False
                sources = []
                if not final_answer or not self._is_full_abstention(final_answer):
                    # Preserve clean refusal sentences if present; otherwise fallback safely
                    final_answer = final_answer or self._DEFAULT_ABSTENTION_ANSWER

            return {
                'answer': final_answer,
                'sources': sources,
                'has_sufficient_context': has_context,
                'needs_clarification': False,
                'clarification_candidates': [],
                'pending_clarification': None,
                'response_time_ms': int((time.time() - start_time) * 1000)
            }
        except Exception as e:
            logger.error(f"RAG answer failed: {e}", exc_info=True)
            error_code, error_status, retryable, safe_message = self._classify_processing_error(e)
            return {
                'answer': safe_message,
                'sources': [],
                'has_sufficient_context': False,
                'needs_clarification': False,
                'clarification_candidates': [],
                'pending_clarification': None,
                'response_time_ms': int((time.time() - start_time) * 1000),
                'error': safe_message,
                'error_code': error_code,
                'error_status': error_status,
                'retryable': retryable,
            }

    @staticmethod
    def _classify_processing_error(exc: Exception) -> tuple[str, int, bool, str]:
        """Map provider/runtime exceptions to safe, structured error metadata without leaking internals."""
        msg = (str(exc) or "").lower()
        exc_name = type(exc).__name__.lower()
        if (
            isinstance(exc, TimeoutError)
            or "timeout" in exc_name
            or any(tok in msg for tok in ("timeout", "timed out", "deadline", "504"))
        ):
            return (
                "AI_PROVIDER_TIMEOUT",
                504,
                True,
                "The AI service timed out while generating a response. Please try again.",
            )
        if (
            "servererror" in exc_name
            or "apierror" in exc_name
            or any(
                tok in msg
                for tok in ("503", "502", "429", "unavailable", "high demand", "resource_exhausted", "rate limit", "api_key")
            )
        ):
            return (
                "AI_PROVIDER_UNAVAILABLE",
                503,
                True,
                "The AI service is temporarily unavailable. Please try again in a moment.",
            )
        return (
            "AI_PROCESSING_ERROR",
            500,
            True,
            "Unable to process your question right now. Please try again.",
        )
    
    def build_context(self, chunks: list[dict], catalog_by_id: dict = None) -> str:
        """Build context string from retrieved chunks."""
        if not chunks:
            return ""
        
        context_parts = []
        for i, chunk in enumerate(chunks):
            doc_id = chunk.get('document_id', 'unknown')
            doc_title = chunk.get('document_title') or (chunk.get('metadata') or {}).get('title')
            uploaded_local = (catalog_by_id or {}).get(str(doc_id), {}).get('uploaded_local_date')
            page = chunk.get('page_number')
            text = chunk.get('text', '')
            meta = chunk.get('metadata', {})
            has_ocr_warning = meta.get('ocr_quality_warning', False)
            
            header = f"[Source {i+1} | Document: {doc_id}"
            if doc_title:
                header += f" | Title: {doc_title}"
            if uploaded_local:
                header += f" | Uploaded: {uploaded_local}"
            if page:
                header += f" | Page: {page}"
            if has_ocr_warning:
                header += " | OCR WARNING: Low-Confidence / Unreliable OCR Extraction"
            header += "]"
            
            if has_ocr_warning:
                context_parts.append(
                    f"{header}\n"
                    f"[NOTE: This source was extracted via low-confidence OCR and may contain errors, corruption, or hallucinations. Do NOT treat it as verified factual evidence.]\n"
                    f"{text}"
                )
            else:
                context_parts.append(f"{header}\n{text}")
        
        return "\n\n---\n\n".join(context_parts)

    @staticmethod
    def _normalize_doc_label(label: str) -> str:
        """Normalize a document title/filename for matching against query text."""
        s = (label or "").strip().lower()
        s = re.sub(r"\.[a-z0-9]{1,5}$", "", s)
        s = re.sub(r"[\s_-]+", " ", s).strip()
        return s

    def _match_catalog_filenames(self, query: str, catalog: list[dict]) -> tuple[list[str], set[str], str]:
        """Match explicit catalog titles/filenames before identifier-token classification."""
        if not query or not catalog:
            return [], set(), query

        q_lower = query.lower()
        raw_id_tokens = self.bm25_service.extract_query_identifiers(query)
        matched_doc_ids: list[str] = []
        matched_id_tokens: set[str] = set()
        query_for_bm25 = query

        for item in catalog:
            doc_id = item["document_id"]
            raw_labels = [item.get("title") or "", item.get("filename") or ""]
            matched_this_doc = False

            for raw_lbl in raw_labels:
                lbl_clean = raw_lbl.strip().lower()
                if not lbl_clean:
                    continue
                lbl_stem = re.sub(r"\.[a-z0-9]{1,5}$", "", lbl_clean).strip()
                lbl_norm = self._normalize_doc_label(raw_lbl)
                if len(lbl_norm) < 4 or lbl_norm in {"document", "file", "image", "report", "notes"}:
                    continue

                for tok in raw_id_tokens:
                    tok_norm = self._normalize_doc_label(tok)
                    if tok == lbl_clean or tok == lbl_stem or (tok_norm and tok_norm == lbl_norm):
                        matched_this_doc = True
                        matched_id_tokens.add(tok)
                        spaced = re.sub(r"[_\.]+", " ", tok).strip()
                        query_for_bm25 = re.sub(re.escape(tok), spaced, query_for_bm25, flags=re.IGNORECASE)

                if not matched_this_doc:
                    has_delim = ("_" in lbl_stem or "-" in lbl_stem or lbl_clean != lbl_stem)
                    if lbl_clean != lbl_stem and len(lbl_clean) >= 5:
                        if re.search(rf"(?<![\w]){re.escape(lbl_clean)}(?![\w])", q_lower):
                            matched_this_doc = True
                    if not matched_this_doc and has_delim and len(lbl_stem) >= 5:
                        if re.search(rf"(?<![\w]){re.escape(lbl_stem)}(?![\w])", q_lower):
                            matched_this_doc = True
                    if not matched_this_doc and len(lbl_stem) >= 5:
                        if re.search(
                            rf"\b(?:in|from|about|does|summarize|summarise|of)\s+(?:my\s+|the\s+)?{re.escape(lbl_stem)}(?![\w])",
                            q_lower,
                        ):
                            matched_this_doc = True

            if matched_this_doc and doc_id not in matched_doc_ids:
                matched_doc_ids.append(doc_id)

        return matched_doc_ids, matched_id_tokens, (query_for_bm25.strip() or query)

    def _classify_discovery_intent(self, query: str) -> str:
        """Detect inventory/category discovery or multi-document summary intent."""
        q = (query or "").strip()
        if not q:
            return "standard"
        if self._MULTI_DOC_SUMMARY_RE.search(q):
            return "multi_doc_summary"
        if self._DISCOVERY_QUERY_RE.search(q):
            return "discovery"
        if self._CATEGORY_NOUN_RE.search(q) and not self._SPECIFIC_FACT_INTERROGATIVE_RE.search(q):
            words = self.bm25_service._tokenize(q)
            if len(words) <= 7:
                return "discovery"
        return "standard"

    _IANA_FORMAT_RE = re.compile(r"^[A-Za-z0-9_+-]+(?:/[A-Za-z0-9_+-]+)*$")
    _LOCALE_FORMAT_RE = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$")
    _ENGLISH_WEEKDAYS = {
        "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
    }

    @classmethod
    def _resolve_timezone(cls, tz_name: str) -> tzinfo | None:
        raw = (tz_name or "").strip()
        if not raw or len(raw) > 100 or not cls._IANA_FORMAT_RE.match(raw):
            return None
        try:
            return ZoneInfo(raw)
        except (ZoneInfoNotFoundError, KeyError, ValueError):
            if raw in _FALLBACK_FIXED_MINUTES:
                return timezone(timedelta(minutes=_FALLBACK_FIXED_MINUTES[raw]), name=raw)
            if raw in _FALLBACK_DST_ZONES:
                return _FALLBACK_DST_ZONES[raw]
            return None

    @classmethod
    def _default_ist_context(cls, locale: str = "en-IN") -> dict:
        now_utc = datetime.now(timezone.utc)
        ist_tz = cls._resolve_timezone("Asia/Kolkata")
        now_ist = now_utc.astimezone(ist_tz)
        return {
            "utc_timestamp": now_utc.isoformat().replace("+00:00", "Z"),
            "local_date": now_ist.date().isoformat(),
            "today": now_ist.date(),
            "weekday": now_ist.strftime("%A"),
            "local_time": now_ist.strftime("%H:%M:%S"),
            "time_zone": "Asia/Kolkata",
            "locale": locale,
            "tzinfo": ist_tz,
        }

    @staticmethod
    def _parse_local_time_str(raw_time: str) -> tuple[dt_time, str] | None:
        m = re.match(r"^(\d{1,2}):(\d{2})(?::(\d{2}))?$", (raw_time or "").strip())
        if not m:
            return None
        hr, mn, sc = int(m.group(1)), int(m.group(2)), int(m.group(3) or 0)
        if hr == 24 and mn == 0 and sc == 0:
            hr = 0
        try:
            parsed = dt_time(hr, mn, sc)
        except ValueError:
            return None
        return parsed, parsed.strftime("%H:%M:%S")

    @classmethod
    def _normalize_time_context(cls, time_context: dict = None) -> dict:
        """Validate time_context fields & cross-consistency, falling back coherently to Asia/Kolkata."""
        if not isinstance(time_context, dict) or not time_context:
            return cls._default_ist_context()
        if isinstance(time_context.get("today"), date) and time_context.get("tzinfo") is not None:
            return time_context

        raw_locale = str(time_context.get("locale") or "").strip()
        locale = (
            raw_locale
            if (raw_locale and len(raw_locale) <= 35 and cls._LOCALE_FORMAT_RE.match(raw_locale))
            else "en-US"
        )

        raw_tz = str(time_context.get("time_zone") or "").strip()
        tz_obj = cls._resolve_timezone(raw_tz)
        if tz_obj is None:
            return cls._default_ist_context(locale=locale if raw_tz == "Asia/Kolkata" else "en-IN")

        raw_utc = str(time_context.get("utc_timestamp") or "").strip()
        parsed_utc: datetime | None = None
        if raw_utc:
            try:
                dt = datetime.fromisoformat(raw_utc.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    return cls._default_ist_context()
                parsed_utc = dt.astimezone(timezone.utc)
            except ValueError:
                return cls._default_ist_context()

        raw_date = str(time_context.get("local_date") or "").strip()
        parsed_date: date | None = None
        if raw_date:
            try:
                parsed_date = date.fromisoformat(raw_date)
            except ValueError:
                return cls._default_ist_context()

        raw_time = str(time_context.get("local_time") or "").strip()
        parsed_time_obj: dt_time | None = None
        parsed_time_str: str = ""
        if raw_time:
            res = cls._parse_local_time_str(raw_time)
            if res is None:
                return cls._default_ist_context()
            parsed_time_obj, parsed_time_str = res

        raw_weekday = str(time_context.get("weekday") or "").strip()

        if parsed_utc is not None:
            expected_local = parsed_utc.astimezone(tz_obj)
            if parsed_date is not None and parsed_date != expected_local.date():
                return cls._default_ist_context()
            if parsed_time_obj is not None:
                supplied_dt = datetime.combine(parsed_date or expected_local.date(), parsed_time_obj)
                expected_naive = expected_local.replace(tzinfo=None)
                if abs((supplied_dt - expected_naive).total_seconds()) > 120:
                    return cls._default_ist_context()
            if raw_weekday and raw_weekday.lower() in cls._ENGLISH_WEEKDAYS:
                if raw_weekday.lower() != expected_local.strftime("%A").lower():
                    return cls._default_ist_context()
            final_local = expected_local
            final_utc = parsed_utc
            final_time_str = parsed_time_str or expected_local.strftime("%H:%M:%S")
        elif parsed_date is not None:
            t_use = parsed_time_obj or dt_time(12, 0, 0)
            final_local = datetime.combine(parsed_date, t_use, tzinfo=tz_obj)
            if raw_weekday and raw_weekday.lower() in cls._ENGLISH_WEEKDAYS:
                if raw_weekday.lower() != final_local.strftime("%A").lower():
                    return cls._default_ist_context()
            final_utc = final_local.astimezone(timezone.utc)
            final_time_str = parsed_time_str or final_local.strftime("%H:%M:%S")
        else:
            now_utc = datetime.now(timezone.utc)
            expected_local = now_utc.astimezone(tz_obj)
            if parsed_time_obj is not None:
                supplied_dt = datetime.combine(expected_local.date(), parsed_time_obj)
                if abs((supplied_dt - expected_local.replace(tzinfo=None)).total_seconds()) > 120:
                    return cls._default_ist_context()
            if raw_weekday and raw_weekday.lower() in cls._ENGLISH_WEEKDAYS:
                if raw_weekday.lower() != expected_local.strftime("%A").lower():
                    return cls._default_ist_context()
            final_local = expected_local
            final_utc = now_utc
            final_time_str = parsed_time_str or expected_local.strftime("%H:%M:%S")

        return {
            "utc_timestamp": final_utc.isoformat().replace("+00:00", "Z"),
            "local_date": final_local.date().isoformat(),
            "today": final_local.date(),
            "weekday": raw_weekday or final_local.strftime("%A"),
            "local_time": final_time_str,
            "time_zone": raw_tz,
            "locale": locale,
            "tzinfo": tz_obj,
        }

    @staticmethod
    def _format_time_context_line(norm_ctx: dict) -> str:
        return (
            f"Current Date & Time: {norm_ctx['weekday']}, {norm_ctx['local_date']}, "
            f"{norm_ctx['local_time']} (Time Zone: {norm_ctx['time_zone']}, Locale: {norm_ctx['locale']})"
        )

    @classmethod
    def _is_upload_date_intent(cls, query: str) -> bool:
        """Return True only when query explicitly asks about upload history rather than document content dates."""
        q = (query or "").strip()
        if not q or not cls._UPLOAD_DATE_QUERY_RE.search(q):
            return False
        if cls._CONTENT_DATE_PREDICATE_RE.search(q):
            direct_upload_date = re.search(
                r"\b(?:upload(?:ed|ing|s)?|added)\s+(?:on\s+|in\s+|within\s+|during\s+)?(?:the\s+)?(?:today|yesterday|tomorrow|day\s+before\s+yesterday|this\s+week|last\s+week|(?:last|past)\s+\d+\s+days?|\d{4}-\d{2}-\d{2}|[a-z]+\s+\d{1,2}|\d{1,2}\s+[a-z]+)\b",
                q,
                flags=re.IGNORECASE,
            )
            if not direct_upload_date:
                return False
        return True

    @classmethod
    def _extract_upload_date_filter(cls, query: str, norm_ctx: dict) -> tuple[date, date] | None:
        """Detect explicit upload-date filter while ignoring dates mentioned inside document text."""
        q = (query or "").strip()
        if not cls._is_upload_date_intent(q):
            return None

        today = norm_ctx["today"]
        q_lower = q.lower()

        if re.search(r"\b(?:the\s+)?day\s+before\s+yesterday\b", q_lower):
            d = today - timedelta(days=2)
            return d, d
        if re.search(r"\byesterday\b", q_lower):
            d = today - timedelta(days=1)
            return d, d
        if re.search(r"\btoday\b", q_lower):
            return today, today
        if re.search(r"\btomorrow\b", q_lower):
            d = today + timedelta(days=1)
            return d, d

        m_days = re.search(r"\b(?:last|past)\s+(\d{1,3})\s+days?\b", q_lower)
        if m_days:
            n_days = max(1, min(365, int(m_days.group(1))))
            return today - timedelta(days=n_days - 1), today
        if re.search(r"\bthis\s+week\b", q_lower):
            return today - timedelta(days=today.weekday()), today
        if re.search(r"\blast\s+week\b", q_lower):
            start_last = today - timedelta(days=today.weekday() + 7)
            return start_last, start_last + timedelta(days=6)

        m_iso = re.search(r"\b(\d{4})-(\d{2})-(\d{2})\b", q_lower)
        if m_iso:
            try:
                d = date(int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3)))
                return d, d
            except ValueError:
                pass

        m_md = re.search(
            r"\b([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b",
            q_lower,
        )
        if m_md and m_md.group(1) in cls._MONTH_MAP:
            try:
                yr = int(m_md.group(3)) if m_md.group(3) else today.year
                d = date(yr, cls._MONTH_MAP[m_md.group(1)], int(m_md.group(2)))
                return d, d
            except ValueError:
                pass

        m_dm = re.search(
            r"\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:,?\s+(\d{4}))?\b",
            q_lower,
        )
        if m_dm and m_dm.group(2) in cls._MONTH_MAP:
            try:
                yr = int(m_dm.group(3)) if m_dm.group(3) else today.year
                d = date(yr, cls._MONTH_MAP[m_dm.group(2)], int(m_dm.group(1)))
                return d, d
            except ValueError:
                pass

        return None

    @classmethod
    def _item_upload_local_date(cls, item: dict, norm_ctx: dict) -> date | None:
        tz_obj = norm_ctx.get("tzinfo") or cls._resolve_timezone("Asia/Kolkata")
        raw_utc = str(item.get("uploaded_at") or "").strip()
        if raw_utc:
            try:
                dt = datetime.fromisoformat(raw_utc.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                return dt.astimezone(tz_obj).date()
            except ValueError:
                pass
        raw_local = str(item.get("uploaded_local_date") or "").strip()
        if raw_local:
            try:
                return date.fromisoformat(raw_local)
            except ValueError:
                pass
        return None

    @classmethod
    def _filter_catalog_by_upload_date(
        cls,
        catalog: list[dict],
        date_range: tuple[date, date],
        norm_ctx: dict,
    ) -> list[str]:
        start_d, end_d = date_range
        matched = []
        for item in catalog:
            d = cls._item_upload_local_date(item, norm_ctx)
            if d is not None and start_d <= d <= end_d:
                matched.append(item["document_id"])
        return matched

    @staticmethod
    def _format_catalog_entry(item: dict) -> str:
        kw = ", ".join(item.get("keywords") or [])
        parts = [
            f"ID: {item['document_id']}",
            f"Title: {item.get('title') or 'Document'}",
        ]
        if item.get("filename"):
            parts.append(f"Filename: {item['filename']}")
        if item.get("category"):
            parts.append(f"Category: {item['category']}")
        if item.get("uploaded_local_date"):
            parts.append(f"Uploaded: {item['uploaded_local_date']}")
        if kw:
            parts.append(f"Keywords: {kw}")
        if item.get("summary_snippet"):
            parts.append(f"Summary: {item['summary_snippet']}")
        return " | ".join(parts)

    @staticmethod
    def _format_catalog_searchable_text(item: dict) -> str:
        """Return meaningful metadata text only (excluding document_id and synthetic field labels)."""
        parts = [
            str(item.get("title") or "").strip(),
            str(item.get("filename") or "").strip(),
            str(item.get("category") or "").strip(),
            " ".join(str(k).strip() for k in (item.get("keywords") or []) if str(k).strip()),
            str(item.get("summary_snippet") or "").strip(),
        ]
        return " ".join(p for p in parts if p)

    @staticmethod
    def _cosine_similarity(vec_a: list[float], vec_b: list[float]) -> float:
        if not vec_a or not vec_b or len(vec_a) != len(vec_b):
            return 0.0
        dot = sum(a * b for a, b in zip(vec_a, vec_b))
        na = math.sqrt(sum(a * a for a in vec_a))
        nb = math.sqrt(sum(b * b for b in vec_b))
        return (dot / (na * nb)) if (na > 0 and nb > 0) else 0.0

    def _prefilter_catalog(
        self,
        query: str,
        catalog: list[dict],
        query_embedding: list[float] = None,
        limit: int = 25,
    ) -> list[dict]:
        """Bound large catalogs locally before LLM discovery."""
        if len(catalog) <= limit:
            return catalog

        q_tokens = {
            t for t in self.bm25_service._tokenize(query)
            if t not in self._DISCOVERY_STOPWORDS and len(t) > 1
        }
        profile_texts = [self._format_catalog_searchable_text(item) for item in catalog]
        embeddings = []
        if query_embedding:
            try:
                embeddings = self.embedding_service.generate_batch(profile_texts)
            except Exception:
                embeddings = []

        scored = []
        for idx, item in enumerate(catalog):
            doc_tokens = set(self.bm25_service._tokenize(profile_texts[idx]))
            overlap = len(q_tokens & doc_tokens)
            cos = self._cosine_similarity(query_embedding, embeddings[idx]) if idx < len(embeddings) else 0.0
            scored.append((overlap * 0.25 + cos, idx, item))

        scored.sort(key=lambda x: x[0], reverse=True)
        return [item for _, _, item in scored[:limit]]

    def _lexical_catalog_fallback(self, query: str, catalog: list[dict]) -> list[str]:
        """Fallback catalog matcher used only if discovery LLM call fails."""
        q_tokens = {
            t for t in self.bm25_service._tokenize(query)
            if t not in self._DISCOVERY_STOPWORDS and len(t) > 1
        }
        if not q_tokens:
            return []
        matched = []
        for item in catalog:
            text = self._format_catalog_searchable_text(item)
            doc_tokens = set(self.bm25_service._tokenize(text))
            if q_tokens & doc_tokens:
                matched.append(item['document_id'])
        return matched

    async def _discover_matching_documents(
        self,
        query: str,
        catalog: list[dict],
        query_embedding: list[float] = None,
    ) -> list[str]:
        """Identify all owner-scoped document IDs relevant to a conceptual/category/summary query."""
        if not catalog:
            return []

        shortlist = await asyncio.to_thread(
            self._prefilter_catalog, query, catalog, query_embedding, 25
        )
        valid_ids = {item['document_id'] for item in shortlist}
        catalog_lines = "\n".join(f"- {self._format_catalog_entry(item)}" for item in shortlist)

        discovery_prompt = f"""You are selecting which uploaded documents from the user's catalog match their request.
Use conceptual and real-world document-type reasoning on titles, filenames, categories, keywords, and summaries:
- Government IDs / identity cards: Aadhaar, PAN, Passport, Voter ID, Driving License ONLY.
- Government certificates (NOT identity cards): domicile/residence certificates (e.g., निवास प्रमाण पत्र), caste, income, or birth certificates.
- Government examination documents: PET, SSC, UPSC, NEET, JEE, or recruitment registrations/admit cards.

Rules:
- Select ALL matching document IDs from the Catalog below.
- If the user asks for a government ID / identity card, do NOT classify domicile, residence, caste, income, or exam documents as identity cards; return NONE if no identity card exists.
- Exclude unrelated documents and external general-knowledge questions that have no matching document in the catalog.
- Output ONLY a single line in the exact format:
  MATCHING_DOCS: id1, id2
  or if nothing matches:
  MATCHING_DOCS: NONE

Catalog:
{catalog_lines}

User Request: {query}
Result:"""

        try:
            provider = self._get_provider()
            raw = await asyncio.to_thread(provider.generate, discovery_prompt, 300, 0.0)
            text = (raw or "").strip()
            m = re.search(r"MATCHING_DOCS:\s*(.+)", text, flags=re.IGNORECASE)
            payload = m.group(1).strip() if m else text.splitlines()[0].strip()
            if not payload or payload.upper() == "NONE" or re.search(r"\bNONE\b", payload, flags=re.IGNORECASE):
                return []
            found = []
            for tok in re.split(r"[\s,;]+", payload):
                cleaned = tok.strip("[]\"'`.,")
                if cleaned in valid_ids and cleaned not in found:
                    found.append(cleaned)
            return found
        except Exception as e:
            logger.warning(f"Document discovery LLM call failed, using lexical fallback: {e}")
            return self._lexical_catalog_fallback(query, shortlist)

    async def _retrieve_chunks_for_documents(
        self,
        query: str,
        query_embedding: list[float],
        document_ids: list[str],
        catalog_by_id: dict[str, dict],
        owner_id: str = None,
        max_context_tokens: int = 3000,
    ) -> list[dict]:
        """Retrieve balanced, budget-respecting chunks across all discovered documents."""
        if not document_ids:
            return []

        n_docs = len(document_ids)
        per_doc_k = 4 if n_docs == 1 else (3 if n_docs == 2 else (2 if n_docs <= 6 else 1))
        max_context_chars = max(4000, int(max_context_tokens or 3000) * 4)
        max_total_chunks = 16

        per_doc_lists: list[list[dict]] = []
        for doc_id in document_ids:
            dense_hits = await asyncio.to_thread(
                self.vector_store.search,
                query_embedding=query_embedding,
                allowed_document_ids=[doc_id],
                owner_id=owner_id,
                top_k=per_doc_k,
                score_threshold=None,
            )
            bm25_hits = self.bm25_service.search(
                query=query,
                allowed_document_ids=[doc_id],
                top_k=per_doc_k,
            )
            if bm25_hits and dense_hits:
                combined = reciprocal_rank_fusion([bm25_hits, dense_hits])
            else:
                combined = dense_hits or bm25_hits

            if not combined:
                combined = await asyncio.to_thread(
                    self.vector_store.get_document_chunks, doc_id, per_doc_k
                )
            if not combined:
                combined = self.bm25_service.get_document_chunks(doc_id, limit=per_doc_k)

            doc_title = (catalog_by_id.get(doc_id) or {}).get('title')
            deduped = []
            seen_idx = set()
            for ch in combined:
                key = (str(ch.get('document_id') or doc_id), ch.get('chunk_index'))
                if key in seen_idx or not (ch.get('text') or '').strip():
                    continue
                seen_idx.add(key)
                ch_copy = ch.copy()
                if doc_title and not ch_copy.get('document_title'):
                    ch_copy['document_title'] = doc_title
                deduped.append(ch_copy)
                if len(deduped) >= per_doc_k:
                    break
            if deduped:
                per_doc_lists.append(deduped)

        # Round-robin across matched documents so every discovered document gets fair coverage
        selected: list[dict] = []
        used_chars = 0
        for round_idx in range(per_doc_k):
            for doc_chunks in per_doc_lists:
                if round_idx >= len(doc_chunks):
                    continue
                ch = doc_chunks[round_idx]
                ch_len = len(ch.get('text', '')) + 160
                if selected and (len(selected) >= max_total_chunks or used_chars + ch_len > max_context_chars):
                    return selected
                selected.append(ch)
                used_chars += ch_len
        return selected
    
    def _build_resolved_queries(self, orig_q: str, chosen: str) -> tuple[str, str]:
        """Build effective retrieval query and LLM prompt question after entity confirmation."""
        orig_tokens = self.bm25_service._tokenize(orig_q) if orig_q else []
        orig_core = (orig_q or "").strip().lower().lstrip("@#_")
        chosen_core = chosen.strip().lower().lstrip("@#_")

        if not orig_q or (len(orig_tokens) <= 2 and orig_core and orig_core in chosen_core):
            retrieval_q = chosen
            prompt_q = (
                f"The user asked about '{orig_q}' and confirmed they mean '{chosen}'. "
                f"Provide a detailed answer about {chosen} based strictly on the document context."
            )
            return retrieval_q, prompt_q

        retrieval_q = f"{chosen} {orig_q}".strip()
        prompt_q = (
            f"{orig_q} (Confirmed entity: {chosen}. Answer specifically regarding {chosen}.)"
        )
        return retrieval_q, prompt_q

    @classmethod
    def _match_candidate(cls, q_clean: str, q_norm: str, candidates: list[str]) -> str | None:
        if not candidates:
            return None
        ordinal_map = {
            "1": 0, "first": 0, "the first": 0, "first one": 0, "option 1": 0,
            "2": 1, "second": 1, "the second": 1, "second one": 1, "option 2": 1,
            "3": 2, "third": 2, "the third": 2, "third one": 2, "option 3": 2,
        }
        if q_norm in ordinal_map:
            idx = ordinal_map[q_norm]
            return candidates[idx] if idx < len(candidates) else None

        q_core = q_norm.lstrip("@#_")
        for cand in candidates:
            if cand.strip().lower() == q_clean.lower() or cand.strip().lower().lstrip("@#_") == q_core:
                return cand

        if len(q_core) >= 3:
            partial = [
                cand for cand in candidates
                if q_core in cand.lower().lstrip("@#_")
            ]
            if len(partial) == 1:
                return partial[0]
        return None

    def _resolve_pending_clarification(
        self,
        question: str,
        pending_clarification: dict,
    ) -> tuple[str, str | None, str | None, dict | None]:
        """Resolve confirmation, negation, candidate selection, or stale state."""
        q_clean = (question or "").strip()
        q_norm = re.sub(r"[.!?,]+$", "", q_clean).strip().lower()
        candidates = [
            str(c).strip() for c in (pending_clarification.get("candidates") or [])
            if str(c).strip()
        ]
        orig_q = (pending_clarification.get("original_question") or "").strip()

        is_negative = (
            q_norm in self._NEGATIVE_REPLIES
            or any(q_norm.startswith(p) for p in ("no ", "no,", "not that", "neither ", "wrong "))
        )
        if is_negative:
            return (
                "rejected",
                None,
                None,
                {
                    "answer": (
                        "Understood — I will not use that match. "
                        "Please provide the exact name, identifier, or document details you are looking for."
                    ),
                    "sources": [],
                    "has_sufficient_context": False,
                    "needs_clarification": False,
                    "clarification_candidates": [],
                    "pending_clarification": None,
                },
            )

        selected = self._match_candidate(q_clean, q_norm, candidates)
        if selected:
            r_q, p_q = self._build_resolved_queries(orig_q, selected)
            return ("resolved", r_q, p_q, None)

        is_affirmative = (
            q_norm in self._AFFIRMATIVE_REPLIES
            or (
                len(q_norm.split()) <= 5
                and q_norm.startswith(("yes ", "yes,", "yeah ", "yeah,", "sure ", "ok ", "correct"))
            )
        )
        if is_affirmative and len(candidates) == 1:
            r_q, p_q = self._build_resolved_queries(orig_q, candidates[0])
            return ("resolved", r_q, p_q, None)

        if is_affirmative and len(candidates) > 1:
            msg = (
                "Multiple options are available. Please specify which one you mean: "
                + ", ".join(candidates)
                + "."
            )
            return (
                "reprompt",
                None,
                None,
                {
                    "answer": msg,
                    "sources": [],
                    "has_sufficient_context": False,
                    "needs_clarification": True,
                    "clarification_candidates": candidates,
                    "pending_clarification": pending_clarification,
                },
            )

        # Unrelated follow-up or new question -> discard stale clarification
        return ("stale", q_clean, q_clean, None)

    def _needs_contextual_rewrite(self, question: str) -> bool:
        q = (question or "").strip()
        if not q:
            return False
        if self._ANAPHOR_RE.search(q) or self._FOLLOWUP_START_RE.match(q):
            return True
        tokens = self.bm25_service._tokenize(q)
        has_id = bool(self.bm25_service.extract_query_identifiers(q))
        return len(tokens) <= 3 and not has_id

    def _deterministic_followup_subject(self, chat_history: list) -> str:
        """Extract latest concrete identifier or key terms from recent turns."""
        if not chat_history:
            return ""
        stopwords = {
            "a", "an", "and", "are", "as", "at", "be", "by", "can", "could", "did",
            "do", "does", "for", "from", "had", "has", "have", "how", "i", "in",
            "is", "it", "its", "know", "me", "more", "my", "no", "not", "of", "on",
            "or", "please", "tell", "that", "the", "their", "them", "these", "they",
            "this", "to", "uploaded", "documents", "document", "was", "were", "what",
            "when", "where", "which", "who", "why", "will", "with", "would", "yes",
            "you", "your", "about", "mention", "mentions", "information", "source"
        }
        for msg in reversed(chat_history[-6:]):
            text = (msg.get("content") or "").strip()
            if not text:
                continue
            if msg.get("role") == "user" and self._is_upload_date_intent(text):
                return "documents uploaded"
            ids = self.bm25_service.extract_query_identifiers(text)
            if ids:
                return ids[0]
            handles = re.findall(r"[@#][A-Za-z0-9_.-]{3,}", text)
            if handles:
                return handles[0]
            if msg.get("role") == "user":
                words = [w for w in self.bm25_service._tokenize(text) if w not in stopwords and len(w) > 2]
                if words:
                    return " ".join(words[:5])
        return ""

    async def _contextualize_followup(
        self,
        question: str,
        chat_history: list,
        time_context: dict = None,
    ) -> tuple[str, str]:
        """Rewrite context-dependent follow-ups into standalone retrieval queries."""
        if not chat_history or not self._needs_contextual_rewrite(question):
            return question, question

        norm_ctx = self._normalize_time_context(time_context)
        today = norm_ctx["today"]
        yesterday = (today - timedelta(days=1)).isoformat()
        tomorrow = (today + timedelta(days=1)).isoformat()
        day_before = (today - timedelta(days=2)).isoformat()

        recent = chat_history[-6:]
        subject_fallback = self._deterministic_followup_subject(recent)
        history_lines = []
        for m in recent:
            ts = str(m.get("created_at") or "").strip()
            ts_prefix = f"[{ts}] " if ts else ""
            history_lines.append(f"{ts_prefix}{m.get('role', 'user').capitalize()}: {(m.get('content') or '')[:300]}")
        history_text = "\n".join(history_lines)

        rewrite_prompt = (
            "Rewrite the Follow-up Question into a concise, self-contained document search query "
            "by replacing pronouns or omitted subjects ONLY with entities explicitly named in the "
            "Conversation History. Resolve relative dates against Current Date & Time "
            f"(today={today.isoformat()}, yesterday={yesterday}, tomorrow={tomorrow}, day before yesterday={day_before}) "
            "while preserving whether the user asks about uploaded files vs dates inside document content. "
            "Do NOT invent new entities. Output ONLY the rewritten query on one line.\n\n"
            f"{self._format_time_context_line(norm_ctx)}\n\n"
            f"Conversation History:\n{history_text}\n\n"
            f"Follow-up Question: {question}\n"
            "Standalone Query:"
        )
        rewritten = ""
        try:
            provider = self._get_provider()
            candidate = await asyncio.to_thread(provider.generate, rewrite_prompt, 80, 0.0)
            candidate_line = (candidate or "").strip().splitlines()[0].strip().strip('"\'')
            invalid_markers = ("[cited_sources", "[no_citations]", "[clarification_needed", "[source ")
            if (
                candidate_line
                and candidate_line.lower() != question.strip().lower()
                and len(candidate_line.split()) <= 30
                and not any(m in candidate_line.lower() for m in invalid_markers)
            ):
                rewritten = candidate_line
        except Exception:
            rewritten = ""

        if not rewritten:
            if not subject_fallback:
                return question, question
            rewritten = f"{subject_fallback} {question}".strip()

        prompt_q = f"{question} (Contextualized query from conversation: {rewritten})"
        return rewritten, prompt_q

    @staticmethod
    def _filter_grounded_candidates(candidates: list[str], chunks: list[dict]) -> list[str]:
        """Keep only candidates explicitly present in retrieved document chunks or titles."""
        if not candidates or not chunks:
            return []
        haystack = " ".join(
            f"{c.get('text', '')} {c.get('document_title', '')} {(c.get('metadata') or {}).get('title', '')}"
            for c in chunks
        ).lower()
        grounded = []
        for cand in candidates:
            clean = cand.strip()
            if not clean:
                continue
            core = clean.lower().lstrip("@#_")
            if clean.lower() in haystack or (len(core) >= 3 and core in haystack):
                if clean not in grounded:
                    grounded.append(clean)
        return grounded[:5]

    def build_prompt(
        self,
        question: str,
        context: str,
        chat_history: list = None,
        allow_clarification: bool = True,
        multi_doc_mode: bool = False,
        time_context: dict = None,
    ) -> str:
        """Build the full prompt for the LLM with context, history, time context, and question."""
        norm_ctx = self._normalize_time_context(time_context)
        time_section = f"\n{self._format_time_context_line(norm_ctx)}"

        history_section = ""
        if chat_history and len(chat_history) > 0:
            history_lines = []
            for msg in chat_history[-6:]:  # Last 6 messages for context
                role = msg.get('role', 'user').capitalize()
                content = msg.get('content', '')
                ts = str(msg.get('created_at') or '').strip()
                ts_prefix = f"[{ts}] " if ts else ""
                history_lines.append(f"{ts_prefix}{role}: {content}")
            history_section = f"\n\nPrevious Conversation:\n" + "\n".join(history_lines)

        clarification_rule = ""
        if allow_clarification:
            clarification_rule = (
                "\n- If the user asks an underspecified or ambiguous question (e.g., asking for 'the vendor', 'the account', or a person) "
                "and the provided sources mention multiple distinct competing entities/parties that could answer it without specifying which one, "
                "do NOT guess one arbitrarily. Instead, ask a concise clarification question listing ONLY the exact candidate names from the context, "
                "and end on a new line with [CLARIFICATION_NEEDED: <candidate 1> | <candidate 2>] and [NO_CITATIONS]."
            )

        multi_doc_rule = ""
        if multi_doc_mode:
            multi_doc_rule = (
                "\n- When answering broad category, inventory, or multi-document summary requests, explicitly cover every relevant document present in the provided sources "
                "and cite each document individually with its inline [Source N] tag. Never rely on titles alone if the source text does not support a claim."
            )

        prompt = f"""You are DocuWise AI, an intelligent document assistant. Answer the user's question based ONLY on the provided document context below. Do NOT use external or general knowledge that is not explicitly present in the sources.

Rules:
- Only state facts directly supported by the provided context.
- Cite the exact supporting source tag inline after each factual claim using bracketed tags such as [Source 1] or [Source 2].
- Use Current Date & Time below to interpret relative date references (such as today, yesterday, tomorrow, or whether a date mentioned in a document is in the past or upcoming). Distinguish a document's upload date from dates mentioned inside its content.
- Distinguish government-issued identity cards (Aadhaar, PAN, Passport, Voter ID, Driving License) from government-issued certificates (domicile, residence, caste, income, birth certificates). If the user asks about a government ID or identity card and the provided sources contain only a domicile, residence, caste, or income certificate, explicitly state that no government identity card was found; you may mention the related certificate only as a separate certificate with its [Source N] citation, and MUST NOT present or classify it as an identity card.
- If the context only partially answers the question, answer ONLY the supported portion with [Source N] citations, and clearly identify what information is missing from the uploaded documents.{clarification_rule}{multi_doc_rule}
- If NONE of the provided sources contain enough information to answer the question (including external general-knowledge or personal questions not mentioned in the documents), do NOT guess, do NOT cite unrelated sources, do NOT mention external websites or URLs, and do NOT include [Source N] tags. State clearly that the uploaded documents do not contain sufficient information to answer this question, and end with [NO_CITATIONS].
- Otherwise, end your response on a new line with [CITED_SOURCES: <comma-separated source numbers>] listing ONLY the source numbers that directly support your answer (for example: [CITED_SOURCES: 1]).
- If a source contains an OCR WARNING or note indicating low confidence, do NOT present its text as confirmed facts. You MUST explicitly warn the user that the information comes from a low-confidence or potentially unreliable OCR extraction and cannot be confirmed as accurate.
- Be concise and factual.
{time_section}

Document Context:
---
{context}
---
{history_section}

User Question: {question}

Answer:"""
        
        return prompt
    
    def build_sources(self, chunks: list[dict]) -> list[dict]:
        """Build source reference list from reranked chunks."""
        sources = []
        for chunk in chunks:
            meta = chunk.get('metadata', {})
            sources.append({
                'document_id': chunk.get('document_id', ''),
                'document_title': chunk.get('document_title', meta.get('title', 'Document')),
                'page_number': chunk.get('page_number'),
                'chunk_text': (chunk.get('text', '')[:200] + '...') if len(chunk.get('text', '')) > 200 else chunk.get('text', ''),
                'relevance_score': chunk.get('reranker_score', chunk.get('relevance_score', chunk.get('score', 0.0))),
                'ocr_quality_warning': meta.get('ocr_quality_warning', False)
            })
        return sources

    _ABSTENTION_PATTERNS = (
        "don't have enough information",
        "do not have enough information",
        "not contain enough information",
        "not contain sufficient information",
        "does not contain sufficient information",
        "do not contain sufficient information",
        "does not contain information",
        "do not contain information",
        "does not contain any information",
        "do not contain any information",
        "does not mention",
        "do not mention",
        "is not mentioned",
        "are not mentioned",
        "no mention of",
        "no information in the",
        "not provided in the",
        "not specified in the",
        "not stated in the",
        "cannot answer this question",
        "cannot be determined from the",
        "unable to answer",
        "insufficient information",
        "neither source",
        "none of the sources",
        "none of the provided sources",
        "no relevant information",
    )

    @staticmethod
    def _extract_citation_control(response: str) -> tuple[str, bool, list[int], list[str]]:
        """Extract [NO_CITATIONS], [CITED_SOURCES: ...], and [CLARIFICATION_NEEDED: ...] tags."""
        text = (response or "").strip()
        if not text:
            return "", True, [], []

        explicit_no_citations = bool(re.search(r'\[NO_CITATIONS\]', text, flags=re.IGNORECASE))
        tagged_indices: list[int] = []
        clarification_candidates: list[str] = []

        for match in re.finditer(r'\[CLARIFICATION_NEEDED:\s*([^\]]*)\]', text, flags=re.IGNORECASE):
            raw_cands = match.group(1).strip()
            parts = raw_cands.split('|') if '|' in raw_cands else raw_cands.split(',')
            for p in parts:
                cand = p.strip().strip('"\'`')
                if cand and cand not in clarification_candidates:
                    clarification_candidates.append(cand)
            explicit_no_citations = True

        for match in re.finditer(r'\[CITED_SOURCES:\s*([^\]]*)\]', text, flags=re.IGNORECASE):
            raw_list = match.group(1).strip()
            if not raw_list or raw_list.lower() == 'none':
                explicit_no_citations = True
            else:
                for num in re.findall(r'\d+', raw_list):
                    idx = int(num)
                    if idx not in tagged_indices:
                        tagged_indices.append(idx)

        clean_text = re.sub(r'\s*\[CLARIFICATION_NEEDED:[^\]]*\]\s*', ' ', text, flags=re.IGNORECASE)
        clean_text = re.sub(r'\s*\[NO_CITATIONS\]\s*', ' ', clean_text, flags=re.IGNORECASE)
        clean_text = re.sub(r'\s*\[CITED_SOURCES:[^\]]*\]\s*', ' ', clean_text, flags=re.IGNORECASE)
        clean_text = re.sub(r'[ \t]+\n', '\n', clean_text).strip()
        return clean_text, explicit_no_citations, tagged_indices, clarification_candidates

    _FULL_ABSTENTION_PATTERNS = (
        "don't have enough information",
        "do not have enough information",
        "does not contain sufficient information",
        "do not contain sufficient information",
        "neither source",
        "none of the sources",
        "none of the provided sources",
    )

    @classmethod
    def _is_refusal_sentence(cls, sentence: str) -> bool:
        lower = (sentence or "").strip().lower()
        return any(pat in lower for pat in cls._ABSTENTION_PATTERNS)

    @classmethod
    def _is_full_abstention(cls, clean_answer: str) -> bool:
        """Return True when the entire answer abstains rather than providing partial evidence."""
        text = (clean_answer or "").strip()
        if not text:
            return True

        lower_text = text.lower()
        if any(pat in lower_text for pat in cls._FULL_ABSTENTION_PATTERNS):
            return True

        sentences = [s.strip() for s in re.split(r'(?<=[.!?])\s+|\n+', text) if s.strip()]
        if not sentences:
            return True

        refusal_count = sum(1 for s in sentences if cls._is_refusal_sentence(s))
        if refusal_count == 0:
            return False

        # If every substantive sentence is a refusal, treat as full abstention
        affirmative = [s for s in sentences if not cls._is_refusal_sentence(s)]
        return len(affirmative) == 0

    def _has_sufficient_context(
        self,
        cited_chunks: list[dict],
        clean_answer: str,
        explicit_no_citations: bool = False
    ) -> bool:
        """Determine whether the generated answer is grounded in actual cited supporting chunks."""
        if explicit_no_citations or not cited_chunks:
            return False
        if self._is_full_abstention(clean_answer):
            return False
        return True

    _EXTERNAL_URL_RE = re.compile(
        r"(?:https?://[^\s)\]}>\"']+|www\.[^\s)\]}>\"']+|(?<![@\w.-])(?:[a-z0-9-]+\.)+(?:gov\.in|nic\.in|ac\.in|co\.in|org\.in|gov|edu|org|com|net|io)\b(?:/[^\s)\]}>\"']*)?)",
        flags=re.IGNORECASE,
    )
    _BRACKET_SOURCE_RE = re.compile(
        r"\[(?:Sources?\s+\d+(?:\s*,\s*(?:Sources?\s+)?\d+)*)\]",
        flags=re.IGNORECASE,
    )
    _DEFAULT_ABSTENTION_ANSWER = (
        "I don't have enough information in the uploaded documents to answer this question. "
        "Please upload relevant documents or ask a question about their contents."
    )

    @classmethod
    def _remap_and_strip_source_tags(cls, text: str, index_map: dict[int, int]) -> str:
        """Remap cited [Source N] tags to contiguous 1..M indices and strip unbacked/duplicate tags."""
        def _replace(match: re.Match) -> str:
            if not index_map:
                return ""
            nums = [int(n) for n in re.findall(r"\d+", match.group(0))]
            mapped = []
            for n in nums:
                if n in index_map:
                    new_n = index_map[n]
                    if new_n not in mapped:
                        mapped.append(new_n)
            if not mapped:
                return ""
            if len(mapped) == 1:
                return f"[Source {mapped[0]}]"
            return f"[Sources {', '.join(str(k) for k in mapped)}]"

        cleaned = cls._BRACKET_SOURCE_RE.sub(_replace, text or "")
        if not index_map:
            cleaned = re.sub(
                r"\(\s*Sources?\s+\d+(?:\s*(?:,|and)\s*(?:Sources?\s+)?\d+)*\s*\)",
                "",
                cleaned,
                flags=re.IGNORECASE,
            )
        else:
            # Remap any unbracketed 'Source N' mentions that survived outside brackets
            def _replace_bare(m: re.Match) -> str:
                n = int(m.group(2))
                if n in index_map:
                    return f"{m.group(1)} {index_map[n]}"
                return m.group(0)

            cleaned = re.sub(r"(?<!\[)\b(Source)\s+(\d+)\b", _replace_bare, cleaned, flags=re.IGNORECASE)
            # Collapse repeated consecutive identical [Source N] tags
            cleaned = re.sub(r"(\[Source \d+\])(?:\s*\1)+", r"\1", cleaned)
        cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
        cleaned = re.sub(r"\s+([.,;:!?])", r"\1", cleaned)
        cleaned = re.sub(r"[ \t]+\n", "\n", cleaned)
        return cleaned.strip()

    @classmethod
    def _contains_unsupported_external_url(cls, text: str, cited_chunks: list[dict]) -> bool:
        """Return True if text mentions an external URL/domain absent from supporting cited chunks."""
        matches = cls._EXTERNAL_URL_RE.findall(text or "")
        if not matches:
            return False
        if not cited_chunks:
            return True
        corpus_text = " ".join(
            f"{c.get('text', '')} {c.get('document_title', '')} {(c.get('metadata') or {}).get('title', '')}"
            for c in cited_chunks
        ).lower()
        for raw_url in matches:
            normalized = raw_url.lower().rstrip(".,;:!?")
            bare_host = re.sub(r"^https?://", "", normalized).split("/")[0]
            if normalized not in corpus_text and bare_host not in corpus_text:
                return True
        return False

    @classmethod
    def _sanitize_and_align_citations(
        cls,
        clean_answer: str,
        cited_indices: list[int],
        reranked_chunks: list[dict],
        has_sufficient_context: bool,
    ) -> tuple[str, list[int]]:
        """Sanitize URLs/dangling tags and remap surviving [Source N] citations to 1..M contiguously."""
        cited_chunks = [reranked_chunks[i - 1] for i in cited_indices] if has_sufficient_context else []

        # Step 1: Drop sentences containing ungrounded external URLs or (when abstaining) dangling claims
        lines = [ln.strip() for ln in (clean_answer or "").splitlines() if ln.strip()]
        kept_lines: list[str] = []
        dropped_any_url_sentence = False
        for line in lines:
            sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", line) if s.strip()]
            kept_sents: list[str] = []
            for sent in sentences:
                if cls._contains_unsupported_external_url(sent, cited_chunks):
                    dropped_any_url_sentence = True
                    continue
                if not has_sufficient_context:
                    sent_no_tags = cls._remap_and_strip_source_tags(sent, {})
                    if re.search(r"\bSources?\s+\d+\b", sent_no_tags, flags=re.IGNORECASE):
                        continue
                    if not cls._is_refusal_sentence(sent_no_tags):
                        continue
                    kept_sents.append(sent_no_tags)
                else:
                    kept_sents.append(sent)
            if kept_sents:
                kept_lines.append(" ".join(kept_sents))

        filtered_text = "\n".join(kept_lines).strip()
        if not has_sufficient_context:
            return (filtered_text or cls._DEFAULT_ABSTENTION_ANSWER), []

        if not filtered_text:
            return "", []

        # Step 2: If URL sanitization dropped a sentence citing one of the chunks, prune unreferenced chunk(s)
        aligned_indices = list(cited_indices)
        if dropped_any_url_sentence:
            surviving_inline = {
                int(n)
                for match in cls._BRACKET_SOURCE_RE.finditer(filtered_text)
                for n in re.findall(r"\d+", match.group(0))
            }
            if surviving_inline:
                aligned_indices = [idx for idx in aligned_indices if idx in surviving_inline]

        if not aligned_indices:
            return "", []

        # Step 3: Build contiguous 1..M remapping (e.g., [1, 2, 4] -> {1: 1, 2: 2, 4: 3})
        index_map = {orig_idx: new_idx for new_idx, orig_idx in enumerate(aligned_indices, start=1)}
        remapped_text = cls._remap_and_strip_source_tags(filtered_text, index_map)
        return remapped_text, aligned_indices

    @classmethod
    def _verify_citation_alignment(cls, final_answer: str, sources: list[dict]) -> bool:
        """Verify every [Source N] tag in final_answer strictly maps to 1..len(sources)."""
        if not final_answer or not sources or cls._is_full_abstention(final_answer):
            return False
        max_idx = len(sources)
        for match in cls._BRACKET_SOURCE_RE.finditer(final_answer):
            for num_str in re.findall(r"\d+", match.group(0)):
                num = int(num_str)
                if num < 1 or num > max_idx:
                    return False
        # Guard against unbracketed out-of-range Source N mentions in final answer
        for num_str in re.findall(r"\bSources?\s+(\d+)\b", final_answer, flags=re.IGNORECASE):
            num = int(num_str)
            if num < 1 or num > max_idx:
                return False
        return True

    def _resolve_cited_indices(self, response: str, chunks: List[Dict[str, Any]]) -> list[int]:
        """Resolve 1-based supporting chunk indices from control tags or affirmative inline citations."""
        if not chunks:
            return []

        clean_answer, explicit_no_citations, tagged_indices, _ = self._extract_citation_control(response)
        if explicit_no_citations or self._is_full_abstention(clean_answer):
            return []

        valid_indices: list[int] = []
        if tagged_indices:
            for idx in tagged_indices:
                if 1 <= idx <= len(chunks) and idx not in valid_indices:
                    valid_indices.append(idx)
        else:
            # Parse inline [Source N] / Source N mentions only from affirmative (non-refusal) sentences
            sentences = [s.strip() for s in re.split(r'(?<=[.!?])\s+|\n+', clean_answer) if s.strip()]
            for sent in sentences:
                if self._is_refusal_sentence(sent):
                    continue
                for num in re.findall(r'\[?Sources?\s+(\d+)\]?', sent, flags=re.IGNORECASE):
                    idx = int(num)
                    if 1 <= idx <= len(chunks) and idx not in valid_indices:
                        valid_indices.append(idx)

        return valid_indices

    def parse_citations(self, response: str, chunks: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """Return only the chunks that genuinely support the generated answer."""
        valid_indices = self._resolve_cited_indices(response, chunks)
        if valid_indices:
            return [chunks[idx - 1] for idx in valid_indices]
        return []
