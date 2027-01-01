from typing import Optional
import os
import re
from urllib.parse import parse_qs, urlparse
from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from functools import lru_cache

def validate_redis_url(raw_url: str) -> str:
    """Validate redis:// or rediss:// coordination URL without importing logger/settings."""
    trimmed = (raw_url or "").strip()
    if not trimmed:
        return ""
    if any(ch in trimmed for ch in ("\r", "\n", "\x00")):
        raise ValueError("REDIS_URL cannot contain control characters")
    parsed = urlparse(trimmed)
    if parsed.scheme not in ("redis", "rediss") or not parsed.hostname:
        raise ValueError("REDIS_URL must be a valid redis:// or rediss:// URL")
    port = parsed.port
    if port is not None and not (1 <= port <= 65535):
        raise ValueError("REDIS_URL port must be between 1 and 65535")
    if parsed.path and parsed.path != "/":
        db_part = parsed.path.lstrip("/")
        if not (db_part.isascii() and db_part.isdigit()):
            raise ValueError("REDIS_URL database index in path must be a non-negative integer")
    if parsed.scheme == "rediss" and parsed.query:
        query_params = parse_qs(parsed.query, keep_blank_values=True)
        for key in ("ssl_cert_reqs", "cert_reqs"):
            vals = [v.strip().lower() for v in query_params.get(key, [])]
            if any(v in ("none", "cert_none", "optional", "cert_optional") for v in vals):
                raise ValueError(f"REDIS_URL cannot weaken TLS certificate verification via {key}")
    return trimmed


_ENV_FILE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
DEFAULT_EMBEDDING_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
DEFAULT_EMBEDDING_DIMENSIONS = 384
DEFAULT_OCR_LANGUAGES = "hin+eng"
_OCR_LANG_CODE_RE = re.compile(r"^[a-z]{2,4}(?:_[a-z0-9]{2,8})*$")


def sanitize_collection_version(raw_value: str) -> str:
    """Normalize a collection/embedding version token into an ASCII Qdrant-safe suffix."""
    cleaned = re.sub(r"[^a-z0-9]+", "_", (raw_value or "").strip().lower()).strip("_")
    return cleaned[:64] if cleaned else "default"


def build_index_version(model_name: str, dimensions: int, explicit_version: str = "") -> str:
    """Derive a deterministic index version identifier from model name and dimensions."""
    if explicit_version and explicit_version.strip():
        return sanitize_collection_version(explicit_version)
    tail = (model_name or DEFAULT_EMBEDDING_MODEL).split("/")[-1]
    return sanitize_collection_version(f"{tail}_{int(dimensions)}")


def build_versioned_collection_name(
    base_collection: str,
    model_name: str,
    dimensions: int,
    explicit_version: str = "",
) -> str:
    """Build a versioned physical Qdrant collection name for blue/green alias separation."""
    base = (base_collection or "docuwise_chunks").strip()
    version = build_index_version(model_name, dimensions, explicit_version=explicit_version)
    return f"{base}__{version}"


def parse_ocr_languages(raw_langs: str) -> list[str]:
    """Parse OCR_LANGUAGES (e.g. 'hin+eng') into validated, de-duplicated Tesseract codes."""
    raw = (raw_langs or "").strip()
    if not raw:
        raise ValueError("OCR_LANGUAGES must specify at least one Tesseract language code (e.g. 'hin+eng')")
    tokens = [part.strip().lower() for part in re.split(r"[+,\s]+", raw) if part.strip()]
    if not tokens:
        raise ValueError("OCR_LANGUAGES must specify at least one Tesseract language code")
    ordered = []
    seen = set()
    for tok in tokens:
        if not _OCR_LANG_CODE_RE.match(tok):
            raise ValueError(
                f"Invalid Tesseract language code '{tok}' in OCR_LANGUAGES; expected codes like 'hin', 'eng', 'chi_sim'"
            )
        if tok not in seen:
            seen.add(tok)
            ordered.append(tok)
    return ordered


def parse_cors_origins(raw_origins: str) -> list[str]:
    """Split and trim CORS_ORIGINS into non-empty origin strings."""
    return [origin.strip() for origin in (raw_origins or "").split(",") if origin.strip()]


