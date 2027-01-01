import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import ApiError from './ApiError.js';

export const ALLOWED_MIME_TO_TYPE = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/x-markdown': 'md',
  'text/csv': 'csv',
  'application/csv': 'csv',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

export const ALLOWED_EXT_TO_TYPE = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.xlsx': 'xlsx',
  '.pptx': 'pptx',
  '.txt': 'txt',
  '.md': 'md',
  '.csv': 'csv',
  '.jpg': 'jpg',
  '.jpeg': 'jpeg',
  '.png': 'png',
};

const CANONICAL_MIME_BY_TYPE = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
};

const OFFICE_ZIP_TYPES = new Set(['docx', 'xlsx', 'pptx']);
const TEXT_BASED_TYPES = new Set(['txt', 'md', 'csv']);

const MAX_DOCX_ENTRIES = 500;
const MAX_OFFICE_ENTRIES = 1000;
const MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100MB cap
const MAX_DOCX_COMPRESSION_RATIO = 100;
const MIN_RATIO_CHECK_BYTES = 1024 * 1024; // 1MB threshold before ratio enforcement

const normalizeGroup = (fileType) => (fileType === 'jpeg' ? 'jpg' : fileType);

export const checkMimeAndExtensionMatch = (mimeType, originalFilename) => {
  const ext = path.extname(String(originalFilename || '')).toLowerCase();
  const normalizedMime = String(mimeType || '').split(';')[0].trim().toLowerCase();

  // Explicitly fail legacy binary .ppt with an actionable error message
  if (ext === '.ppt' || normalizedMime === 'application/vnd.ms-powerpoint') {
    return {
      ok: false,
      error: 'Legacy binary .ppt files are not safely supported. Please save as .pptx or .pdf before uploading.',
      errorCode: 'LEGACY_FORMAT_UNSUPPORTED',
    };
  }

  // Browsers frequently report .md as text/plain (or octet-stream), and .csv as application/vnd.ms-excel or text/plain
  if (ext === '.md' && ['text/markdown', 'text/x-markdown', 'text/plain', 'application/octet-stream'].includes(normalizedMime)) {
    return { ok: true, declaredType: 'md', canonicalMime: CANONICAL_MIME_BY_TYPE.md };
  }
  if (ext === '.csv' && ['text/csv', 'application/csv', 'application/vnd.ms-excel', 'text/plain'].includes(normalizedMime)) {
    return { ok: true, declaredType: 'csv', canonicalMime: CANONICAL_MIME_BY_TYPE.csv };
  }

  const mimeGroup = ALLOWED_MIME_TO_TYPE[normalizedMime];
  if (!mimeGroup) {
    return {
      ok: false,
      error: `File type ${mimeType || 'unknown'} is not supported. Allowed: PDF, DOCX, XLSX, PPTX, MD, CSV, TXT, JPG, PNG`,
      errorCode: 'INVALID_FILE_TYPE',
    };
  }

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

const isOleCompoundHeader = (buf) => (
  buf.length >= 8 &&
  buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0 &&
  buf[4] === 0xa1 && buf[5] === 0xb1 && buf[6] === 0x1a && buf[7] === 0xe1
);

const hasDisallowedBinaryMagic = (buf) => {
  if (isPdfHeader(buf) || isPngHeader(buf) || isJpegHeader(buf) || isZipContainerHeader(buf) || isOleCompoundHeader(buf)) {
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
 * Validate an Office OpenXML ZIP container (.docx, .xlsx, .pptx) using End-of-Central-Directory
 * & Central Directory headers. Protects against path traversal, macros, zip bombs, and spoofed files.
 */
export const validateOfficeZipBuffer = (buf, declaredType = 'docx') => {
  const label = String(declaredType || 'docx').toUpperCase();
  const maxEntries = declaredType === 'docx' ? MAX_DOCX_ENTRIES : MAX_OFFICE_ENTRIES;

  if (!isZipContainerHeader(buf)) {
    throw new ApiError(400, `Uploaded ${label} file does not have a valid ZIP archive signature`, 'INVALID_FILE_CONTENT');
  }

  const minEocdOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocdOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw new ApiError(400, `Malformed ${label} archive: missing End of Central Directory record`, 'INVALID_DOCX_ARCHIVE');
  }

  const diskNum = buf.readUInt16LE(eocdOffset + 4);
  const cdDiskNum = buf.readUInt16LE(eocdOffset + 6);
  const diskEntries = buf.readUInt16LE(eocdOffset + 8);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNum !== 0 || cdDiskNum !== 0 || diskEntries !== totalEntries) {
    throw new ApiError(400, `Multi-disk ${label} archives are not allowed`, 'INVALID_DOCX_ARCHIVE');
  }

  if (totalEntries === 0 || totalEntries > maxEntries) {
    throw new ApiError(400, `${label} archive entry count out of bounds (max ${maxEntries})`, 'INVALID_DOCX_ARCHIVE');
  }

  if (cdOffset + cdSize > eocdOffset) {
    throw new ApiError(400, `Malformed ${label} archive: central directory exceeds file bounds`, 'INVALID_DOCX_ARCHIVE');
  }

  let cursor = cdOffset;
  let cumulativeUncompressed = 0;
  let hasContentTypes = false;
  let hasPrimaryPart = false;
  const expectedPrimaryPart =
    declaredType === 'xlsx' ? 'xl/workbook.xml'
      : declaredType === 'pptx' ? 'ppt/presentation.xml'
        : 'word/document.xml';

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > cdOffset + cdSize || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new ApiError(400, `Malformed ${label} archive: corrupt central directory entry`, 'INVALID_DOCX_ARCHIVE');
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
      throw new ApiError(400, `Malformed ${label} archive: truncated archive entry`, 'INVALID_DOCX_ARCHIVE');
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
      throw new ApiError(400, `Rejected ${label} archive containing unsafe entry path`, 'UNSAFE_ARCHIVE_ENTRY');
    }

    const lower = normalizedName.toLowerCase();
    if (lower.endsWith('vbaproject.bin')) {
      throw new ApiError(400, `Macro-enabled ${label} files are not allowed`, 'UNSAFE_ARCHIVE_ENTRY');
    }

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new ApiError(400, `Oversized ZIP64 ${label} entries are not allowed`, 'DOCX_SIZE_LIMIT_EXCEEDED');
    }

    if (![0, 8].includes(compressionMethod)) {
      throw new ApiError(400, `Unsupported ${label} archive compression method`, 'INVALID_DOCX_ARCHIVE');
    }

    if (localHeaderOffset >= cdOffset) {
      throw new ApiError(400, `Malformed ${label} archive: invalid local header offset`, 'INVALID_DOCX_ARCHIVE');
    }

    if (compressedSize === 0 && uncompressedSize > 0) {
      throw new ApiError(400, `Suspicious ${label} archive entry sizes detected`, 'INVALID_DOCX_ARCHIVE');
    }

    if (
      uncompressedSize > MIN_RATIO_CHECK_BYTES &&
      compressedSize > 0 &&
      uncompressedSize / compressedSize > MAX_DOCX_COMPRESSION_RATIO
    ) {
      throw new ApiError(400, `${label} archive exceeded safe decompression ratio`, 'DOCX_COMPRESSION_BOMB');
    }

    cumulativeUncompressed += uncompressedSize;
    if (cumulativeUncompressed > MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new ApiError(400, `${label} archive exceeded maximum uncompressed size limit`, 'DOCX_SIZE_LIMIT_EXCEEDED');
    }

    if (lower === '[content_types].xml') hasContentTypes = true;
    if (lower === expectedPrimaryPart) hasPrimaryPart = true;

    cursor = recordEnd;
  }

  if (!hasContentTypes || !hasPrimaryPart) {
    throw new ApiError(400, `Uploaded archive is not a valid ${label} document structure`, 'INVALID_DOCX_ARCHIVE');
  }
};

