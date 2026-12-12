from rank_bm25 import BM25Okapi
import math
import re
import threading
import unicodedata
from typing import Optional
from utils.logger import get_logger

logger = get_logger(__name__)

class BM25Service:
    """BM25 keyword search index for hybrid retrieval.
    Maintains an in-memory index of document chunks."""
    
    _instance = None

    _STOPWORDS = frozenset({
        'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'do', 'does', 'for',
        'from', 'has', 'have', 'how', 'in', 'is', 'it', 'its', 'know', 'of',
        'on', 'or', 'that', 'the', 'their', 'there', 'these', 'this', 'to',
        'was', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will',
        'with', 'you', 'your'
    })
    
    @classmethod
    def get_instance(cls):
        """Get the singleton BM25Service instance."""
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance
    
    def __init__(self):
        self._lock = threading.RLock()
        self._documents = {}  # doc_id -> list of chunks
        self._index = None
        self._corpus = []  # flattened list of all chunks for BM25
        self._corpus_metadata = []  # parallel metadata array
        self._dirty = True  # flag to rebuild index
    
    def _tokenize(self, text: str) -> list[str]:
        """Unicode-safe and code-preserving tokenizer.
        Preserves combining marks (e.g. Devanagari vowel matras) and compound
        document identifiers (e.g. KNIT/CSE/2026/01, TEST-9900-0001) alongside
        their component tokens.
        """
        if not text:
            return []
        text = unicodedata.normalize('NFKC', text).lower()
        tokens = []
        raw_chunks = re.findall(r'[^\s,;:"\'()\[\]{}!?<>]+', text)
        for chunk in raw_chunks:
            chunk_clean = chunk.strip('-/.')
            if not chunk_clean:
                continue
            sub_words = []
            buf = []
            for ch in chunk_clean:
                cat = unicodedata.category(ch)
                if ch.isalnum() or ch == '_' or cat in ('Mn', 'Mc'):
                    buf.append(ch)
                else:
                    if buf:
                        sub_words.append(''.join(buf))
                        buf = []
            if buf:
                sub_words.append(''.join(buf))

            if len(sub_words) > 1 and any(sep in chunk_clean for sep in ('-', '/', '.')):
                tokens.append(chunk_clean)
                tokens.extend(sub_words)
            else:
                tokens.extend(sub_words)
        return tokens

    @staticmethod
    def is_identifier_token(token: str) -> bool:
        """Return True if token looks like an explicit document code or ID."""
        if not token:
            return False
        has_code_sep = '/' in token or '_' in token or ('-' in token and any(c.isdigit() for c in token))
        has_mixed_alnum = (
            any(c.isalpha() for c in token)
            and any(c.isdigit() for c in token)
            and len(token) >= 5
        )
        return has_code_sep or has_mixed_alnum

    def extract_query_identifiers(self, query: str) -> list[str]:
        """Extract explicit compound/alphanumeric code tokens from a query."""
        tokens = self._tokenize(query)
        return [t for t in tokens if self.is_identifier_token(t)]

    def find_identifier_candidates(
        self,
        query: str,
        allowed_document_ids: list[str] = None,
        limit: int = 3
    ) -> list[dict]:
        """
        Find near-match handles/codes inside allowed_document_ids when an exact identifier
        or handle lookup misses (for example, 'nilayranjan_09' -> '@_nilayranjan_09').
        Strictly respects allowed_document_ids ownership filtering.
        """
        if allowed_document_ids is not None and len(allowed_document_ids) == 0:
            return []

        with self._lock:
            if self._dirty:
                self._rebuild_index()

            if not self._corpus_metadata:
                return []

            query_tokens = [
                t for t in self._tokenize(query)
                if self.is_identifier_token(t) or (len(t) >= 6 and '_' not in t and t.isalnum())
            ]
            if not query_tokens:
                return []

            allowed_set = set(allowed_document_ids) if allowed_document_ids is not None else None
            surface_re = re.compile(r'[@#]?[A-Za-z0-9_][A-Za-z0-9_./-]{2,}')
            seen_candidates: dict[str, dict] = {}

            for meta in self._corpus_metadata:
                doc_id = meta.get('document_id')
                if allowed_set is not None and doc_id not in allowed_set:
                    continue

                text = meta.get('text', '')
                if not text:
                    continue

                for raw_tok in surface_re.findall(text):
                    raw_clean = raw_tok.rstrip('.,;:!?)]}\'"')
                    if not raw_clean:
                        continue
                    raw_lower = raw_clean.lower()
                    cand_core = raw_lower.lstrip('@#_')
                    if len(cand_core) < 4:
                        continue

                    for q_tok in query_tokens:
                        q_lower = q_tok.lower()
                        q_core = q_lower.lstrip('@#_')
                        if len(q_core) < 4:
                            continue
                        if raw_lower == q_lower:
                            continue

                        is_near_match = (
                            cand_core == q_core
                            or (
                                self.is_identifier_token(q_tok)
                                and len(q_core) >= 6
                                and (
                                    cand_core.startswith(q_core)
                                    or cand_core.endswith(q_core)
                                    or f"_{q_core}" in raw_lower
                                )
                            )
                        )
                        if is_near_match and raw_lower not in seen_candidates:
                            seen_candidates[raw_lower] = {
                                'candidate': raw_clean,
                                'document_id': doc_id,
                                'page_number': meta.get('page_number'),
                            }
                            if len(seen_candidates) >= limit:
                                return list(seen_candidates.values())

            return list(seen_candidates.values())
    
    def index_document(self, document_id: str, chunks: list[dict]):
        """Add document chunks to the BM25 index."""
        with self._lock:
            self._documents[document_id] = chunks
            self._dirty = True
    
    def get_document_chunks(self, document_id: str, limit: int = 2) -> list[dict]:
        """Return ordered indexed chunks for a specific document_id."""
        with self._lock:
            chunks = list(self._documents.get(str(document_id), []))
        chunks.sort(key=lambda c: (c.get('chunk_index') is None, c.get('chunk_index') or 0))
        return [{
            'document_id': str(document_id),
            'chunk_index': c.get('chunk_index', i),
            'page_number': c.get('page_number'),
            'text': c.get('text', ''),
            'metadata': c.get('metadata', {}),
            'score': 0.0,
        } for i, c in enumerate(chunks[:limit]) if c.get('text')]

    def remove_document(self, document_id: str):
        """Remove document from the index."""
        with self._lock:
            if document_id in self._documents:
                del self._documents[document_id]
                self._dirty = True

    def remove_documents(self, document_ids: list[str], rebuild: bool = True) -> dict:
        """Remove multiple documents from BM25 and optionally rebuild the index immediately."""
        with self._lock:
            target_ids = {str(doc_id) for doc_id in (document_ids or []) if doc_id}
            removed = 0
            for doc_id in target_ids:
                if doc_id in self._documents:
                    del self._documents[doc_id]
                    removed += 1

            if removed > 0:
                self._dirty = True

            if rebuild and self._dirty:
                self._rebuild_index()

            remaining = sum(1 for doc_id in target_ids if doc_id in self._documents)
            return {
                'removed_documents': removed,
                'remaining_documents': remaining,
                'rebuilt': not self._dirty,
            }

    def rebuild_from_documents(self, documents_by_id: dict) -> dict:
        """Replace in-memory BM25 corpus from an authoritative document-chunk mapping and rebuild."""
        with self._lock:
            self._documents = dict(documents_by_id or {})
            self._dirty = True
            self._rebuild_index()
            return {
                'indexed_documents': len(self._documents),
                'indexed_chunks': len(self._corpus),
            }
    
    def _rebuild_index(self):
        """Rebuild the BM25 index from all documents."""
        with self._lock:
            self._corpus = []
            self._corpus_metadata = []
            
            for doc_id, chunks in self._documents.items():
                for chunk in chunks:
                    self._corpus.append(self._tokenize(chunk['text']))
                    self._corpus_metadata.append({
                        'document_id': doc_id,
                        'chunk_index': chunk.get('chunk_index', 0),
                        'page_number': chunk.get('page_number'),
                        'text': chunk['text'],
                        'metadata': chunk.get('metadata', {})
                    })
            
            if self._corpus:
                self._index = BM25Okapi(self._corpus)
                # Apply Lucene-style strictly positive IDF so small corpora and terms
                # appearing in >= 50% of chunks never receive zero or negative IDF.
                n_docs = self._index.corpus_size
                doc_freq = {}
                for doc_tf in self._index.doc_freqs:
                    for term in doc_tf:
                        doc_freq[term] = doc_freq.get(term, 0) + 1
                for term in list(self._index.idf.keys()):
                    freq = doc_freq.get(term, 0)
                    self._index.idf[term] = math.log(1.0 + (n_docs - freq + 0.5) / (freq + 0.5))
            else:
                self._index = None
            
            self._dirty = False
    
    @staticmethod
    def _damerau_levenshtein(a: str, b: str, max_dist: int) -> int:
        """Compute restricted Damerau-Levenshtein distance bounded by max_dist."""
        if a == b:
            return 0
        len_a, len_b = len(a), len(b)
        if abs(len_a - len_b) > max_dist:
            return max_dist + 1

        prev2 = None
        prev1 = list(range(len_b + 1))
        for i in range(1, len_a + 1):
            curr = [i] + [0] * len_b
            row_min = curr[0]
            ai = a[i - 1]
            for j in range(1, len_b + 1):
                bj = b[j - 1]
                cost = 0 if ai == bj else 1
                val = min(
                    prev1[j] + 1,
                    curr[j - 1] + 1,
                    prev1[j - 1] + cost,
                )
                if i > 1 and j > 1 and ai == b[j - 2] and a[i - 2] == bj:
                    val = min(val, prev2[j - 2] + 1)
                curr[j] = val
                if val < row_min:
                    row_min = val
            if row_min > max_dist:
                return max_dist + 1
            prev2 = prev1
            prev1 = curr
        return prev1[len_b]

    @staticmethod
    def _alpha_script(token: str) -> Optional[str]:
        """Return dominant script if token is pure same-script alphabetic text (length >= 4), else None.
        Supports Unicode combining marks (e.g. Devanagari vowel signs) while excluding digits and separators.
        """
        if not token or len(token) < 4:
            return None
        scripts = set()
        letter_count = 0
        for ch in token:
            cat = unicodedata.category(ch)
            if ch == '_' or ch in ('-', '/', '.') or ch.isdigit() or cat.startswith('N'):
                return None
            if cat.startswith('L'):
                letter_count += 1
                uname = unicodedata.name(ch, '')
                scripts.add(uname.split()[0] if uname else 'OTHER')
            elif cat in ('Mn', 'Mc'):
                continue
            else:
                return None
        if len(scripts) != 1 or letter_count < 3:
            return None
        return next(iter(scripts))

    def resolve_query_spelling(
        self,
        query: str,
        allowed_document_ids: list[str] = None
    ) -> tuple[str, dict[str, str]]:
        """Resolve unambiguous OOV alphabetic typos against allowed_document_ids only.

        Strictly preserves owner isolation (never inspects other users' documents),
        exact-match precedence, stopwords, and exact identifiers/codes.
        """
        if not query or not query.strip():
            return query, {}
        if allowed_document_ids is not None and len(allowed_document_ids) == 0:
            return query, {}

        normalized_query = unicodedata.normalize('NFKC', query)

        with self._lock:
            if self._dirty:
                self._rebuild_index()

            if self._index is None or not self._corpus:
                return query, {}

            allowed_set = set(allowed_document_ids) if allowed_document_ids is not None else None
            owner_vocab: set[str] = set()
            for i, meta in enumerate(self._corpus_metadata):
                if allowed_set is not None and meta.get('document_id') not in allowed_set:
                    continue
                owner_vocab.update(self._index.doc_freqs[i].keys())

            if not owner_vocab:
                return query, {}

            vocab_by_script: dict[str, list[str]] = {}
            for vtok in owner_vocab:
                vscript = self._alpha_script(vtok)
                if vscript:
                    vocab_by_script.setdefault(vscript, []).append(vtok)

            replacements: dict[str, str] = {}
            span_replacements: list[tuple[int, int, str]] = []

            for match in re.finditer(r'[^\s,;:"\'()\[\]{}!?<>]+', normalized_query):
                raw_span = match.group(0)
                raw_tok = raw_span.strip('-/.')
                if not raw_tok:
                    continue
                lead_trim = len(raw_span) - len(raw_span.lstrip('-/.'))
                trail_trim = len(raw_span) - len(raw_span.rstrip('-/.'))
                span_start = match.start() + lead_trim
                span_end = match.end() - trail_trim
                tok = raw_tok.lower()
                if (
                    tok in self._STOPWORDS
                    or tok in owner_vocab
                    or self.is_identifier_token(tok)
                ):
                    continue

                tok_script = self._alpha_script(tok)
                if not tok_script:
                    continue

                if tok in replacements:
                    cand = replacements[tok]
                else:
                    tok_len = len(tok)
                    # Conservative bounds: dist<=1 for len 4..6; allow dist<=2 only for longer tokens (>=7).
                    max_dist = 1 if tok_len <= 6 else 2
                    candidates_pool = vocab_by_script.get(tok_script, [])
                    dist1_matches: list[str] = []
                    dist2_matches: list[str] = []

                    for cand_tok in candidates_pool:
                        if abs(len(cand_tok) - tok_len) > max_dist:
                            continue
                        if tok_len == 4:
                            # Guard short 4-char tokens against cross-prefix false positives (e.g. gita vs sita).
                            same_prefix = cand_tok[0] == tok[0]
                            head_swap = len(cand_tok) >= 2 and cand_tok[0] == tok[1] and cand_tok[1] == tok[0]
                            if not (same_prefix or head_swap):
                                continue

                        d = self._damerau_levenshtein(tok, cand_tok, max_dist)
                        if d == 1:
                            dist1_matches.append(cand_tok)
                        elif d == 2 and tok_len >= 7 and len(cand_tok) >= 6 and cand_tok[0] == tok[0]:
                            dist2_matches.append(cand_tok)

                    if dist1_matches:
                        best_matches = dist1_matches
                    elif dist2_matches:
                        best_matches = dist2_matches
                    else:
                        best_matches = []

                    # Refuse to guess silently if multiple equally plausible candidates exist.
                    if len(best_matches) != 1:
                        continue

                    cand = best_matches[0]
                    replacements[tok] = cand

                formatted = cand.capitalize() if (tok_script == 'LATIN' and raw_tok[:1].isupper()) else cand
                span_replacements.append((span_start, span_end, formatted))

            if not span_replacements:
                return query, {}

            parts = []
            cursor = 0
            for start, end, rep in span_replacements:
                parts.append(normalized_query[cursor:start])
                parts.append(rep)
                cursor = end
            parts.append(normalized_query[cursor:])
            return ''.join(parts), replacements

    def search(self, query: str, allowed_document_ids: list[str] = None, top_k: int = 20) -> list[dict]:
        """Search using BM25 ranking."""
        if allowed_document_ids is not None and len(allowed_document_ids) == 0:
            return []

        with self._lock:
            if self._dirty:
                self._rebuild_index()
            
            if self._index is None or not self._corpus:
                return []
            
            tokenized_query = self._tokenize(query)
            if not tokenized_query:
                return []

            meaningful_tokens = [t for t in tokenized_query if t not in self._STOPWORDS]
            effective_query = meaningful_tokens or tokenized_query

            scores = self._index.get_scores(effective_query)
            identifier_tokens = self.extract_query_identifiers(query)
            
            # Build results with scores
            results = []
            exact_identifier_results = []
            for i, score in enumerate(scores):
                if score <= 0:
                    continue
                meta = self._corpus_metadata[i]
                
                # Filter by allowed documents
                if allowed_document_ids is not None and meta['document_id'] not in allowed_document_ids:
                    continue

                item = {
                    'document_id': meta['document_id'],
                    'chunk_index': meta['chunk_index'],
                    'page_number': meta['page_number'],
                    'text': meta['text'],
                    'metadata': meta.get('metadata', {}),
                    'score': float(score)
                }
                results.append(item)

                if identifier_tokens:
                    chunk_terms = self._index.doc_freqs[i]
                    if any(tok in chunk_terms for tok in identifier_tokens):
                        exact_identifier_results.append(item)

            # When the query names explicit code/identifier tokens, never silently degrade
            # to sub-token partial matches (e.g. 'TEST-9900-0001' -> 'test') if the exact code misses.
            if identifier_tokens:
                results = exact_identifier_results
            
            # Sort by score descending
            results.sort(key=lambda x: x['score'], reverse=True)
            return results[:top_k]
