import asyncio
import base64
import html
import os
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from config import get_settings
from services.s3_storage_service import S3StorageService
from services.ai_provider import extract_provider_error_details
from services.studio_service import (
    MIME_MAP,
    _decode_text_bytes,
    _markdown_to_basic_html,
    build_annotated_pdf_bytes,
    build_csv_bytes,
    build_docx_bytes,
    build_pdf_from_html_bytes,
    build_table_html,
    build_xlsx_bytes,
    generate_writing_assistance,
    inspect_csv_bytes,
    inspect_docx_bytes,
    inspect_pdf_bytes,
    inspect_xlsx_bytes,
)
from utils.file_validation import resolve_safe_upload_path, validate_file_signature
from utils.internal_auth import verify_internal_api_key
from utils.logger import get_logger

router = APIRouter(
    prefix="/studio",
    tags=["studio"],
    dependencies=[Depends(verify_internal_api_key)],
)
logger = get_logger(__name__)
s3_storage_service = S3StorageService()


class InspectDocumentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_type: Literal["docx", "md", "txt", "csv", "xlsx", "pdf"]
    storage_provider: Literal["local", "s3"] = "local"
    file_path: Optional[str] = Field(default=None, max_length=1024)
    storage_key: Optional[str] = Field(default=None, max_length=512)
    storage_bucket: Optional[str] = Field(default=None, max_length=128)
    content_base64: Optional[str] = None
    max_csv_rows: int = Field(default=500, ge=10, le=2000)
    max_xlsx_rows: int = Field(default=500, ge=10, le=2000)
    max_xlsx_cols: int = Field(default=50, ge=5, le=100)


class BuildDocumentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target_format: Literal["docx", "md", "txt", "csv", "xlsx", "pdf"]
    source_format: Optional[Literal["docx", "md", "txt", "csv", "xlsx", "pdf"]] = None
    title: Optional[str] = Field(default=None, max_length=300)
    html_content: Optional[str] = Field(default=None, max_length=2_000_000)
    markdown_content: Optional[str] = Field(default=None, max_length=2_000_000)
    text_content: Optional[str] = Field(default=None, max_length=2_000_000)
    csv_data: Optional[Dict[str, Any]] = None
    xlsx_data: Optional[Dict[str, Any]] = None
    preserve_source: Optional[Dict[str, Any]] = None
    annotations: Optional[List[Dict[str, Any]]] = None


class WritingAssistRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal[
        "improve",
        "fix_grammar",
        "rewrite",
        "professional",
        "simplify",
        "expand",
        "summarize",
        "translate",
    ]
    text: str = Field(..., min_length=1, max_length=15000)
    document_title: Optional[str] = Field(default=None, max_length=300)
    target_language: Optional[str] = Field(default="English", max_length=60)
    custom_instruction: Optional[str] = Field(default=None, max_length=300)

    @field_validator("text")
    @classmethod
    def check_non_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Selected text must not be empty")
        return v


def _load_source_bytes(
    *,
    file_type: str,
    storage_provider: str = "local",
    file_path: Optional[str] = None,
    storage_key: Optional[str] = None,
    storage_bucket: Optional[str] = None,
    content_base64: Optional[str] = None,
) -> bytes:
    if content_base64 is not None:
        return base64.b64decode(content_base64)

    settings = get_settings()
    temp_path = None
    try:
        if storage_provider == "s3":
            if not storage_key:
                raise HTTPException(status_code=400, detail="storage_key is required for S3 storage")
            safe_path = s3_storage_service.download_to_temp_file(
                storage_key=storage_key,
                bucket=storage_bucket,
                file_type=file_type,
                max_file_size=int(getattr(settings, "MAX_FILE_SIZE", 50 * 1024 * 1024)),
            )
            temp_path = safe_path
        else:
            if not file_path:
                raise HTTPException(status_code=400, detail="file_path is required for local storage")
            safe_path = resolve_safe_upload_path(file_path, settings.UPLOAD_DIR)
            if not os.path.exists(safe_path):
                raise HTTPException(status_code=404, detail="Source document file not found")

        sig_ok, sig_err = validate_file_signature(safe_path, file_type)
        if not sig_ok:
            raise HTTPException(status_code=400, detail=f"Invalid file signature: {sig_err}")

        with open(safe_path, "rb") as f:
            return f.read()
    finally:
        if temp_path and os.path.exists(temp_path):
            try:
                os.remove(temp_path)
            except OSError:
                pass