def validate_cors_settings(settings_obj) -> list[str]:
    """Normalize CORS origins and reject wildcard '*' in production when credentials are enabled."""
    app_env = (getattr(settings_obj, "APP_ENV", "development") or "development").strip().lower()
    origins = parse_cors_origins(getattr(settings_obj, "CORS_ORIGINS", ""))
    settings_obj.CORS_ORIGINS = ",".join(origins)

    if app_env == "production":
        if not origins:
            raise ValueError("CORS_ORIGINS must define at least one explicit origin when APP_ENV=production")
        if "*" in origins:
            raise ValueError("CORS_ORIGINS cannot contain wildcard '*' when APP_ENV=production and credentials are enabled")
    return origins


_PLACEHOLDER_SECRET_PREFIXES = (
    "replace-with-",
    "your-",
    "changeme",
    "change-this",
)


def is_placeholder_secret(value: Optional[str]) -> bool:
    """Return True when a secret string matches known boilerplate template values."""
    normalized = (value or "").strip().lower()
    if not normalized:
        return False
    return any(normalized == prefix or normalized.startswith(prefix) for prefix in _PLACEHOLDER_SECRET_PREFIXES)


def validate_coordination_settings(settings_obj) -> None:
    """Require REDIS_URL for multi-worker/multi-replica AI service and keep in-memory BM25 single-process only."""
    app_env = (getattr(settings_obj, "APP_ENV", "development") or "development").strip().lower()
    redis_url = (getattr(settings_obj, "REDIS_URL", "") or "").strip()
    workers = max(
        int(getattr(settings_obj, "WEB_CONCURRENCY", 1) or 1),
        int(getattr(settings_obj, "UVICORN_WORKERS", 1) or 1),
        int(getattr(settings_obj, "AI_REPLICAS", 1) or 1),
    )
    require_lock = bool(getattr(settings_obj, "AI_REQUIRE_DISTRIBUTED_LOCK", False))
    bm25_backend = (getattr(settings_obj, "BM25_BACKEND", "auto") or "auto").strip().lower()
    if bm25_backend == "memory" and (app_env == "production" or workers > 1 or require_lock):
        raise ValueError(
            "BM25_BACKEND='memory' is restricted to single-process non-production deployments; "
            "use BM25_BACKEND='auto' or 'qdrant' with Qdrant Server to prevent stale in-memory BM25 state"
        )
    if (workers > 1 or require_lock) and not redis_url:
        raise ValueError(
            "REDIS_URL must be configured when running multi-worker or multi-replica AI service "
            f"(APP_ENV={app_env}, workers={workers}, AI_REQUIRE_DISTRIBUTED_LOCK={require_lock})"
        )


def validate_startup_security(settings_obj) -> list[str]:
    """Enforce fail-closed startup security checks in production."""
    app_env = (getattr(settings_obj, "APP_ENV", "development") or "development").strip().lower()
    origins = validate_cors_settings(settings_obj)
    validate_coordination_settings(settings_obj)
    api_key = (getattr(settings_obj, "AI_SERVICE_API_KEY", "") or "").strip()
    qdrant_key = (getattr(settings_obj, "QDRANT_API_KEY", "") or "").strip()
    ai_provider = (getattr(settings_obj, "AI_PROVIDER", "gemini") or "gemini").strip().lower()
    gemini_key = (getattr(settings_obj, "GEMINI_API_KEY", "") or "").strip()

    if app_env == "production":
        if not api_key or is_placeholder_secret(api_key):
            raise ValueError("AI_SERVICE_API_KEY must be configured with a non-placeholder secret when APP_ENV=production")
        if is_placeholder_secret(qdrant_key):
            raise ValueError("QDRANT_API_KEY cannot use a placeholder value when APP_ENV=production")
        if ai_provider == "gemini" and (not gemini_key or is_placeholder_secret(gemini_key)):
            raise ValueError("GEMINI_API_KEY must be configured with a valid key when APP_ENV=production and AI_PROVIDER=gemini")
    return origins


