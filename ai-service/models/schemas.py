import re
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from typing import List, Literal, Optional, Dict, Any
from models.enums import FileType, SearchType, ProcessingStatus

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_SAFE_COLLECTION_RE = re.compile(r"^[A-Za-z0-9_.-]{1,128}$")
_CONTROL_CHARS_RE = re.compile(r"[\r\n\x00-\x1f\x7f]")


def _validate_safe_id(val: str, field_name: str = "id") -> str:
    cleaned = (val or "").strip() if isinstance(val, str) else ""
    if not cleaned or not _SAFE_ID_RE.match(cleaned):
        raise ValueError(f"Invalid {field_name} format")
    return cleaned


class ProcessDocumentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    document_id: str = Field(..., min_length=1, max_length=64)
    file_path: Optional[str] = Field(default=None, min_length=1, max_length=1024)
    storage_provider: Literal["local", "s3"] = "local"
    storage_key: Optional[str] = Field(default=None, min_length=1, max_length=512)
    storage_bucket: Optional[str] = Field(default=None, min_length=1, max_length=128)
    file_type: FileType
    original_filename: str = Field(..., min_length=1, max_length=300)
    owner_id: str = Field(..., min_length=1, max_length=64)
    workspace_id: Optional[str] = Field(default=None, min_length=1, max_length=64)
    target_collection: Optional[str] = Field(default=None, min_length=1, max_length=128)
    index_version: Optional[str] = Field(default=None, min_length=1, max_length=64)
    skip_bm25_update: bool = False
    revision_number: Optional[int] = Field(default=None, ge=1, le=100000)

    @field_validator("document_id", "owner_id", "workspace_id")
    @classmethod
    def check_ids(cls, v: Optional[str], info) -> Optional[str]:
        if v is None and info.field_name == "workspace_id":
            return None
        return _validate_safe_id(v, info.field_name)

    @field_validator("target_collection", "index_version")
    @classmethod
    def check_collection_fields(cls, v: Optional[str], info) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned or not _SAFE_COLLECTION_RE.match(cleaned) or ".." in cleaned:
            raise ValueError(f"Invalid {info.field_name} format")
        return cleaned

    @field_validator("file_path", "storage_key", "storage_bucket", "original_filename")
    @classmethod
    def check_non_blank_paths(cls, v: Optional[str], info) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned or _CONTROL_CHARS_RE.search(cleaned):
            raise ValueError(f"Invalid {info.field_name}")
        return cleaned

    @model_validator(mode="after")
    def validate_storage_location(self):
        if self.storage_provider == "s3":
            if not self.storage_key:
                raise ValueError("storage_key is required when storage_provider is 's3'")
        else:
            if not self.file_path:
                raise ValueError("file_path is required when storage_provider is 'local'")
        return self

class ProcessDocumentResponse(BaseModel):
    success: bool
    document_id: str
    extracted_text: Optional[str] = None
    page_count: Optional[int] = None
    is_ocr: Optional[bool] = None
    metadata: Optional[Dict[str, Any]] = None
    predicted_category: Optional[str] = None
    classification_confidence: Optional[float] = None
    chunk_count: Optional[int] = None
    embedding_model: Optional[str] = None
    embedding_dimensions: Optional[int] = None
    index_version: Optional[str] = None
    indexed_collection: Optional[str] = None
    processing_time_ms: Optional[int] = None
    error: Optional[str] = None


class PrepareCollectionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target_collection: Optional[str] = Field(default=None, min_length=1, max_length=128)

    @field_validator("target_collection")
    @classmethod
    def check_target_collection(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned or not _SAFE_COLLECTION_RE.match(cleaned) or ".." in cleaned:
            raise ValueError("Invalid target_collection format")
        return cleaned


class SwitchAliasRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target_collection: str = Field(..., min_length=1, max_length=128)
    alias_name: Optional[str] = Field(default=None, min_length=1, max_length=128)
    drop_legacy_collection: bool = False
    rebuild_bm25: bool = True

    @field_validator("target_collection", "alias_name")
    @classmethod
    def check_names(cls, v: Optional[str], info) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned or not _SAFE_COLLECTION_RE.match(cleaned) or ".." in cleaned:
            raise ValueError(f"Invalid {info.field_name} format")
        return cleaned

class SearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: str = Field(..., min_length=1, max_length=500)
    search_type: SearchType = SearchType.semantic
    owner_id: Optional[str] = Field(default=None, min_length=1, max_length=64)
    workspace_id: Optional[str] = Field(default=None, min_length=1, max_length=64)
    workspace_strict: bool = False
    allowed_document_ids: Optional[List[str]] = Field(default=None, max_length=20000)
    filters: Optional[Dict[str, Any]] = None
    top_k: int = Field(default=5, ge=1, le=1000)
    page: int = Field(default=1, ge=1, le=10000)
    limit: int = Field(default=10, ge=1, le=100)

    @field_validator("query")
    @classmethod
    def check_query(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("query must not be empty")
        return v

    @field_validator("owner_id", "workspace_id")
    @classmethod
    def check_search_owner_id(cls, v: Optional[str], info) -> Optional[str]:
        if v is None:
            return None
        return _validate_safe_id(v, info.field_name)

    @field_validator("allowed_document_ids")
    @classmethod
    def check_allowed_ids(cls, v: Optional[List[str]]) -> Optional[List[str]]:
        if v is None:
            return None
        return [_validate_safe_id(item, "allowed_document_ids[]") for item in v]

    @model_validator(mode="after")
    def require_scope(self):
        if not self.owner_id and self.allowed_document_ids is None:
            raise ValueError("Either owner_id or allowed_document_ids must be provided")
        return self

class SearchResult(BaseModel):
    document_id: str
    document_title: str
    chunk_text: str
    page_number: Optional[int] = None
    relevance_score: float
    file_type: str
    ocr_quality_warning: Optional[bool] = False

class SearchResponse(BaseModel):
    success: bool
    results: List[SearchResult]
    total: int
    query: str
    search_type: Optional[str] = None
    search_time_ms: Optional[int] = None
    error: Optional[str] = None
    error_code: Optional[str] = None
    retryable: Optional[bool] = None

class DocumentCatalogItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    document_id: str = Field(..., min_length=1, max_length=64)
    title: Optional[str] = Field(default=None, max_length=300)
    filename: Optional[str] = Field(default=None, max_length=300)
    category: Optional[str] = Field(default=None, max_length=100)
    keywords: List[str] = Field(default_factory=list, max_length=32)
    summary_snippet: Optional[str] = Field(default=None, max_length=500)
    uploaded_at: Optional[str] = Field(default=None, max_length=64)
    uploaded_local_date: Optional[str] = Field(default=None, max_length=32)

    @field_validator("document_id")
    @classmethod
    def check_doc_id(cls, v: str) -> str:
        return _validate_safe_id(v, "document_id")

class TimeContext(BaseModel):
    model_config = ConfigDict(extra="forbid")

    utc_timestamp: Optional[str] = Field(default=None, max_length=64)
    local_date: Optional[str] = Field(default=None, max_length=32)
    weekday: Optional[str] = Field(default=None, max_length=32)
    local_time: Optional[str] = Field(default=None, max_length=32)
    time_zone: Optional[str] = Field(default=None, max_length=100)
    locale: Optional[str] = Field(default=None, max_length=35)

    @field_validator("utc_timestamp", "local_date", "weekday", "local_time", "time_zone", "locale")
    @classmethod
    def reject_control_chars(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        if _CONTROL_CHARS_RE.search(v):
            raise ValueError("TimeContext fields must not contain newlines or control characters")
        return v.strip()

class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(..., min_length=1, max_length=4000)
    session_id: Optional[str] = Field(default=None, max_length=64)
    owner_id: Optional[str] = Field(default=None, min_length=1, max_length=64)
    workspace_id: Optional[str] = Field(default=None, min_length=1, max_length=64)
    workspace_strict: bool = False
    document_ids: Optional[List[str]] = Field(default=None, max_length=20000)
    allowed_document_ids: Optional[List[str]] = Field(default=None, max_length=20000)
    document_catalog: Optional[List[DocumentCatalogItem]] = Field(default=None, max_length=5000)
    chat_history: Optional[List[Dict[str, Optional[str]]]] = Field(default=None, max_length=50)
    pending_clarification: Optional[Dict[str, Any]] = None
    time_context: Optional[TimeContext] = None

    @field_validator("question")
    @classmethod
    def check_question(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("question must not be empty")
        return v

    @field_validator("session_id", "owner_id", "workspace_id")
    @classmethod
    def check_session_id(cls, v: Optional[str], info) -> Optional[str]:
        if v is None:
            return None
        return _validate_safe_id(v, info.field_name)

    @field_validator("document_ids", "allowed_document_ids")
    @classmethod
    def check_id_lists(cls, v: Optional[List[str]], info) -> Optional[List[str]]:
        if v is None:
            return None
        return [_validate_safe_id(item, f"{info.field_name}[]") for item in v]

    @model_validator(mode="after")
    def require_scope(self):
        if not self.owner_id and self.allowed_document_ids is None:
            raise ValueError("Either owner_id or allowed_document_ids must be provided")
        return self

class Source(BaseModel):
    document_id: str
    document_title: str
    page_number: Optional[int] = None
    chunk_text: str
    relevance_score: float
    ocr_quality_warning: Optional[bool] = False

class ChatResponse(BaseModel):
    success: bool
    answer: str
    sources: List[Source]
    has_sufficient_context: bool
    needs_clarification: bool = False
    clarification_candidates: List[str] = Field(default_factory=list)
    pending_clarification: Optional[Dict[str, Any]] = None
    token_count: Optional[int] = None
    response_time_ms: Optional[int] = None
    error: Optional[str] = None
    error_code: Optional[str] = None
    retryable: Optional[bool] = None

class SummarizeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    document_id: str = Field(..., min_length=1, max_length=64)
    text: str = Field(..., min_length=1, max_length=200000)
    max_length: int = Field(default=500, ge=50, le=2000)
    title: Optional[str] = Field(default=None, max_length=300)
    ocr_confidence: Optional[float] = Field(default=None, ge=0.0, le=100.0)
    ocr_quality_warning: Optional[bool] = False

    @field_validator("document_id")
    @classmethod
    def check_doc_id(cls, v: str) -> str:
        return _validate_safe_id(v, "document_id")

    @field_validator("text")
    @classmethod
    def check_text(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("text must not be empty")
        return v

class SummarizeResponse(BaseModel):
    success: bool
    summary: str
    key_points: List[str]
    model: Optional[str] = None
    provider: Optional[str] = None
    token_count: Optional[int] = None
    error: Optional[str] = None
    error_code: Optional[str] = None
    retryable: Optional[bool] = None

class HealthResponse(BaseModel):
    status: str
    version: str
    services: Dict[str, str]

class CleanupUserRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    owner_id: str = Field(..., min_length=1, max_length=64)
    document_ids: List[str] = Field(default_factory=list, max_length=5000)
    rebuild_bm25: bool = True

    @field_validator("owner_id")
    @classmethod
    def check_owner_id(cls, v: str) -> str:
        return _validate_safe_id(v, "owner_id")

    @field_validator("document_ids")
    @classmethod
    def check_doc_ids(cls, v: List[str]) -> List[str]:
        return [_validate_safe_id(item, "document_ids[]") for item in v]

class CleanupUserResponse(BaseModel):
    success: bool
    owner_id: str
    qdrant_deleted: bool = False
    remaining_qdrant_points: int = 0
    bm25_removed_documents: int = 0
    bm25_rebuilt: bool = False
    error: Optional[str] = None


class BackfillWorkspaceMappingItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    owner_id: str = Field(..., min_length=1, max_length=64)
    workspace_id: str = Field(..., min_length=1, max_length=64)

    @field_validator("owner_id", "workspace_id")
    @classmethod
    def check_mapping_ids(cls, v: str, info) -> str:
        return _validate_safe_id(v, info.field_name)


class BackfillWorkspaceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mappings: List[BackfillWorkspaceMappingItem] = Field(..., min_length=1, max_length=100)
    dry_run: bool = False
    rebuild_bm25: bool = True
