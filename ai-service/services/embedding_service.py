from typing import Optional
from config import build_index_version, get_settings
from utils.logger import get_logger

logger = get_logger(__name__)

_shared_model = None
_shared_model_name = None


class EmbeddingService:
    """Generates text embeddings using fastembed (ONNX-based, no PyTorch needed).
    Default model: sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 (384 dimensions)."""

    def __init__(self, settings=None):
        self._settings_override = settings

    @property
    def _settings(self):
        return self._settings_override or get_settings()

    @property
    def model_name(self) -> str:
        return self._settings.EMBEDDING_MODEL

    @property
    def dimensions(self) -> int:
        return int(self._settings.EMBEDDING_DIMENSIONS)

    @property
    def index_version(self) -> str:
        return build_index_version(
            self.model_name,
            self.dimensions,
            explicit_version=getattr(self._settings, "QDRANT_COLLECTION_VERSION", ""),
        )

    def _get_model(self):
        """Lazy-load the shared embedding model (reloading if configured model changed)."""
        global _shared_model, _shared_model_name
        model_name = self.model_name
        if _shared_model is None or (_shared_model_name is not None and _shared_model_name != model_name):
            try:
                from fastembed import TextEmbedding
                logger.info(f"Loading embedding model: {model_name}")
                _shared_model = TextEmbedding(model_name=model_name)
                _shared_model_name = model_name
                logger.info(f"Embedding model loaded successfully: {model_name}")
            except Exception as e:
                logger.error(f"Failed to load embedding model '{model_name}': {e}")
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

    def is_loaded(self) -> bool:
        return _shared_model is not None and (_shared_model_name is None or _shared_model_name == self.model_name)