def validate_qdrant_settings(settings_obj) -> None:
    """Validate Qdrant configuration with fail-closed production requirements."""
    app_env = (getattr(settings_obj, "APP_ENV", "development") or "development").strip().lower()
    if app_env not in ("development", "production", "test"):
        raise ValueError(f"Unsupported APP_ENV '{app_env}'; expected development, production, or test")

    mode = (getattr(settings_obj, "QDRANT_MODE", "local") or "local").strip().lower()
    if mode not in ("local", "server"):
        raise ValueError(f"Unsupported QDRANT_MODE '{mode}'; expected 'local' or 'server'")

    timeout = float(getattr(settings_obj, "QDRANT_TIMEOUT", 15.0))
    if timeout <= 0 or timeout > 300:
        raise ValueError("QDRANT_TIMEOUT must be > 0 and <= 300 seconds")

    qdrant_url = (getattr(settings_obj, "QDRANT_URL", "") or "").strip()
    qdrant_key = (getattr(settings_obj, "QDRANT_API_KEY", "") or "").strip()

    if mode == "server":
        parsed = urlparse(qdrant_url)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ValueError("QDRANT_URL must be a valid http:// or https:// URL when QDRANT_MODE=server")

    if app_env == "production":
        if mode != "server":
            raise ValueError("QDRANT_MODE must be 'server' when APP_ENV=production")
        if not qdrant_key or is_placeholder_secret(qdrant_key):
            raise ValueError("QDRANT_API_KEY must be configured and non-placeholder when APP_ENV=production")


def validate_storage_settings(settings_obj) -> None:
    """Validate document storage driver and S3-compatible object storage settings."""
    driver = (getattr(settings_obj, "STORAGE_DRIVER", "local") or "local").strip().lower()
    if driver not in ("local", "s3"):
        raise ValueError(f"Unsupported STORAGE_DRIVER '{driver}'; expected 'local' or 's3'")

    max_file_size = int(getattr(settings_obj, "MAX_FILE_SIZE", 52428800))
    if max_file_size <= 0:
        raise ValueError("MAX_FILE_SIZE must be a positive integer")

    s3_timeout = float(getattr(settings_obj, "S3_TIMEOUT", 30.0))
    if s3_timeout <= 0 or s3_timeout > 300:
        raise ValueError("S3_TIMEOUT must be > 0 and <= 300 seconds")

    endpoint = (getattr(settings_obj, "S3_ENDPOINT", "") or "").strip()
    if endpoint:
        parsed = urlparse(endpoint)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ValueError("S3_ENDPOINT must be a valid http:// or https:// URL")

    access_key = (getattr(settings_obj, "S3_ACCESS_KEY_ID", "") or "").strip()
    secret_key = (getattr(settings_obj, "S3_SECRET_ACCESS_KEY", "") or "").strip()
    if bool(access_key) != bool(secret_key):
        raise ValueError("S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must both be set together")

    bucket = (getattr(settings_obj, "S3_BUCKET", "") or "").strip()
    if driver == "s3":
        if not bucket:
            raise ValueError("S3_BUCKET must be configured when STORAGE_DRIVER=s3")
        if endpoint and (not access_key or not secret_key):
            raise ValueError("S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required when S3_ENDPOINT is set")


def validate_embedding_and_ocr_settings(settings_obj) -> None:
    """Validate configurable embedding model, dimensions, threshold, and OCR language pack string."""
    model_name = (getattr(settings_obj, "EMBEDDING_MODEL", "") or "").strip()
    if not model_name:
        raise ValueError("EMBEDDING_MODEL must be non-empty")

    dims = int(getattr(settings_obj, "EMBEDDING_DIMENSIONS", 0))
    if dims <= 0 or dims > 8192:
        raise ValueError("EMBEDDING_DIMENSIONS must be between 1 and 8192")

    threshold_val = getattr(settings_obj, "SEMANTIC_SCORE_THRESHOLD", None)
    if threshold_val is None:
        threshold_val = 0.64 if "bge-" in model_name.lower() else 0.45
        settings_obj.SEMANTIC_SCORE_THRESHOLD = threshold_val
    threshold = float(threshold_val)
    if threshold < 0.0 or threshold > 1.0:
        raise ValueError("SEMANTIC_SCORE_THRESHOLD must be between 0.0 and 1.0")

    langs = parse_ocr_languages(getattr(settings_obj, "OCR_LANGUAGES", DEFAULT_OCR_LANGUAGES))
    settings_obj.OCR_LANGUAGES = "+".join(langs)