@router.post("/inspect-document")
async def inspect_document(request: InspectDocumentRequest):
    try:
        raw = await asyncio.to_thread(
            _load_source_bytes,
            file_type=request.file_type,
            storage_provider=request.storage_provider,
            file_path=request.file_path,
            storage_key=request.storage_key,
            storage_bucket=request.storage_bucket,
            content_base64=request.content_base64,
        )

        if request.file_type == "docx":
            payload = await asyncio.to_thread(inspect_docx_bytes, raw)
        elif request.file_type == "md":
            text, warnings = _decode_text_bytes(raw)
            payload = {
                "editorType": "markdown",
                "markdown": text,
                "plainText": text,
                "warnings": warnings,
                "hasUnsupportedElements": False,
            }
        elif request.file_type == "txt":
            text, warnings = _decode_text_bytes(raw)
            payload = {
                "editorType": "text",
                "text": text,
                "warnings": warnings,
                "hasUnsupportedElements": False,
            }
        elif request.file_type == "csv":
            payload = await asyncio.to_thread(
                inspect_csv_bytes, raw, request.max_csv_rows, request.max_xlsx_cols
            )
        elif request.file_type == "xlsx":
            payload = await asyncio.to_thread(
                inspect_xlsx_bytes, raw, request.max_xlsx_rows, request.max_xlsx_cols
            )
        elif request.file_type == "pdf":
            payload = await asyncio.to_thread(inspect_pdf_bytes, raw)
        else:
            raise HTTPException(status_code=400, detail="Unsupported editable format")

        return {"success": True, **payload}
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(f"Studio inspect failed ({request.file_type}): {exc}", exc_info=True)
        raise HTTPException(status_code=400, detail=f"Failed to inspect document: {exc}")


