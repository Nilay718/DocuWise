from qdrant_client import QdrantClient
from qdrant_client.models import (
    VectorParams, Distance, PointStruct,
    Filter, FieldCondition, MatchAny, MatchValue,
    FilterSelector
)
import uuid
from typing import Optional
from config import get_settings
from utils.logger import get_logger

logger = get_logger(__name__)

# Module-level singleton client to prevent concurrent access errors in local mode
_qdrant_client = None

def _get_shared_client() -> QdrantClient:
    """Get or create the shared QdrantClient singleton."""
    global _qdrant_client
    if _qdrant_client is None:
        settings = get_settings()
        if settings.QDRANT_MODE == 'local':
            _qdrant_client = QdrantClient(path=settings.QDRANT_PATH)
            logger.info(f"Connected to Qdrant (local mode) at {settings.QDRANT_PATH}")
        else:
            _qdrant_client = QdrantClient(url=settings.QDRANT_URL)
            logger.info(f"Connected to Qdrant (server mode) at {settings.QDRANT_URL}")
    return _qdrant_client

class VectorStore:
    """Manages vector storage using Qdrant for document chunk embeddings.
    Supports both local (embedded) and server modes."""
    
    def __init__(self):
        self._settings = get_settings()
    
    def _get_client(self) -> QdrantClient:
        return _get_shared_client()
    
    def ensure_collection(self):
        """Create the collection if it doesn't exist."""
        client = self._get_client()
        collection_name = self._settings.QDRANT_COLLECTION
        
        collections = [c.name for c in client.get_collections().collections]
        if collection_name not in collections:
            client.create_collection(
                collection_name=collection_name,
                vectors_config=VectorParams(
                    size=self._settings.EMBEDDING_DIMENSIONS,
                    distance=Distance.COSINE
                )
            )
            logger.info(f"Created collection: {collection_name}")
    
    def add_chunks(self, document_id: str, owner_id: str, chunks: list[dict], embeddings: list[list[float]]) -> list[str]:
        """Add document chunks with embeddings to the vector store."""
        client = self._get_client()
        points = []
        point_ids = []
        
        for i, (chunk, embedding) in enumerate(zip(chunks, embeddings)):
            point_id = str(uuid.uuid4())
            point_ids.append(point_id)
            
            points.append(PointStruct(
                id=point_id,
                vector=embedding,
                payload={
                    'document_id': document_id,
                    'owner_id': owner_id,
                    'chunk_index': chunk.get('chunk_index', i),
                    'page_number': chunk.get('page_number'),
                    'text': chunk['text'],
                    'metadata': chunk.get('metadata', {})
                }
            ))
        
        client.upsert(
            collection_name=self._settings.QDRANT_COLLECTION,
            points=points
        )
        
        return point_ids
    
    def search(
        self,
        query_embedding: list[float],
        allowed_document_ids: list[str] = None,
        owner_id: str = None,
        top_k: int = 20,
        score_threshold: Optional[float] = None
    ) -> list[dict]:
        """Search for similar chunks with permission pre-filtering and optional score threshold."""
        # If an empty list is explicitly passed, the user has no accessible documents
        if allowed_document_ids is not None and len(allowed_document_ids) == 0:
            return []
        
        client = self._get_client()
        
        # Build filter for access control
        filter_conditions = []
        if allowed_document_ids:
            filter_conditions.append(
                FieldCondition(key='document_id', match=MatchAny(any=allowed_document_ids))
            )
        elif owner_id:
            filter_conditions.append(
                FieldCondition(key='owner_id', match=MatchValue(value=owner_id))
            )
        
        search_filter = Filter(must=filter_conditions) if filter_conditions else None
        
        results = client.query_points(
            collection_name=self._settings.QDRANT_COLLECTION,
            query=query_embedding,
            query_filter=search_filter,
            limit=top_k,
            score_threshold=score_threshold,
            with_payload=True
        )
        
        return [{
            'id': str(r.id),
            'score': r.score,
            'document_id': r.payload.get('document_id'),
            'owner_id': r.payload.get('owner_id'),
            'chunk_index': r.payload.get('chunk_index'),
            'page_number': r.payload.get('page_number'),
            'text': r.payload.get('text'),
            'metadata': r.payload.get('metadata', {})
        } for r in results.points]

    def get_document_chunks(self, document_id: str, limit: int = 2) -> list[dict]:
        """Fetch ordered chunks for a specific document_id without similarity cutoff."""
        client = self._get_client()
        collection_name = self._settings.QDRANT_COLLECTION
        if not self._collection_exists(client, collection_name):
            return []

        doc_filter = Filter(
            must=[FieldCondition(key='document_id', match=MatchValue(value=document_id))]
        )
        collected = []
        offset = None
        while True:
            points, next_offset = client.scroll(
                collection_name=collection_name,
                scroll_filter=doc_filter,
                limit=50,
                offset=offset,
                with_payload=True,
                with_vectors=False,
            )
            for p in points:
                payload = p.payload or {}
                collected.append({
                    'id': str(p.id),
                    'score': 0.0,
                    'document_id': payload.get('document_id'),
                    'owner_id': payload.get('owner_id'),
                    'chunk_index': payload.get('chunk_index', 0),
                    'page_number': payload.get('page_number'),
                    'text': payload.get('text', ''),
                    'metadata': payload.get('metadata', {}),
                })
            if next_offset is None or len(collected) >= max(limit * 4, 20):
                break
            offset = next_offset

        collected.sort(key=lambda c: (c.get('chunk_index') is None, c.get('chunk_index') or 0))
        return collected[:limit]
    
    def _collection_exists(self, client: QdrantClient, collection_name: str) -> bool:
        collections = [c.name for c in client.get_collections().collections]
        return collection_name in collections

    def delete_document(self, document_id: str) -> dict:
        """Delete all chunks for a document and verify zero remain."""
        client = self._get_client()
        collection_name = self._settings.QDRANT_COLLECTION
        if not self._collection_exists(client, collection_name):
            return {'deleted': True, 'remaining_points': 0}
        doc_filter = Filter(
            must=[FieldCondition(key='document_id', match=MatchValue(value=document_id))]
        )
        client.delete(
            collection_name=collection_name,
            points_selector=FilterSelector(filter=doc_filter),
            wait=True,
        )
        remaining = client.count(
            collection_name=collection_name,
            count_filter=doc_filter,
            exact=True,
        ).count
        return {
            'deleted': remaining == 0,
            'remaining_points': int(remaining),
        }

    def delete_user_documents(self, owner_id: str) -> dict:
        """Delete all Qdrant chunks strictly owned by owner_id and verify zero remain."""
        client = self._get_client()
        collection_name = self._settings.QDRANT_COLLECTION
        if not self._collection_exists(client, collection_name):
            return {'deleted': True, 'affected_document_ids': [], 'remaining_points': 0}

        owner_filter = Filter(
            must=[FieldCondition(key='owner_id', match=MatchValue(value=owner_id))]
        )

        # Discover document_ids owned by owner_id in Qdrant before deletion so BM25 stays in sync
        affected_doc_ids = set()
        offset = None
        while True:
            points, next_offset = client.scroll(
                collection_name=collection_name,
                scroll_filter=owner_filter,
                limit=100,
                offset=offset,
                with_payload=['document_id'],
                with_vectors=False,
            )
            for point in points:
                doc_id = (point.payload or {}).get('document_id')
                if doc_id:
                    affected_doc_ids.add(str(doc_id))
            if next_offset is None:
                break
            offset = next_offset

        client.delete(
            collection_name=collection_name,
            points_selector=FilterSelector(filter=owner_filter),
            wait=True,
        )

        remaining = client.count(
            collection_name=collection_name,
            count_filter=owner_filter,
            exact=True,
        ).count

        return {
            'deleted': remaining == 0,
            'affected_document_ids': sorted(affected_doc_ids),
            'remaining_points': int(remaining),
        }
    
    def get_collection_info(self) -> dict:
        """Get collection statistics."""
        try:
            client = self._get_client()
            info = client.get_collection(self._settings.QDRANT_COLLECTION)
            status_val = info.status.value if hasattr(info.status, 'value') else str(info.status)
            points_count = getattr(info, 'points_count', 0)
            vectors_count = getattr(info, 'vectors_count', points_count)
            return {
                'name': self._settings.QDRANT_COLLECTION,
                'vectors_count': vectors_count,
                'points_count': points_count,
                'status': status_val
            }
        except Exception as e:
            logger.warning(f"Failed to read collection info: {e}")
            return {'name': self._settings.QDRANT_COLLECTION, 'status': 'not_found'}
    
    def is_connected(self) -> bool:
        try:
            self._get_client()
            return True
        except Exception:
            return False

    def get_all_chunks_by_document(self) -> dict:
        """Retrieve all chunks from Qdrant grouped by document_id.
        Used to rebuild the BM25 index at startup.
        
        Returns:
            dict: { document_id: [{'text': ..., 'chunk_index': ..., 'page_number': ...}, ...] }
        """
        client = self._get_client()
        collection_name = self._settings.QDRANT_COLLECTION
        
        # Check if collection exists
        collections = [c.name for c in client.get_collections().collections]
        if collection_name not in collections:
            return {}
        
        documents = {}
        offset = None
        batch_size = 100
        
        while True:
            results = client.scroll(
                collection_name=collection_name,
                limit=batch_size,
                offset=offset,
                with_payload=True,
                with_vectors=False  # We only need payload for BM25
            )
            
            points, next_offset = results
            
            for point in points:
                doc_id = point.payload.get('document_id')
                if not doc_id:
                    continue
                if doc_id not in documents:
                    documents[doc_id] = []
                documents[doc_id].append({
                    'text': point.payload.get('text', ''),
                    'chunk_index': point.payload.get('chunk_index', 0),
                    'page_number': point.payload.get('page_number'),
                    'metadata': point.payload.get('metadata', {}),
                })
            
            if next_offset is None:
                break
            offset = next_offset
        
        return documents