class Settings(BaseSettings):
    APP_ENV: str = "development"
    AI_PROVIDER: str = "gemini"
    GEMINI_API_KEY: str = ""
    GEMINI_MODEL: str = "gemini-2.0-flash"
    GEMINI_HTTP_TIMEOUT_MS: int = 35000
    GEMINI_MAX_RETRY_ATTEMPTS: int = 2
    REDIS_URL: str = ""
    AI_PROCESS_LOCK_TTL_MS: int = 180000
    WEB_CONCURRENCY: int = 1
    UVICORN_WORKERS: int = 1
    AI_REPLICAS: int = 1
    AI_REQUIRE_DISTRIBUTED_LOCK: bool = False
    GROQ_API_KEY: str = ""
    GROQ_MODEL: str = "llama-3.1-70b-versatile"
    OLLAMA_BASE_URL: str = "http://localhost:11434"
    OLLAMA_MODEL: str = "llama3.2:3b"
    EMBEDDING_PROVIDER: str = "fastembed"
    EMBEDDING_MODEL: str = DEFAULT_EMBEDDING_MODEL
    EMBEDDING_DIMENSIONS: int = DEFAULT_EMBEDDING_DIMENSIONS
    QDRANT_MODE: str = "local"  # local or server
    QDRANT_PATH: str = "./qdrant_data"
    QDRANT_URL: str = "http://localhost:6333"
    QDRANT_API_KEY: str = ""
    QDRANT_TIMEOUT: float = 15.0
    QDRANT_PREFER_GRPC: bool = False
    QDRANT_COLLECTION: str = "docuwise_chunks"
    QDRANT_COLLECTION_VERSION: str = ""
    OCR_LANGUAGES: str = DEFAULT_OCR_LANGUAGES
    OCR_VALIDATE_ON_STARTUP: bool = True
    BM25_BACKEND: str = "auto"  # auto, qdrant, or memory
    MAX_CHUNK_SIZE: int = 800
    CHUNK_OVERLAP: int = 150
    MAX_CONTEXT_TOKENS: int = 3000
    SEMANTIC_SCORE_THRESHOLD: Optional[float] = None
    LLM_TEMPERATURE: float = 0.1
    LOG_LEVEL: str = "INFO"
    CORS_ORIGINS: str = "http://localhost:5173,http://localhost:5000"
    AI_SERVICE_API_KEY: str = ""
    UPLOAD_DIR: str = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "server", "uploads"))
    MAX_FILE_SIZE: int = 52428800
    STORAGE_DRIVER: str = "local"
    S3_BUCKET: str = ""
    S3_REGION: str = "auto"
    S3_ENDPOINT: str = ""
    S3_ACCESS_KEY_ID: str = ""
    S3_SECRET_ACCESS_KEY: str = ""
    S3_FORCE_PATH_STYLE: bool = False
    S3_TIMEOUT: float = 30.0

    model_config = SettingsConfigDict(env_file=_ENV_FILE_PATH)

    @model_validator(mode="after")
    def _validate_runtime_settings(self):
        self.APP_ENV = (self.APP_ENV or "development").strip().lower()
        self.QDRANT_MODE = (self.QDRANT_MODE or "local").strip().lower()
        self.STORAGE_DRIVER = (self.STORAGE_DRIVER or "local").strip().lower()
        self.BM25_BACKEND = (self.BM25_BACKEND or "auto").strip().lower()
        if self.BM25_BACKEND not in ("auto", "qdrant", "memory"):
            raise ValueError("BM25_BACKEND must be 'auto', 'qdrant', or 'memory'")
        if self.GEMINI_HTTP_TIMEOUT_MS < 5000 or self.GEMINI_HTTP_TIMEOUT_MS > 120000:
            raise ValueError("GEMINI_HTTP_TIMEOUT_MS must be between 5000 and 120000")
        if self.GEMINI_MAX_RETRY_ATTEMPTS < 1 or self.GEMINI_MAX_RETRY_ATTEMPTS > 5:
            raise ValueError("GEMINI_MAX_RETRY_ATTEMPTS must be between 1 and 5")
        if (self.REDIS_URL or "").strip():
            self.REDIS_URL = validate_redis_url(self.REDIS_URL)
        if self.AI_PROCESS_LOCK_TTL_MS < 1000 or self.AI_PROCESS_LOCK_TTL_MS > 900000:
            raise ValueError("AI_PROCESS_LOCK_TTL_MS must be between 1000 and 900000")
        if self.WEB_CONCURRENCY < 1 or self.UVICORN_WORKERS < 1 or self.AI_REPLICAS < 1:
            raise ValueError("WEB_CONCURRENCY, UVICORN_WORKERS, and AI_REPLICAS must be >= 1")
        validate_coordination_settings(self)
        validate_qdrant_settings(self)
        validate_storage_settings(self)
        validate_embedding_and_ocr_settings(self)
        validate_cors_settings(self)
        return self


@lru_cache()
def get_settings():
    return Settings()
