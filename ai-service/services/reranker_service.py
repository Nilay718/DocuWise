from typing import Optional
from utils.logger import get_logger

logger = get_logger(__name__)

class RerankerService:
    """Cross-encoder reranking for improved search accuracy.
    Uses sentence-transformers cross-encoder model."""
    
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
    
    def rerank(self, query: str, candidates: list[dict], top_n: int = 5) -> list[dict]:
        """Rerank candidates using cross-encoder.
        
        Args:
            query: The search query
            candidates: List of dicts with 'text' key
            top_n: Number of top results to return
        """
        model = self._get_model()
        
        if model is None or not candidates:
            # Fallback: return candidates as-is (already ranked by dense/BM25)
            return candidates[:top_n]
        
        # Prepare pairs for cross-encoder
        pairs = [(query, c['text']) for c in candidates]
        
        try:
            scores = model.predict(pairs)
            
            # Attach reranker scores
            for i, score in enumerate(scores):
                candidates[i]['reranker_score'] = float(score)
            
            # Sort by reranker score
            reranked = sorted(candidates, key=lambda x: x.get('reranker_score', 0), reverse=True)
            return reranked[:top_n]
        except Exception as e:
            logger.warning(f"Reranking failed: {e}")
            return candidates[:top_n]
    
    def is_available(self) -> bool:
        return self._get_model() is not None