@router.post("/build-document")
async def build_document(request: BuildDocumentRequest):
    try:
        fmt = request.target_format
        extracted_text = ""
        page_count = 1
        warnings: List[str] = []
        raw_bytes: bytes

        if fmt == "docx":
            html_input = request.html_content
            if html_input is None and request.markdown_content is not None:
                html_input = _markdown_to_basic_html(request.markdown_content)
            elif html_input is None and request.text_content is not None:
                html_input = "".join(f"<p>{html.escape(line)}</p>" for line in request.text_content.splitlines())
            raw_bytes, extracted_text = await asyncio.to_thread(build_docx_bytes, html_input or "<p></p>", request.title)

        elif fmt == "md":
            content = (request.markdown_content if request.markdown_content is not None else request.text_content) or ""
            normalized = content.replace("\r\n", "\n")
            raw_bytes = normalized.encode("utf-8")
            extracted_text = normalized

        elif fmt == "txt":
            if request.text_content is not None:
                normalized = request.text_content.replace("\r\n", "\n")
            elif request.markdown_content is not None:
                normalized = request.markdown_content.replace("\r\n", "\n")
            elif request.html_content is not None:
                from services.studio_service import _strip_html_to_text
                normalized = _strip_html_to_text(request.html_content)
            else:
                normalized = ""
            raw_bytes = normalized.encode("utf-8")
            extracted_text = normalized

        elif fmt == "csv":
            rows = []
            delimiter = ","
            if request.csv_data:
                rows = request.csv_data.get("rows") or []
                delimiter = request.csv_data.get("delimiter") or ","
            elif request.xlsx_data and request.xlsx_data.get("sheets"):
                sheet_idx = int(request.xlsx_data.get("activeSheetIndex") or 0)
                sheets = request.xlsx_data["sheets"]
                chosen = sheets[sheet_idx] if 0 <= sheet_idx < len(sheets) else sheets[0]
                rows = chosen.get("rows") or []
                if len(sheets) > 1:
                    warnings.append(f'Exported active worksheet "{chosen.get("name", "Sheet1")}" to CSV.')
            raw_bytes, extracted_text = await asyncio.to_thread(build_csv_bytes, rows, delimiter)

        elif fmt == "xlsx":
            sheets = []
            if request.xlsx_data and request.xlsx_data.get("sheets"):
                sheets = request.xlsx_data["sheets"]
            elif request.csv_data and request.csv_data.get("rows"):
                sheets = [{"name": "Sheet1", "rows": request.csv_data["rows"]}]
            preserve_bytes = None
            if request.preserve_source and request.source_format == "xlsx":
                try:
                    preserve_bytes = await asyncio.to_thread(
                        _load_source_bytes,
                        file_type="xlsx",
                        storage_provider=request.preserve_source.get("storage_provider", "local"),
                        file_path=request.preserve_source.get("file_path"),
                        storage_key=request.preserve_source.get("storage_key"),
                        storage_bucket=request.preserve_source.get("storage_bucket"),
                    )
                except Exception as load_err:
                    warnings.append(f"Created clean workbook fallback ({load_err}).")
            raw_bytes, extracted_text = await asyncio.to_thread(build_xlsx_bytes, sheets, preserve_bytes)

        elif fmt == "pdf":
            if request.source_format == "pdf" and request.preserve_source:
                src_pdf = await asyncio.to_thread(
                    _load_source_bytes,
                    file_type="pdf",
                    storage_provider=request.preserve_source.get("storage_provider", "local"),
                    file_path=request.preserve_source.get("file_path"),
                    storage_key=request.preserve_source.get("storage_key"),
                    storage_bucket=request.preserve_source.get("storage_bucket"),
                )
                raw_bytes = await asyncio.to_thread(build_annotated_pdf_bytes, src_pdf, request.annotations or [])
                page_count = inspect_pdf_bytes(raw_bytes).get("pageCount", 1)
                extracted_text = ""
            else:
                html_for_pdf = request.html_content
                if not html_for_pdf and request.markdown_content is not None:
                    html_for_pdf = _markdown_to_basic_html(request.markdown_content)
                elif not html_for_pdf and request.text_content is not None:
                    html_for_pdf = "".join(f"<p>{html.escape(l) or '&nbsp;'}</p>" for l in request.text_content.splitlines())
                elif not html_for_pdf and request.csv_data:
                    rows = request.csv_data.get("rows") or []
                    headers = rows[0] if rows else []
                    body_rows = rows[1:] if len(rows) > 1 else []
                    html_for_pdf = build_table_html(headers, body_rows, title=request.title)
                elif not html_for_pdf and request.xlsx_data and request.xlsx_data.get("sheets"):
                    blocks = []
                    for sh in request.xlsx_data["sheets"]:
                        sh_rows = sh.get("rows") or []
                        sh_hdr = sh_rows[0] if sh_rows else []
                        sh_body = sh_rows[1:] if len(sh_rows) > 1 else []
                        blocks.append(build_table_html(sh_hdr, sh_body, title=sh.get("name")))
                    html_for_pdf = "".join(blocks)
                raw_bytes, page_count, extracted_text = await asyncio.to_thread(
                    build_pdf_from_html_bytes,
                    html_for_pdf or "<p></p>",
                    request.title,
                )
        else:
            raise HTTPException(status_code=400, detail="Unsupported target format")

        return {
            "success": True,
            "file_type": fmt,
            "mime_type": MIME_MAP[fmt],
            "file_size": len(raw_bytes),
            "page_count": page_count,
            "extracted_text": extracted_text,
            "warnings": warnings,
            "content_base64": base64.b64encode(raw_bytes).decode("ascii"),
        }
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(f"Studio build failed ({request.target_format}): {exc}", exc_info=True)
        raise HTTPException(status_code=400, detail=f"Failed to build document: {exc}")


@router.post("/writing-assist")
async def writing_assist(request: WritingAssistRequest):
    settings = get_settings()
    provider_name = (getattr(settings, "AI_PROVIDER", None) or "gemini").strip().lower()
    model_name = (
        getattr(settings, "GEMINI_MODEL", None)
        if provider_name == "gemini"
        else getattr(settings, "GROQ_MODEL", None) if provider_name == "groq"
        else getattr(settings, "OLLAMA_MODEL", None)
    )
    try:
        result = await asyncio.to_thread(
            generate_writing_assistance,
            action=request.action,
            text=request.text,
            document_title=request.document_title,
            target_language=request.target_language,
            custom_instruction=request.custom_instruction,
        )
        return {
            "success": True,
            **result,
            "provider": provider_name,
            "model": model_name,
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        error_code, status_code, retryable, retry_after, safe_msg = extract_provider_error_details(exc)
        logger.error(f"Writing assist failed ({request.action}, {error_code}): {exc}", exc_info=True)
        headers = {"Retry-After": str(int(retry_after))} if retry_after else None
        return JSONResponse(
            status_code=status_code,
            headers=headers,
            content={
                "success": False,
                "detail": safe_msg,
                "error": safe_msg,
                "error_code": error_code,
                "retryable": retryable,
            },
        )
