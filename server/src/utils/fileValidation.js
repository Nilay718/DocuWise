import fs from 'fs';
import path from 'path';
import ApiError from './ApiError.js';

export const ALLOWED_MIME_TO_TYPE = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'text/plain': 'txt',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

export const ALLOWED_EXT_TO_TYPE = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.txt': 'txt',
  '.jpg': 'jpg',
  '.jpeg': 'jpeg',
  '.png': 'png',
};

const CANONICAL_MIME_BY_TYPE = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
};

const MAX_DOCX_ENTRIES = 500;
const MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100MB cap
const MAX_DOCX_COMPRESSION_RATIO = 100;
const MIN_RATIO_CHECK_BYTES = 1024 * 1024; // 1MB threshold before ratio enforcement

const normalizeGroup = (fileType) => (fileType === 'jpeg' ? 'jpg' : fileType);

export const checkMimeAndExtensionMatch = (mimeType, originalFilename) => {
  const mimeGroup = ALLOWED_MIME_TO_TYPE[mimeType];
  if (!mimeGroup) {
    return {
      ok: false,
      error: `File type ${mimeType || 'unknown'} is not supported. Allowed: PDF, DOCX, TXT, JPG, PNG`,
      errorCode: 'INVALID_FILE_TYPE',
    };
  }

  const ext = path.extname(String(originalFilename || '')).toLowerCase();
  const extType = ALLOWED_EXT_TO_TYPE[ext];
  if (!extType || normalizeGroup(extType) !== mimeGroup) {
    return {
      ok: false,
      error: `File extension "${ext || 'none'}" does not match MIME type "${mimeType}"`,
      errorCode: 'FILE_EXTENSION_MISMATCH',
    };
  }

  return { ok: true, declaredType: extType, canonicalMime: CANONICAL_MIME_BY_TYPE[extType] };
};

const isZipContainerHeader = (buf) => (
  buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04
);

const isPdfHeader = (buf) => (
  buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-'
);

const isPngHeader = (buf) => (
  buf.length >= 8 &&
  buf[0] === 0x89 &&
  buf[1] === 0x50 &&
  buf[2] === 0x4e &&
  buf[3] === 0x47 &&
  buf[4] === 0x0d &&
  buf[5] === 0x0a &&
  buf[6] === 0x1a &&
  buf[7] === 0x0a
);

const isJpegHeader = (buf) => (
  buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
);

const hasDisallowedBinaryMagic = (buf) => {
  if (isPdfHeader(buf) || isPngHeader(buf) || isJpegHeader(buf) || isZipContainerHeader(buf)) {
    return true;
  }
  // ELF binary, PE/DOS executable (MZ + PE/DOS stub check when non-ASCII follows), Mach-O
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return true;
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a && (buf.includes(0x00) || (buf.length > 60 && buf.subarray(0, 64).includes(0x50)))) {
    // Reject obvious MZ/PE executables containing NUL bytes
    if (buf.includes(0x00)) return true;
  }
  if (buf.length >= 4 && (
    (buf[0] === 0xfe && buf[1] === 0xed && buf[2] === 0xfa && (buf[3] === 0xce || buf[3] === 0xcf)) ||
    (buf[0] === 0xca && buf[1] === 0xfe && buf[2] === 0xba && buf[3] === 0xbe)
  )) {
    return true;
  }
  return false;
};

/**
 * Validate a DOCX ZIP container using End-of-Central-Directory & Central Directory headers.
 * Protects against path-traversal archive entries, zip bombs, corrupt archives, and fake DOCX files.
 */
