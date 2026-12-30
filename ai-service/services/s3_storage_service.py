"""S3-compatible object retrieval service for AWS S3, Cloudflare R2, and MinIO."""

from __future__ import annotations

import os
import tempfile
from typing import Optional

import boto3
from botocore.config import Config as BotoConfig
from botocore.exceptions import BotoCoreError, ClientError

from config import get_settings
from utils.file_validation import ALLOWED_FILE_TYPES, validate_s3_key
from utils.logger import get_logger

logger = get_logger(__name__)

_DOWNLOAD_CHUNK_BYTES = 256 * 1024


class S3StorageError(Exception):
    """Base error for S3 retrieval failures."""

    def __init__(self, message: str, *, status_code: int = 503):
        super().__init__(message)
        self.status_code = status_code


class S3ObjectNotFoundError(S3StorageError):
    def __init__(self, message: str = "Stored document object not found"):
        super().__init__(message, status_code=404)


class S3PayloadTooLargeError(S3StorageError):
    def __init__(self, message: str = "Stored document exceeds maximum allowed upload size"):
        super().__init__(message, status_code=400)


def _remove_file_quietly(path: Optional[str]) -> None:
    if not path:
        return
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass
    except Exception as exc:
        logger.warning(f"Failed to remove temporary file {path}: {exc}")


class S3StorageService:
    """Downloads S3-compatible objects into size-bounded temporary files for ingestion."""

    def __init__(self, settings=None, client=None):
        self._settings_override = settings
        self._client_override = client
        self._cached_client = None

    def _get_settings(self):
        return self._settings_override or get_settings()

    def _get_client(self):
        if self._client_override is not None:
            return self._client_override
        if self._cached_client is None:
            cfg = self._get_settings()
            boto_cfg = BotoConfig(
                connect_timeout=float(cfg.S3_TIMEOUT),
                read_timeout=float(cfg.S3_TIMEOUT),
                retries={"max_attempts": 3, "mode": "standard"},
                s3={"addressing_style": "path" if cfg.S3_FORCE_PATH_STYLE else "auto"},
            )
            kwargs = {
                "region_name": (cfg.S3_REGION or "auto").strip() or "auto",
                "config": boto_cfg,
            }
            if (cfg.S3_ENDPOINT or "").strip():
                kwargs["endpoint_url"] = cfg.S3_ENDPOINT.strip()
            if (cfg.S3_ACCESS_KEY_ID or "").strip() and (cfg.S3_SECRET_ACCESS_KEY or "").strip():
                kwargs["aws_access_key_id"] = cfg.S3_ACCESS_KEY_ID.strip()
                kwargs["aws_secret_access_key"] = cfg.S3_SECRET_ACCESS_KEY.strip()
            self._cached_client = boto3.client("s3", **kwargs)
        return self._cached_client

    def download_to_temp_file(
        self,
        storage_key: str,
        file_type: str,
        *,
        bucket: Optional[str] = None,
        max_file_size: Optional[int] = None,
    ) -> str:
        """Download an S3 object into a temporary file, enforcing size limits and cleanup on error."""
        cfg = self._get_settings()
        safe_key = validate_s3_key(storage_key)
        ftype = (file_type or "").strip().lower()
        if ftype not in ALLOWED_FILE_TYPES:
            raise S3StorageError("Unsupported file type", status_code=400)

        target_bucket = (bucket or cfg.S3_BUCKET or "").strip()
        if not target_bucket:
            raise S3StorageError("S3_BUCKET is not configured for object retrieval", status_code=503)

        size_limit = int(max_file_size if max_file_size is not None else getattr(cfg, "MAX_FILE_SIZE", 52428800))
        client = self._get_client()

        try:
            response = client.get_object(Bucket=target_bucket, Key=safe_key)
        except ClientError as exc:
            err_info = exc.response.get("Error", {}) if hasattr(exc, "response") else {}
            code = str(err_info.get("Code", ""))
            http_status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode") if hasattr(exc, "response") else None
            if code in ("NoSuchKey", "404", "NotFound", "NoSuchBucket") or http_status == 404:
                raise S3ObjectNotFoundError(f"S3 object not found for key '{safe_key}'") from exc
            if code in ("AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch") or http_status in (401, 403):
                raise S3StorageError("Object storage access denied", status_code=503) from exc
            raise S3StorageError(f"Failed to retrieve object from storage: {code or exc}", status_code=503) from exc
        except BotoCoreError as exc:
            raise S3StorageError(f"Transient object storage error: {exc}", status_code=503) from exc

        body = response.get("Body")
        if body is None:
            raise S3ObjectNotFoundError("Object storage response contained no body")

        content_length = response.get("ContentLength")
        if content_length is not None and int(content_length) > size_limit:
            if hasattr(body, "close"):
                body.close()
            raise S3PayloadTooLargeError(
                f"Document size ({int(content_length)} bytes) exceeds MAX_FILE_SIZE ({size_limit} bytes)"
            )

        temp_path = None
        total_bytes = 0
        try:
            fd, temp_path = tempfile.mkstemp(prefix="docuwise_s3_", suffix=f".{ftype}")
            with os.fdopen(fd, "wb") as tmp_file:
                while True:
                    chunk = body.read(_DOWNLOAD_CHUNK_BYTES)
                    if not chunk:
                        break
                    total_bytes += len(chunk)
                    if total_bytes > size_limit:
                        raise S3PayloadTooLargeError(
                            f"Downloaded document exceeds MAX_FILE_SIZE ({size_limit} bytes)"
                        )
                    tmp_file.write(chunk)
            return temp_path
        except Exception:
            _remove_file_quietly(temp_path)
            raise
        finally:
            if hasattr(body, "close"):
                try:
                    body.close()
                except Exception:
                    pass
