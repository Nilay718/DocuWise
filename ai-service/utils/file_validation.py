import os
import zipfile
from typing import Tuple


ALLOWED_FILE_TYPES = {"pdf", "docx", "txt", "jpg", "jpeg", "png"}
MAX_DOCX_ENTRIES = 500
MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES = 100 * 1024 * 1024
MAX_DOCX_COMPRESSION_RATIO = 100
MIN_RATIO_CHECK_BYTES = 1024 * 1024


def validate_s3_key(storage_key: str) -> str:
    """Validate an S3 object key against traversal segments, leading slashes, and control chars."""
    if not storage_key or not isinstance(storage_key, str):
        raise ValueError("Missing storage_key")
    cleaned = storage_key.strip().lstrip("/")
    if (
        not cleaned
        or len(cleaned) > 512
        or "\x00" in cleaned
        or "\r" in cleaned
        or "\n" in cleaned
        or "\\" in cleaned
        or ".." in cleaned.split("/")
    ):
        raise ValueError("Invalid S3 storage_key")
    return cleaned


def resolve_safe_upload_path(file_path: str, upload_dir: str) -> str:
    """
    Strictly verify that `file_path` resolves inside `upload_dir` via realpath.
    Blocks relative traversal (`..`), absolute escapes, and symlink escapes.
    """
    if not file_path or not isinstance(file_path, str):
        raise ValueError("Missing file path")
    if "\x00" in file_path or "\r" in file_path or "\n" in file_path:
        raise ValueError("Invalid control characters in file path")

    if not upload_dir or not isinstance(upload_dir, str) or not upload_dir.strip():
        raise ValueError("UPLOAD_DIR is not configured")

    real_root = os.path.realpath(os.path.abspath(upload_dir.strip()))
    candidate = file_path.strip()

    # Relative paths are anchored strictly against real_root rather than process cwd
    if not os.path.isabs(candidate):
        # Reject explicit parent traversal segments early too
        norm_parts = candidate.replace("\\", "/").split("/")
        if ".." in norm_parts:
            raise ValueError("Path traversal segments are not allowed")
        candidate = os.path.join(real_root, candidate)

    real_target = os.path.realpath(os.path.abspath(candidate))

    try:
        common = os.path.commonpath([real_root, real_target])
    except ValueError as exc:
        # e.g., different Windows drive letters
        raise ValueError("File path resolves outside UPLOAD_DIR") from exc

    norm_root = os.path.normcase(real_root)
    norm_common = os.path.normcase(common)
    norm_target = os.path.normcase(real_target)

    if norm_common != norm_root or norm_target == norm_root:
        raise ValueError("File path must resolve strictly inside UPLOAD_DIR")

    return real_target


def validate_docx_zip(file_path: str) -> None:
    """Validate DOCX ZIP archive integrity, entry paths, count, and decompression limits."""
    try:
        with zipfile.ZipFile(file_path, "r") as zf:
            infos = zf.infolist()
            if not infos or len(infos) > MAX_DOCX_ENTRIES:
                raise ValueError("DOCX archive entry count out of bounds")

            total_uncompressed = 0
            names_lower = set()
            for info in infos:
                name = info.filename
                normalized = name.replace("\\", "/")
                if (
                    not name
                    or "\x00" in name
                    or normalized.startswith("/")
                    or ".." in normalized.split("/")
                    or (len(normalized) >= 2 and normalized[1] == ":" and normalized[0].isalpha())
                ):
                    raise ValueError("DOCX archive contains unsafe entry path")

                if info.file_size > MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES:
                    raise ValueError("DOCX archive entry exceeds maximum size")
                if info.compress_size == 0 and info.file_size > 0:
                    raise ValueError("Suspicious zero-compressed-size entry in DOCX")
                if (
                    info.file_size > MIN_RATIO_CHECK_BYTES
                    and info.compress_size > 0
                    and (info.file_size / info.compress_size) > MAX_DOCX_COMPRESSION_RATIO
                ):
                    raise ValueError("DOCX archive exceeded safe decompression ratio")

                total_uncompressed += info.file_size
                if total_uncompressed > MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES:
                    raise ValueError("DOCX archive exceeded maximum uncompressed limit")

                names_lower.add(normalized.lower())

            if "[content_types].xml" not in names_lower or "word/document.xml" not in names_lower:
                raise ValueError("Archive does not match DOCX structure")
    except zipfile.BadZipFile as exc:
        raise ValueError("Invalid DOCX ZIP archive") from exc


def validate_file_signature(file_path: str, declared_type: str) -> Tuple[bool, str]:
    """Validate magic bytes / text safety of a file already confirmed inside UPLOAD_DIR."""
    ftype = (declared_type or "").lower()
    if ftype not in ALLOWED_FILE_TYPES:
        return False, "Unsupported file type"

    if not os.path.isfile(file_path):
        return False, "File does not exist on disk"

    with open(file_path, "rb") as f:
        header = f.read(512)

    if ftype == "pdf":
        if not header.startswith(b"%PDF-"):
            return False, "Invalid PDF file signature"
    elif ftype == "png":
        if not header.startswith(b"\x89PNG\r\n\x1a\n"):
            return False, "Invalid PNG file signature"
    elif ftype in ("jpg", "jpeg"):
        if not header.startswith(b"\xff\xd8\xff"):
            return False, "Invalid JPEG file signature"
    elif ftype == "docx":
        if not header.startswith(b"PK\x03\x04"):
            return False, "Invalid DOCX archive signature"
        validate_docx_zip(file_path)
    elif ftype == "txt":
        with open(file_path, "rb") as f:
            sample = f.read(65536)
        if b"\x00" in sample:
            return False, "Binary NUL bytes not allowed in TXT"
        if sample.startswith((b"%PDF-", b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff", b"PK\x03\x04", b"\x7fELF")):
            return False, "TXT payload matches binary file signature"

    return True, ""