export const validateDocxZipBuffer = (buf) => {
  if (!isZipContainerHeader(buf)) {
    throw new ApiError(400, 'Uploaded DOCX file does not have a valid ZIP archive signature', 'INVALID_FILE_CONTENT');
  }

  // Locate EOCD record (0x06054b50) within last 65,557 bytes
  const minEocdOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocdOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw new ApiError(400, 'Malformed DOCX archive: missing End of Central Directory record', 'INVALID_DOCX_ARCHIVE');
  }

  const diskNum = buf.readUInt16LE(eocdOffset + 4);
  const cdDiskNum = buf.readUInt16LE(eocdOffset + 6);
  const diskEntries = buf.readUInt16LE(eocdOffset + 8);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNum !== 0 || cdDiskNum !== 0 || diskEntries !== totalEntries) {
    throw new ApiError(400, 'Multi-disk DOCX archives are not allowed', 'INVALID_DOCX_ARCHIVE');
  }

  if (totalEntries === 0 || totalEntries > MAX_DOCX_ENTRIES) {
    throw new ApiError(400, `DOCX archive entry count out of bounds (max ${MAX_DOCX_ENTRIES})`, 'INVALID_DOCX_ARCHIVE');
  }

  if (cdOffset + cdSize > eocdOffset) {
    throw new ApiError(400, 'Malformed DOCX archive: central directory exceeds file bounds', 'INVALID_DOCX_ARCHIVE');
  }

  let cursor = cdOffset;
  let cumulativeUncompressed = 0;
  let hasContentTypes = false;
  let hasWordDocument = false;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > cdOffset + cdSize || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new ApiError(400, 'Malformed DOCX archive: corrupt central directory entry', 'INVALID_DOCX_ARCHIVE');
    }

    const compressionMethod = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdOffset + cdSize) {
      throw new ApiError(400, 'Malformed DOCX archive: truncated archive entry', 'INVALID_DOCX_ARCHIVE');
    }

    const entryName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    const normalizedName = entryName.replace(/\\/g, '/');

    if (
      !entryName ||
      entryName.includes('\0') ||
      normalizedName.startsWith('/') ||
      normalizedName.split('/').includes('..') ||
      /^[A-Za-z]:/.test(normalizedName)
    ) {
      throw new ApiError(400, 'Rejected DOCX archive containing unsafe entry path', 'UNSAFE_ARCHIVE_ENTRY');
    }

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new ApiError(400, 'Oversized ZIP64 DOCX entries are not allowed', 'DOCX_SIZE_LIMIT_EXCEEDED');
    }

    if (![0, 8].includes(compressionMethod)) {
      throw new ApiError(400, 'Unsupported DOCX archive compression method', 'INVALID_DOCX_ARCHIVE');
    }

    if (localHeaderOffset >= cdOffset) {
      throw new ApiError(400, 'Malformed DOCX archive: invalid local header offset', 'INVALID_DOCX_ARCHIVE');
    }

    if (compressedSize === 0 && uncompressedSize > 0) {
      throw new ApiError(400, 'Suspicious DOCX archive entry sizes detected', 'INVALID_DOCX_ARCHIVE');
    }

    if (
      uncompressedSize > MIN_RATIO_CHECK_BYTES &&
      compressedSize > 0 &&
      uncompressedSize / compressedSize > MAX_DOCX_COMPRESSION_RATIO
    ) {
      throw new ApiError(400, 'DOCX archive exceeded safe decompression ratio', 'DOCX_COMPRESSION_BOMB');
    }

    cumulativeUncompressed += uncompressedSize;
    if (cumulativeUncompressed > MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new ApiError(400, 'DOCX archive exceeded maximum uncompressed size limit', 'DOCX_SIZE_LIMIT_EXCEEDED');
    }

    const lower = normalizedName.toLowerCase();
    if (lower === '[content_types].xml') hasContentTypes = true;
    if (lower === 'word/document.xml') hasWordDocument = true;

    cursor = recordEnd;
  }

  if (!hasContentTypes || !hasWordDocument) {
    throw new ApiError(400, 'Uploaded archive is not a valid DOCX document structure', 'INVALID_DOCX_ARCHIVE');
  }
};

export const validateTextBuffer = (buf) => {
  if (buf.includes(0x00)) {
    throw new ApiError(400, 'Binary NUL bytes are not allowed in plain text uploads', 'INVALID_FILE_CONTENT');
  }
  if (hasDisallowedBinaryMagic(buf)) {
    throw new ApiError(400, 'Uploaded TXT file appears to contain a non-text binary signature', 'INVALID_FILE_CONTENT');
  }

  // Reject heavily non-printable control-character payloads
  const sampleLen = Math.min(buf.length, 8192);
  let suspiciousControls = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const b = buf[i];
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) {
      suspiciousControls += 1;
    }
  }
  if (sampleLen > 0 && suspiciousControls / sampleLen > 0.05) {
    throw new ApiError(400, 'Uploaded TXT file contains excessive binary control bytes', 'INVALID_FILE_CONTENT');
  }
};

/**
 * Verify uploaded file contents against expected MIME + extension.
 */
export const validateUploadedFile = async (filePath, { expectedMimeType, originalFilename }) => {
  const match = checkMimeAndExtensionMatch(expectedMimeType, originalFilename);
  if (!match.ok) {
    throw new ApiError(400, match.error, match.errorCode);
  }

  const stat = await fs.promises.stat(filePath);
  if (!stat.isFile()) {
    throw new ApiError(400, 'Uploaded target is not a valid file', 'INVALID_FILE_CONTENT');
  }

  const { declaredType, canonicalMime } = match;
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const header = Buffer.alloc(Math.min(512, stat.size));
    if (header.length > 0) {
      await fh.read(header, 0, header.length, 0);
    }

    if (declaredType === 'pdf') {
      if (!isPdfHeader(header)) {
        throw new ApiError(400, 'Uploaded PDF file does not match valid %PDF signature', 'INVALID_FILE_CONTENT');
      }
    } else if (declaredType === 'png') {
      if (!isPngHeader(header)) {
        throw new ApiError(400, 'Uploaded PNG file does not match valid PNG signature', 'INVALID_FILE_CONTENT');
      }
    } else if (declaredType === 'jpg' || declaredType === 'jpeg') {
      if (!isJpegHeader(header)) {
        throw new ApiError(400, 'Uploaded JPEG file does not match valid JPEG signature', 'INVALID_FILE_CONTENT');
      }
    } else if (declaredType === 'docx') {
      if (!isZipContainerHeader(header)) {
        throw new ApiError(400, 'Uploaded DOCX file does not match valid ZIP/DOCX signature', 'INVALID_FILE_CONTENT');
      }
    }
  } finally {
    await fh.close();
  }

  if (declaredType === 'docx') {
    const fullBuf = await fs.promises.readFile(filePath);
    validateDocxZipBuffer(fullBuf);
  } else if (declaredType === 'txt') {
    const fullBuf = await fs.promises.readFile(filePath);
    validateTextBuffer(fullBuf);
  }

  return {
    fileType: declaredType,
    mimeType: canonicalMime,
  };
};