export const validateDocxZipBuffer = (buf) => validateOfficeZipBuffer(buf, 'docx');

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

export const computeFileSha256 = (filePath) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });

/**
 * Validate Office OpenXML ZIP metadata using bounded file descriptor reads (tail EOCD + Central Directory)
 * so 50 MB archives do not need full-file RAM buffering.
 */
const validateOfficeZipFileDescriptor = async (fh, fileSize, declaredType) => {
  const label = String(declaredType || 'docx').toUpperCase();
  const maxEntries = declaredType === 'docx' ? MAX_DOCX_ENTRIES : MAX_OFFICE_ENTRIES;
  const tailLen = Math.min(fileSize, 65557);
  if (tailLen < 22) {
    throw new ApiError(400, `Malformed ${label} archive: missing End of Central Directory record`, 'INVALID_DOCX_ARCHIVE');
  }
  const tailOffset = fileSize - tailLen;
  const tailBuf = Buffer.alloc(tailLen);
  await fh.read(tailBuf, 0, tailLen, tailOffset);

  let eocdLocal = -1;
  for (let i = tailBuf.length - 22; i >= 0; i -= 1) {
    if (tailBuf.readUInt32LE(i) === 0x06054b50) {
      eocdLocal = i;
      break;
    }
  }
  if (eocdLocal === -1) {
    throw new ApiError(400, `Malformed ${label} archive: missing End of Central Directory record`, 'INVALID_DOCX_ARCHIVE');
  }

  const eocdFileOffset = tailOffset + eocdLocal;
  const diskNum = tailBuf.readUInt16LE(eocdLocal + 4);
  const cdDiskNum = tailBuf.readUInt16LE(eocdLocal + 6);
  const diskEntries = tailBuf.readUInt16LE(eocdLocal + 8);
  const totalEntries = tailBuf.readUInt16LE(eocdLocal + 10);
  const cdSize = tailBuf.readUInt32LE(eocdLocal + 12);
  const cdOffset = tailBuf.readUInt32LE(eocdLocal + 16);

  if (diskNum !== 0 || cdDiskNum !== 0 || diskEntries !== totalEntries) {
    throw new ApiError(400, `Multi-disk ${label} archives are not allowed`, 'INVALID_DOCX_ARCHIVE');
  }
  if (totalEntries === 0 || totalEntries > maxEntries) {
    throw new ApiError(400, `${label} archive entry count out of bounds (max ${maxEntries})`, 'INVALID_DOCX_ARCHIVE');
  }
  if (cdOffset + cdSize > eocdFileOffset || cdSize > 16 * 1024 * 1024) {
    throw new ApiError(400, `Malformed ${label} archive: central directory exceeds file bounds`, 'INVALID_DOCX_ARCHIVE');
  }

  const cdBuf = Buffer.alloc(cdSize);
  let cdRead = 0;
  while (cdRead < cdSize) {
    const { bytesRead } = await fh.read(cdBuf, cdRead, cdSize - cdRead, cdOffset + cdRead);
    if (!bytesRead) break;
    cdRead += bytesRead;
  }
  if (cdRead < cdSize) {
    throw new ApiError(400, `Malformed ${label} archive: truncated central directory`, 'INVALID_DOCX_ARCHIVE');
  }

  let cursor = 0;
  let cumulativeUncompressed = 0;
  let hasContentTypes = false;
  let hasPrimaryPart = false;
  const expectedPrimaryPart =
    declaredType === 'xlsx' ? 'xl/workbook.xml'
      : declaredType === 'pptx' ? 'ppt/presentation.xml'
        : 'word/document.xml';

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > cdSize || cdBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new ApiError(400, `Malformed ${label} archive: corrupt central directory entry`, 'INVALID_DOCX_ARCHIVE');
    }
    const compressionMethod = cdBuf.readUInt16LE(cursor + 10);
    const compressedSize = cdBuf.readUInt32LE(cursor + 20);
    const uncompressedSize = cdBuf.readUInt32LE(cursor + 24);
    const nameLen = cdBuf.readUInt16LE(cursor + 28);
    const extraLen = cdBuf.readUInt16LE(cursor + 30);
    const commentLen = cdBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = cdBuf.readUInt32LE(cursor + 42);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdSize) {
      throw new ApiError(400, `Malformed ${label} archive: truncated archive entry`, 'INVALID_DOCX_ARCHIVE');
    }

    const entryName = cdBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    const normalizedName = entryName.replace(/\\/g, '/');
    if (
      !entryName ||
      entryName.includes('\0') ||
      normalizedName.startsWith('/') ||
      normalizedName.split('/').includes('..') ||
      /^[A-Za-z]:/.test(normalizedName)
    ) {
      throw new ApiError(400, `Rejected ${label} archive containing unsafe entry path`, 'UNSAFE_ARCHIVE_ENTRY');
    }

    const lower = normalizedName.toLowerCase();
    if (lower.endsWith('vbaproject.bin')) {
      throw new ApiError(400, `Macro-enabled ${label} files are not allowed`, 'UNSAFE_ARCHIVE_ENTRY');
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new ApiError(400, `Oversized ZIP64 ${label} entries are not allowed`, 'DOCX_SIZE_LIMIT_EXCEEDED');
    }
    if (![0, 8].includes(compressionMethod)) {
      throw new ApiError(400, `Unsupported ${label} archive compression method`, 'INVALID_DOCX_ARCHIVE');
    }
    if (localHeaderOffset >= cdOffset) {
      throw new ApiError(400, `Malformed ${label} archive: invalid local header offset`, 'INVALID_DOCX_ARCHIVE');
    }
    if (compressedSize === 0 && uncompressedSize > 0) {
      throw new ApiError(400, `Suspicious ${label} archive entry sizes detected`, 'INVALID_DOCX_ARCHIVE');
    }
    if (
      uncompressedSize > MIN_RATIO_CHECK_BYTES &&
      compressedSize > 0 &&
      uncompressedSize / compressedSize > MAX_DOCX_COMPRESSION_RATIO
    ) {
      throw new ApiError(400, `${label} archive exceeded safe decompression ratio`, 'DOCX_COMPRESSION_BOMB');
    }

    cumulativeUncompressed += uncompressedSize;
    if (cumulativeUncompressed > MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new ApiError(400, `${label} archive exceeded maximum uncompressed size limit`, 'DOCX_SIZE_LIMIT_EXCEEDED');
    }
    if (lower === '[content_types].xml') hasContentTypes = true;
    if (lower === expectedPrimaryPart) hasPrimaryPart = true;
    cursor = recordEnd;
  }

  if (!hasContentTypes || !hasPrimaryPart) {
    throw new ApiError(400, `Uploaded archive is not a valid ${label} document structure`, 'INVALID_DOCX_ARCHIVE');
  }
};

