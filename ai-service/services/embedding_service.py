from typing import Optional
from config import get_settings
from utils.logger import get_logger
import numpy as np

logger = get_logger(__name__)

_shared_model = None


class EmbeddingService:
    """Generates text embeddings using fastembed (ONNX-based, no PyTorch needed).
    Default model: BAAI/bge-small-en-v1.5 (384 dimensions, ~133MB)"""
    
    def __init__(self):
        self._settings = get_settings()
    
    def _get_model(self):
        """Lazy-load the shared embedding model."""
        global _shared_model
        if _shared_model is None:
            try:
                from fastembed import TextEmbedding
                model_name = self._settings.EMBEDDING_MODEL
                logger.info(f"Loading embedding model: {model_name}")
                _shared_model = TextEmbedding(model_name=model_name)
                logger.info("Embedding model loaded successfully")
            except Exception as e:
                logger.error(f"Failed to load embedding model: {e}")
                raise
        return _shared_model
    
    def generate_embedding(self, text: str) -> list[float]:
        """Generate embedding for a single text."""
        model = self._get_model()
        embeddings = list(model.embed([text]))
        return embeddings[0].tolist()
    
    def generate_batch(self, texts: list[str], batch_size: int = 32) -> list[list[float]]:
        """Generate embeddings for a batch of texts."""
        if not texts:
            return []
        model = self._get_model()
        all_embeddings = []
        for i in range(0, len(texts), batch_size):
            batch = texts[i:i+batch_size]
            embeddings = list(model.embed(batch))
            all_embeddings.extend([e.tolist() for e in embeddings])
        return all_embeddings
    
    @property
    def dimensions(self) -> int:
        return self._settings.EMBEDDING_DIMENSIONS
    
    def is_loaded(self) -> bool:
        return _shared_model is not None
