import re
from typing import Optional
from utils.logger import get_logger

logger = get_logger(__name__)

_QUERY_STOPWORDS = frozenset({
    'a', 'about', 'also', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'by',
    'can', 'could', 'did', 'do', 'does', 'dont', 'for', 'from', 'give', 'got',
    'had', 'has', 'have', 'how', 'in', 'info', 'inform', 'information', 'is',
    'it', 'its', 'just', 'know', 'me', 'my', 'of', 'on', 'or', 'our', 'please',
    'regarding', 'some', 'tell', 'that', 'the', 'their', 'there', 'these',
    'this', 'to', 'want', 'was', 'were', 'what', 'when', 'where', 'which',
    'who', 'why', 'will', 'with', 'would', 'you', 'your',
})

_METRIC_TERMS = frozenset({
    'cgpa', 'gpa', 'sgpa', 'aggregate', 'percentage', 'percent', 'marks',
    'score', 'rank', 'salary', 'ctc', 'total', 'fee', 'amount', 'age', 'dob',
})


class RerankerService:
    """Cross-encoder reranking with deterministic evidence-aware lexical/field fallback."""

    MODEL_NAME = 'cross-encoder/ms-marco-MiniLM-L-6-v2'

    def __init__(self):
        self._model = None

    def _get_model(self):
        """Lazy-load the cross-encoder model."""
        if self._model is None:
            try:
                from sentence_transformers import CrossEncoder
                logger.info(f"Loading reranker model: {self.MODEL_NAME}")
                self._model = CrossEncoder(self.MODEL_NAME)
                logger.info("Reranker model loaded successfully")
            except Exception as e:
                logger.warning(f"Reranker model not available: {e}")
                self._model = False  # Mark as unavailable
        return self._model if self._model is not False else None

    @staticmethod
    def _tokenize(text: str) -> list[str]:
        return re.findall(r"[a-z0-9\u0900-\u097f]+(?:[/_-][a-z0-9\u0900-\u097f]+)*", (text or "").lower())

    @staticmethod
    def _has_explicit_gpa_pair(chunk_text: str) -> bool:
        """Detect lines/adjacent pairs explicitly reporting a non-percentage CGPA/GPA/SGPA value."""
        lines = [ln.strip().lower() for ln in (chunk_text or "").splitlines() if ln.strip()]
        for i, line in enumerate(lines):
            if not re.search(r"\b(?:cgpa|sgpa|gpa)\b", line):
                continue
            # Ignore composite percentage column headers like 'Marks in % / CGPA' or '% of Marks / CGPA'
            is_pct_header = '%' in line or 'percent' in line or 'aggregate' in line
            # Same-line GPA value
            for m in re.finditer(r"(\d+(?:\.\d+)?)(?:\s*/\s*(10(?:\.0+)?|4(?:\.0+)?))?", line):
                tail = line[m.end():]
                if re.match(r"\s*%", tail):
                    continue
                if m.group(2) or not is_pct_header:
                    return True
            # Two-line label -> value pattern (e.g. 'CGPA\n7.31/10') when line has no digits
            if not is_pct_header and not re.search(r"\d", line) and i + 1 < len(lines):
                next_line = lines[i + 1]
                m2 = re.match(r"^\s*(\d+(?:\.\d+)?)(?:\s*/\s*(10(?:\.0+)?|4(?:\.0+)?))?(.*)$", next_line)
                if m2 and not re.match(r"\s*%", m2.group(3) or ""):
                    return True
        return False

    @classmethod
    def _score_field_evidence(cls, query_terms: list[str], chunk_text: str) -> float:
        """Score exact key-value and unit alignment between queried metrics and chunk lines."""
        text_lower = (chunk_text or "").lower()
        if not text_lower:
            return 0.0

        bonus = 0.0
        q_set = set(query_terms)
        asks_gpa = bool(q_set & {'cgpa', 'gpa', 'sgpa'})
        asks_pct = bool(q_set & {'aggregate', 'percentage', 'percent', 'marks'})

        has_explicit_gpa_val = cls._has_explicit_gpa_pair(chunk_text)
        has_pct_aggregate_val = bool(
            re.search(
                r"\b(?:aggregate|percentage|marks)\b[^\n]{0,120}\b\d+(?:\.\d+)?\s*%",
                text_lower,
            )
        )

        if asks_gpa and not asks_pct:
            if has_explicit_gpa_val:
                bonus += 1.8
            elif has_pct_aggregate_val:
                # Header string 'Marks in % / CGPA' followed by '%' marks should rank behind explicit CGPA/10
                bonus -= 0.45

        if asks_pct:
            if has_pct_aggregate_val:
                bonus += 1.6
            if 'aggregate marks' in text_lower and re.search(r"\b\d+(?:\.\d+)?\s*%", text_lower):
                bonus += 0.5

        # General metric-to-value pairing bonus (any queried metric paired directly with numeric evidence)
        for m in (q_set & _METRIC_TERMS):
            if re.search(rf"\b{re.escape(m)}\b[^\n]{{0,60}}\d+(?:\.\d+)?", text_lower):
                bonus += 0.35

        return bonus

    def _fallback_rerank(
        self,
        query: str,
        candidates: list[dict],
        top_n: int,
        diversify: bool = False,
        max_per_doc: int = 2,
    ) -> list[dict]:
        """Score candidates deterministically using rank prior, query coverage, and field-value alignment."""
        raw_tokens = self._tokenize(query)
        meaningful_q = []
        for t in raw_tokens:
            if t not in _QUERY_STOPWORDS and len(t) >= 2 and t not in meaningful_q:
                meaningful_q.append(t)
        if not meaningful_q:
            meaningful_q = list(dict.fromkeys(raw_tokens))

        rescored: list[tuple[float, int, dict]] = []
        has_signal_diff = False

        for idx, cand in enumerate(candidates):
            text = cand.get('text') or ''
            title = cand.get('document_title') or (cand.get('metadata') or {}).get('title') or ''
            text_tokens = set(self._tokenize(text))
            combined_tokens = text_tokens | set(self._tokenize(title))

            rank_prior = 1.0 / (1.0 + idx * 0.25)
            text_hits = sum(1 for t in meaningful_q if t in text_tokens)
            combined_hits = sum(1 for t in meaningful_q if t in combined_tokens)
            coverage = (
                (0.75 * text_hits + 0.25 * combined_hits) / len(meaningful_q)
                if meaningful_q else 0.0
            )
            field_bonus = self._score_field_evidence(meaningful_q, text)
            if coverage > 0 or field_bonus != 0.0:
                has_signal_diff = True

            # Preserve gentle upstream rank tie-breaking when no query-specific differences exist
            score = rank_prior + coverage * 1.4 + field_bonus
            c_copy = cand.copy()
            c_copy['reranker_score'] = round(score, 6)
            rescored.append((score, idx, c_copy))

        if has_signal_diff:
            rescored.sort(key=lambda item: (-item[0], item[1]))
        ranked = [item[2] for item in rescored]

        if not diversify or max_per_doc <= 0 or len(ranked) <= top_n:
            return ranked[:top_n]

        # Diversity pass: cap repeated chunks per document before filling any remaining budget
        selected: list[dict] = []
        deferred: list[dict] = []
        per_doc_counts: dict[str, int] = {}
        for item in ranked:
            doc_id = str(item.get('document_id') or '')
            cnt = per_doc_counts.get(doc_id, 0)
            if cnt < max_per_doc:
                selected.append(item)
                per_doc_counts[doc_id] = cnt + 1
                if len(selected) >= top_n:
                    return selected
            else:
                deferred.append(item)

        for item in deferred:
            selected.append(item)
            if len(selected) >= top_n:
                break
        return selected

    def rerank(
        self,
        query: str,
        candidates: list[dict],
        top_n: int = 5,
        diversify: bool = False,
        max_per_doc: int = 2,
    ) -> list[dict]:
        """Rerank candidates using CrossEncoder or deterministic evidence-aware fallback."""
        if not candidates:
            return []

        model = self._get_model()
        if model is None:
            return self._fallback_rerank(
                query=query,
                candidates=candidates,
                top_n=top_n,
                diversify=diversify,
                max_per_doc=max_per_doc,
            )

        pairs = [(query, c['text']) for c in candidates]
        try:
            scores = model.predict(pairs)
            scored_copy = []
            for i, score in enumerate(scores):
                item = candidates[i].copy()
                item['reranker_score'] = float(score)
                scored_copy.append(item)
            reranked = sorted(scored_copy, key=lambda x: x.get('reranker_score', 0), reverse=True)
            if diversify and max_per_doc > 0 and len(reranked) > top_n:
                selected = []
                deferred = []
                counts: dict[str, int] = {}
                for item in reranked:
                    doc_id = str(item.get('document_id') or '')
                    if counts.get(doc_id, 0) < max_per_doc:
                        selected.append(item)
                        counts[doc_id] = counts.get(doc_id, 0) + 1
                        if len(selected) >= top_n:
                            return selected
                    else:
                        deferred.append(item)
                for item in deferred:
                    selected.append(item)
                    if len(selected) >= top_n:
                        break
                return selected
            return reranked[:top_n]
        except Exception as e:
            logger.warning(f"Reranking failed: {e}")
            return self._fallback_rerank(
                query=query,
                candidates=candidates,
                top_n=top_n,
                diversify=diversify,
                max_per_doc=max_per_doc,
            )

    def is_available(self) -> bool:
        return self._get_model() is not None