/**
 * Validate plain-text uploads (.txt, .md, .csv) incrementally via read stream without buffering up to 50 MB.
 */
const validateTextStreamAndHash = (filePath) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
    let checkedPrefix = false;
    let sampledBytes = 0;
    let suspiciousControls = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      stream.destroy();
      reject(err);
    };

    stream.on('data', (chunk) => {
      if (settled) return;
      if (!checkedPrefix) {
        checkedPrefix = true;
        if (hasDisallowedBinaryMagic(chunk.subarray(0, 512))) {
          return fail(new ApiError(400, 'Uploaded TXT file appears to contain a non-text binary signature', 'INVALID_FILE_CONTENT'));
        }
      }
      if (chunk.includes(0x00)) {
        return fail(new ApiError(400, 'Binary NUL bytes are not allowed in plain text uploads', 'INVALID_FILE_CONTENT'));
      }
      if (sampledBytes < 8192) {
        const take = Math.min(chunk.length, 8192 - sampledBytes);
        for (let i = 0; i < take; i += 1) {
          const b = chunk[i];
          if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) {
            suspiciousControls += 1;
          }
        }
        sampledBytes += take;
        if (sampledBytes > 64 && suspiciousControls / sampledBytes > 0.05) {
          return fail(new ApiError(400, 'Uploaded TXT file contains excessive binary control bytes', 'INVALID_FILE_CONTENT'));
        }
      }
      hash.update(chunk);
    });

    stream.on('error', (err) => fail(err));
    stream.on('end', () => {
      if (settled) return;
      if (sampledBytes > 0 && suspiciousControls / sampledBytes > 0.05) {
        return reject(new ApiError(400, 'Uploaded TXT file contains excessive binary control bytes', 'INVALID_FILE_CONTENT'));
      }
      settled = true;
      resolve(hash.digest('hex'));
    });
  });

/**
 * Verify uploaded file contents against expected MIME + extension and compute SHA-256 hash.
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
    } else if (OFFICE_ZIP_TYPES.has(declaredType)) {
      if (!isZipContainerHeader(header)) {
        throw new ApiError(400, `Uploaded ${declaredType.toUpperCase()} file does not match valid ZIP signature`, 'INVALID_FILE_CONTENT');
      }
      await validateOfficeZipFileDescriptor(fh, stat.size, declaredType);
    }
  } finally {
    await fh.close();
  }

  let sha256;
  if (TEXT_BASED_TYPES.has(declaredType)) {
    sha256 = await validateTextStreamAndHash(filePath);
  } else {
    sha256 = await computeFileSha256(filePath);
  }

  return {
    fileType: declaredType,
    mimeType: canonicalMime,
    sha256,
  };
};
