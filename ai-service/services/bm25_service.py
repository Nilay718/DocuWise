from contextlib import contextmanager
from contextvars import ContextVar
from rank_bm25 import BM25Okapi
import math
import re
import threading
import unicodedata
from typing import Optional
from config import get_settings
from utils.logger import get_logger

logger = get_logger(__name__)

_request_corpus_cache: ContextVar[Optional[dict]] = ContextVar("bm25_request_corpus_cache", default=None)

class BM25Service:
    """BM25 keyword search index for hybrid retrieval.
    Maintains an in-memory index of document chunks."""
    
    _instance = None

    _STOPWORDS = frozenset({
        'a', 'about', 'also', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'by',
        'can', 'could', 'did', 'do', 'does', 'dont', 'for', 'from', 'give', 'got',
        'had', 'has', 'have', 'how', 'in', 'info', 'inform', 'is', 'it', 'its',
        'just', 'know', 'me', 'my', 'of', 'on', 'or', 'our', 'please', 'regarding',
        'some', 'tell', 'that', 'the', 'their', 'there', 'these', 'this', 'to',
        'want', 'was', 'were', 'what', 'when', 'where', 'which', 'who', 'why',
        'will', 'with', 'would', 'you', 'your'
    })
    
    @classmethod
    def get_instance(cls):
        """Get the singleton BM25Service instance."""
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance
    
    def __init__(self, vector_store=None, shared_qdrant: Optional[bool] = None):
        self._lock = threading.RLock()
        self._documents = {}  # doc_id -> list of chunks (local/memory mode)
        self._doc_owners = {}  # doc_id -> owner_id (local/memory mode)
        self._doc_workspaces = {}  # doc_id -> workspace_id (local/memory mode)
        self._index = None
        self._corpus = []  # flattened list of all chunks for BM25
        self._corpus_metadata = []  # parallel metadata array
        self._dirty = True  # flag to rebuild index
        self._vector_store = vector_store
        self._shared_qdrant_override = shared_qdrant

    def _get_vector_store(self):
        if self._vector_store is None:
            from services.vector_store import VectorStore
            self._vector_store = VectorStore()
        return self._vector_store

    def uses_qdrant_source(self) -> bool:
        """Return True when BM25 queries should read live scoped chunks from shared Qdrant."""
        if self._shared_qdrant_override is not None:
            return bool(self._shared_qdrant_override)
        settings = get_settings()
        backend = (getattr(settings, "BM25_BACKEND", "auto") or "auto").strip().lower()
        if backend == "qdrant":
            return True
        if backend == "memory":
            return False
        return (getattr(settings, "QDRANT_MODE", "local") or "local").strip().lower() == "server"

    @contextmanager
    def request_scope(self):
        """Per-request cache scope so spelling/search/candidate steps query Qdrant at most once per request."""
        existing = _request_corpus_cache.get()
        if existing is not None:
            yield existing
            return
        cache = {"by_id": {}, "by_owner": {}, "all_docs": None}
        token = _request_corpus_cache.set(cache)
        try:
            yield cache
        finally:
            _request_corpus_cache.reset(token)

    @staticmethod
    def _filter_chunks_by_owner(
        docs_by_id: dict,
        owner_id: Optional[str],
        workspace_id: Optional[str] = None,
        workspace_strict: bool = False,
    ) -> dict:
        target_owner = str(owner_id).strip() if owner_id else None
        target_ws = str(workspace_id).strip() if workspace_id else None
        if not target_owner and not target_ws:
            return docs_by_id or {}
        filtered = {}
        for doc_id, chunks in (docs_by_id or {}).items():
            owned_chunks = []
            for c in (chunks or []):
                if target_owner and str(c.get('owner_id') or '').strip() != target_owner:
                    continue
                c_ws_raw = c.get('workspace_id')
                c_ws = str(c_ws_raw).strip() if c_ws_raw is not None and str(c_ws_raw).strip() else None
                if target_ws:
                    if workspace_strict and c_ws != target_ws:
                        continue
                    if not workspace_strict and c_ws is not None and c_ws != target_ws:
                        continue
                owned_chunks.append(c)
            if owned_chunks:
                filtered[doc_id] = owned_chunks
        return filtered

    def _load_qdrant_documents(
        self,
        allowed_document_ids: Optional[list[str]] = None,
        owner_id: Optional[str] = None,
        workspace_id: Optional[str] = None,
        workspace_strict: bool = False,
    ) -> dict:
        if allowed_document_ids is not None and len(allowed_document_ids) == 0:
            return {}

        cache = _request_corpus_cache.get()
        vs = self._get_vector_store()

        if allowed_document_ids is None:
            normalized_owner = str(owner_id).strip() if owner_id else None
            if not normalized_owner:
                # Fail closed in shared Qdrant mode when neither owner_id nor document scope is given
                return {}
            if cache is not None and normalized_owner in cache["by_owner"]:
                docs = cache["by_owner"][normalized_owner]
            else:
                docs = vs.get_chunks_for_owner(normalized_owner)
                if cache is not None:
                    cache["by_owner"][normalized_owner] = docs
                    cache["by_id"].update(docs)
            return self._filter_chunks_by_owner(
                docs,
                owner_id=normalized_owner,
                workspace_id=workspace_id,
                workspace_strict=workspace_strict,
            )

        ordered_ids = list(dict.fromkeys(str(doc_id) for doc_id in allowed_document_ids if doc_id))
        if not ordered_ids:
            return {}

        if cache is not None:
            missing_ids = [doc_id for doc_id in ordered_ids if doc_id not in cache["by_id"]]
            if missing_ids:
                fetched = vs.get_chunks_for_documents(missing_ids)
                for doc_id in missing_ids:
                    cache["by_id"][doc_id] = fetched.get(doc_id, [])
            docs = {
                doc_id: cache["by_id"][doc_id]
                for doc_id in ordered_ids
                if cache["by_id"].get(doc_id)
            }
            return self._filter_chunks_by_owner(
                docs, owner_id=owner_id, workspace_id=workspace_id, workspace_strict=workspace_strict
            )

        docs = vs.get_chunks_for_documents(ordered_ids)
        return self._filter_chunks_by_owner(
            docs, owner_id=owner_id, workspace_id=workspace_id, workspace_strict=workspace_strict
        )

    def _build_bm25_components(self, documents_by_id: dict):
        """Build BM25Okapi + Lucene-positive IDF and parallel metadata for any document map."""
        corpus = []
        corpus_metadata = []

        for doc_id, chunks in (documents_by_id or {}).items():
            doc_id_str = str(doc_id)
            fallback_owner = self._doc_owners.get(doc_id_str)
            fallback_ws = self._doc_workspaces.get(doc_id_str)
            for chunk in chunks:
                text = chunk.get('text', '')
                if not text:
                    continue
                raw_ws = chunk.get('workspace_id') if chunk.get('workspace_id') is not None else fallback_ws
                norm_ws = str(raw_ws).strip() if raw_ws is not None and str(raw_ws).strip() else None
                corpus.append(self._tokenize(text))
                corpus_metadata.append({
                    'document_id': doc_id_str,
                    'owner_id': str(chunk['owner_id']) if chunk.get('owner_id') else fallback_owner,
                    'workspace_id': norm_ws,
                    'chunk_index': chunk.get('chunk_index', 0),
                    'page_number': chunk.get('page_number'),
                    'text': text,
                    'metadata': chunk.get('metadata', {})
                })

        if not corpus:
            return None, [], []

        index = BM25Okapi(corpus)
        # Apply Lucene-style strictly positive IDF so small corpora and terms
        # appearing in >= 50% of chunks never receive zero or negative IDF.
        n_docs = index.corpus_size
        doc_freq = {}
        for doc_tf in index.doc_freqs:
            for term in doc_tf:
                doc_freq[term] = doc_freq.get(term, 0) + 1
        for term in list(index.idf.keys()):
            freq = doc_freq.get(term, 0)
            index.idf[term] = math.log(1.0 + (n_docs - freq + 0.5) / (freq + 0.5))

        return index, corpus, corpus_metadata

    def _get_active_components(
        self,
        allowed_document_ids: Optional[list[str]] = None,
        owner_id: Optional[str] = None,
        workspace_id: Optional[str] = None,
        workspace_strict: bool = False,
    ):
        if self.uses_qdrant_source():
            docs_by_id = self._load_qdrant_documents(
                allowed_document_ids,
                owner_id=owner_id,
                workspace_id=workspace_id,
                workspace_strict=workspace_strict,
            )
            return self._build_bm25_components(docs_by_id)

        with self._lock:
            if self._dirty:
                self._rebuild_index()
            return self._index, self._corpus, self._corpus_metadata
    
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
            chunk_clean = chunk.strip('-/.*`~')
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
        owner_id: str = None,
        limit: int = 3,
        workspace_id: str = None,
        workspace_strict: bool = False,
    ) -> list[dict]:
        """
        Find near-match handles/codes inside allowed_document_ids/owner_id when an exact identifier
        or handle lookup misses (for example, 'nilayranjan_09' -> '@_nilayranjan_09').
        Strictly respects allowed_document_ids, owner_id, and workspace_id ownership filtering.
        """
        if allowed_document_ids is not None and len(allowed_document_ids) == 0:
            return []

        index, corpus, corpus_metadata = self._get_active_components(
            allowed_document_ids,
            owner_id=owner_id,
            workspace_id=workspace_id,
            workspace_strict=workspace_strict,
        )
        if not corpus_metadata or index is None:
            return []

        query_tokens = [
            t for t in self._tokenize(query)
            if self.is_identifier_token(t) or (len(t) >= 6 and '_' not in t and t.isalnum())
        ]
        if not query_tokens:
            return []

        allowed_set = set(allowed_document_ids) if allowed_document_ids is not None else None
        target_owner = str(owner_id) if owner_id else None
        target_ws = str(workspace_id).strip() if workspace_id else None
        surface_re = re.compile(r'[@#]?[A-Za-z0-9_][A-Za-z0-9_./-]{2,}')
        seen_candidates: dict[str, dict] = {}

        for meta in corpus_metadata:
            doc_id = meta.get('document_id')
            if allowed_set is not None and doc_id not in allowed_set:
                continue
            if target_owner is not None and str(meta.get('owner_id') or '') != target_owner:
                continue
            if target_ws:
                m_ws = meta.get('workspace_id')
                if workspace_strict and m_ws != target_ws:
                    continue
                if not workspace_strict and m_ws is not None and m_ws != target_ws:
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
    
    def index_document(
        self,
        document_id: str,
        chunks: list[dict],
        owner_id: Optional[str] = None,
        workspace_id: Optional[str] = None,
    ):
        """Add document chunks to the BM25 index."""
        if self.uses_qdrant_source():
            return
        with self._lock:
            doc_key = str(document_id)
            if owner_id:
                self._doc_owners[doc_key] = str(owner_id)
            norm_ws = str(workspace_id).strip() if workspace_id else None
            if norm_ws:
                self._doc_workspaces[doc_key] = norm_ws
            stored_chunks = []
            for ch in (chunks or []):
                if isinstance(ch, dict):
                    ch_copy = ch.copy()
                    if owner_id and not ch_copy.get('owner_id'):
                        ch_copy['owner_id'] = str(owner_id)
                    if norm_ws and not ch_copy.get('workspace_id'):
                        ch_copy['workspace_id'] = norm_ws
                    stored_chunks.append(ch_copy)
                else:
                    stored_chunks.append(ch)
            self._documents[doc_key] = stored_chunks
            self._dirty = True
    
    def get_document_chunks(
        self,
        document_id: str,
        limit: int = 2,
        owner_id: Optional[str] = None,
        workspace_id: Optional[str] = None,
        workspace_strict: bool = False,
    ) -> list[dict]:
        """Return ordered indexed chunks for a specific document_id strictly scoped to owner_id and workspace_id."""
        doc_key = str(document_id)
        target_ws = str(workspace_id).strip() if workspace_id else None
        if self.uses_qdrant_source():
            docs = self._load_qdrant_documents(
                [doc_key],
                owner_id=owner_id,
                workspace_id=target_ws,
                workspace_strict=workspace_strict,
            )
            chunks = list(docs.get(doc_key, []))
        else:
            with self._lock:
                raw_chunks = list(self._documents.get(doc_key, []))
                fallback_owner = self._doc_owners.get(doc_key)
                fallback_ws = self._doc_workspaces.get(doc_key)
            target_owner = str(owner_id) if owner_id else None
            chunks = []
            for c in raw_chunks:
                if target_owner and str(c.get('owner_id') or fallback_owner or '') != target_owner:
                    continue
                c_ws_raw = c.get('workspace_id') if c.get('workspace_id') is not None else fallback_ws
                c_ws = str(c_ws_raw).strip() if c_ws_raw is not None and str(c_ws_raw).strip() else None
                if target_ws:
                    if workspace_strict and c_ws != target_ws:
                        continue
                    if not workspace_strict and c_ws is not None and c_ws != target_ws:
                        continue
                chunks.append(c)
        chunks.sort(key=lambda c: (c.get('chunk_index') is None, c.get('chunk_index') or 0))
        return [{
            'document_id': doc_key,
            'owner_id': c.get('owner_id'),
            'workspace_id': c.get('workspace_id'),
            'chunk_index': c.get('chunk_index', i),
            'page_number': c.get('page_number'),
            'text': c.get('text', ''),
            'metadata': c.get('metadata', {}),
            'score': 0.0,
        } for i, c in enumerate(chunks[:limit]) if c.get('text')]

    def remove_document(self, document_id: str):
        """Remove document from the index."""
        with self._lock:
            doc_key = str(document_id)
            self._doc_owners.pop(doc_key, None)
            self._doc_workspaces.pop(doc_key, None)
            if doc_key in self._documents:
                del self._documents[doc_key]
                self._dirty = True

    def backfill_workspace(self, owner_id: str, workspace_id: str, rebuild: bool = True) -> dict:
        """Stamp workspace_id onto in-memory BM25 chunks for owner_id without losing chunk state."""
        owner_str = str(owner_id or '').strip()
        target_ws = str(workspace_id or '').strip()
        if self.uses_qdrant_source():
            return {'updated_documents': 0, 'conflict': False, 'mode': 'qdrant_shared'}

        with self._lock:
            updated_docs = 0
            for doc_key, chunks in list(self._documents.items()):
                doc_owner = self._doc_owners.get(doc_key)
                belongs_to_owner = (doc_owner == owner_str) or any(
                    isinstance(c, dict) and str(c.get('owner_id') or '') == owner_str
                    for c in (chunks or [])
                )
                if not belongs_to_owner:
                    continue

                # Refuse to overwrite conflicting non-null workspace_id
                existing_doc_ws = self._doc_workspaces.get(doc_key)
                if existing_doc_ws and existing_doc_ws != target_ws:
                    return {'updated_documents': updated_docs, 'conflict': True, 'document_id': doc_key}
                for c in (chunks or []):
                    if isinstance(c, dict):
                        c_ws = c.get('workspace_id')
                        if c_ws is not None and str(c_ws).strip() and str(c_ws).strip() != target_ws:
                            return {'updated_documents': updated_docs, 'conflict': True, 'document_id': doc_key}

                self._doc_workspaces[doc_key] = target_ws
                changed = False
                for c in (chunks or []):
                    if isinstance(c, dict) and not c.get('workspace_id'):
                        c['workspace_id'] = target_ws
                        changed = True
                if changed or not existing_doc_ws:
                    updated_docs += 1

            if updated_docs > 0:
                self._dirty = True
            if rebuild and self._dirty:
                self._rebuild_index()
            return {'updated_documents': updated_docs, 'conflict': False, 'rebuilt': not self._dirty}

    def remove_documents(self, document_ids: list[str], rebuild: bool = True) -> dict:
        """Remove multiple documents from BM25 and optionally rebuild the index immediately."""
        if self.uses_qdrant_source():
            with self._lock:
                self._documents.clear()
                self._doc_owners.clear()
                self._doc_workspaces.clear()
                self._index = None
                self._corpus = []
                self._corpus_metadata = []
                self._dirty = False
            return {
                'removed_documents': len({str(d) for d in (document_ids or []) if d}),
                'remaining_documents': 0,
                'rebuilt': True,
            }

        with self._lock:
            target_ids = {str(doc_id) for doc_id in (document_ids or []) if doc_id}
            removed = 0
            for doc_id in target_ids:
                self._doc_owners.pop(doc_id, None)
                self._doc_workspaces.pop(doc_id, None)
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
        if self.uses_qdrant_source():
            total_chunks = sum(len(c) for c in (documents_by_id or {}).values())
            return {
                'indexed_documents': len(documents_by_id or {}),
                'indexed_chunks': total_chunks,
                'mode': 'qdrant_shared',
            }

        with self._lock:
            self._documents = dict(documents_by_id or {})
            self._doc_owners = {}
            self._doc_workspaces = {}
            for doc_id, chunks in self._documents.items():
                for chunk in (chunks or []):
                    if isinstance(chunk, dict):
                        if chunk.get('owner_id') and str(doc_id) not in self._doc_owners:
                            self._doc_owners[str(doc_id)] = str(chunk['owner_id'])
                        if chunk.get('workspace_id') and str(doc_id) not in self._doc_workspaces:
                            self._doc_workspaces[str(doc_id)] = str(chunk['workspace_id'])
            self._dirty = True
            self._rebuild_index()
            return {
                'indexed_documents': len(self._documents),
                'indexed_chunks': len(self._corpus),
            }
    
    def _rebuild_index(self):
        """Rebuild the BM25 index from all documents."""
        with self._lock:
            self._index, self._corpus, self._corpus_metadata = self._build_bm25_components(self._documents)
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
        allowed_document_ids: list[str] = None,
        owner_id: str = None,
        workspace_id: str = None,
        workspace_strict: bool = False,
    ) -> tuple[str, dict[str, str]]:
        """Resolve unambiguous OOV alphabetic typos against allowed_document_ids/owner_id/workspace_id only.

        Strictly preserves owner and workspace isolation, exact-match precedence, stopwords, and exact identifiers.
        """
        if not query or not query.strip():
            return query, {}
        if allowed_document_ids is not None and len(allowed_document_ids) == 0:
            return query, {}

        normalized_query = unicodedata.normalize('NFKC', query)

        index, corpus, corpus_metadata = self._get_active_components(
            allowed_document_ids,
            owner_id=owner_id,
            workspace_id=workspace_id,
            workspace_strict=workspace_strict,
        )
        if index is None or not corpus:
            return query, {}

        allowed_set = set(allowed_document_ids) if allowed_document_ids is not None else None
        target_owner = str(owner_id) if owner_id else None
        target_ws = str(workspace_id).strip() if workspace_id else None
        owner_vocab: set[str] = set()
        for i, meta in enumerate(corpus_metadata):
            if allowed_set is not None and meta.get('document_id') not in allowed_set:
                continue
            if target_owner is not None and str(meta.get('owner_id') or '') != target_owner:
                continue
            if target_ws:
                m_ws = meta.get('workspace_id')
                if workspace_strict and m_ws != target_ws:
                    continue
                if not workspace_strict and m_ws is not None and m_ws != target_ws:
                    continue
            owner_vocab.update(index.doc_freqs[i].keys())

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

    def search(
        self,
        query: str,
        allowed_document_ids: list[str] = None,
        owner_id: str = None,
        top_k: int = 20,
        workspace_id: str = None,
        workspace_strict: bool = False,
    ) -> list[dict]:
        """Search using BM25 ranking."""
        if allowed_document_ids is not None and len(allowed_document_ids) == 0:
            return []

        index, corpus, corpus_metadata = self._get_active_components(
            allowed_document_ids,
            owner_id=owner_id,
            workspace_id=workspace_id,
            workspace_strict=workspace_strict,
        )
        if index is None or not corpus:
            return []

        tokenized_query = self._tokenize(query)
        if not tokenized_query:
            return []

        meaningful_tokens = [t for t in tokenized_query if t not in self._STOPWORDS]
        effective_query = meaningful_tokens or tokenized_query

        scores = index.get_scores(effective_query)
        identifier_tokens = self.extract_query_identifiers(query)

        allowed_set = set(allowed_document_ids) if allowed_document_ids is not None else None
        target_owner = str(owner_id) if owner_id else None
        target_ws = str(workspace_id).strip() if workspace_id else None

        # Build results with scores
        results = []
        exact_identifier_results = []
        for i, score in enumerate(scores):
            if score <= 0:
                continue
            meta = corpus_metadata[i]

            # Filter by allowed documents, mandatory owner, and additive workspace
            if allowed_set is not None and meta['document_id'] not in allowed_set:
                continue
            if target_owner is not None and str(meta.get('owner_id') or '') != target_owner:
                continue
            if target_ws:
                m_ws = meta.get('workspace_id')
                if workspace_strict and m_ws != target_ws:
                    continue
                if not workspace_strict and m_ws is not None and m_ws != target_ws:
                    continue

            item = {
                'document_id': meta['document_id'],
                'owner_id': meta.get('owner_id'),
                'workspace_id': meta.get('workspace_id'),
                'chunk_index': meta['chunk_index'],
                'page_number': meta['page_number'],
                'text': meta['text'],
                'metadata': meta.get('metadata', {}),
                'score': float(score)
            }
            results.append(item)

            if identifier_tokens:
                chunk_terms = index.doc_freqs[i]
                if any(tok in chunk_terms for tok in identifier_tokens):
                    exact_identifier_results.append(item)

        # When the query names explicit code/identifier tokens, never silently degrade
        # to sub-token partial matches (e.g. 'TEST-9900-0001' -> 'test') if the exact code misses.
        if identifier_tokens:
            results = exact_identifier_results

        # Sort by score descending
        results.sort(key=lambda x: x['score'], reverse=True)
        return results[:top_k]
