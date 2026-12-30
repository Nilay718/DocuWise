import fs from 'fs';
import path from 'path';
import config from '../config/index.js';
import ApiError from './ApiError.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const normalizeForPathCheck = (p) => (
  process.platform === 'win32' ? p.toLowerCase() : p
);

/**
 * Verify targetPath resolves strictly inside rootDir to prevent path traversal accesses or deletions.
 */
export function isPathStrictlyInsideDir(rootDir, targetPath) {
  const rootNorm = normalizeForPathCheck(path.resolve(rootDir));
  const targetNorm = normalizeForPathCheck(path.resolve(targetPath));
  const prefix = rootNorm.endsWith(path.sep) ? rootNorm : `${rootNorm}${path.sep}`;
  return targetNorm.startsWith(prefix);
}

/**
 * Resolve a stored document file path strictly within UPLOAD_DIR (including symlink realpath verification).
 */
export function resolveSafeUploadFilePath(doc, uploadDirOverride = null) {
  const rawRoot = uploadDirOverride || process.env.UPLOAD_DIR || config.upload?.dir || './uploads';
  const configuredRoot = path.resolve(rawRoot);
  let realRoot = configuredRoot;
  try {
    realRoot = fs.realpathSync(configuredRoot);
  } catch {
    realRoot = configuredRoot;
  }

  let candidateTarget = null;
  if (doc?.filePath) {
    candidateTarget = path.isAbsolute(doc.filePath)
      ? path.resolve(doc.filePath)
      : path.resolve(configuredRoot, doc.filePath);
    // Reject relative traversal or non-configured relative paths like './uploads/x' unless inside realRoot
    const legacyCwdResolved = path.resolve(doc.filePath);
    if (!isPathStrictlyInsideDir(configuredRoot, candidateTarget) && isPathStrictlyInsideDir(configuredRoot, legacyCwdResolved)) {
      candidateTarget = legacyCwdResolved;
    }
  } else if (doc?.storedFilename) {
    candidateTarget = path.resolve(configuredRoot, path.basename(doc.storedFilename));
  } else {
    throw new ApiError(404, 'File not found on disk', 'FILE_NOT_FOUND');
  }

  if (!isPathStrictlyInsideDir(configuredRoot, candidateTarget) && !isPathStrictlyInsideDir(realRoot, candidateTarget)) {
    throw new ApiError(403, 'Access denied: file path resolves outside upload storage directory', 'INVALID_FILE_PATH');
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync(candidateTarget);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new ApiError(404, 'File not found on disk', 'FILE_NOT_FOUND');
    }
    throw err;
  }

  if (!isPathStrictlyInsideDir(realRoot, realTarget)) {
    throw new ApiError(403, 'Access denied: file path resolves outside upload storage directory', 'INVALID_FILE_PATH');
  }

  return realTarget;
}

/**
 * Retry an async operation with linear backoff when shouldRetry(error) returns true.
 */
export async function withRetry(fn, { attempts = 3, baseDelayMs = 100, shouldRetry = () => true } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (attempt >= attempts || !shouldRetry(error)) {
        throw error;
      }
      await sleep(baseDelayMs * attempt);
    }
  }
  throw lastError;
}

export function isTransientHttpError(err) {
  const status = err?.response?.status;
  return !status || status >= 500 || status === 429;
}

/**
 * Safely delete an uploaded document file inside UPLOAD_DIR with transient lock retries.
 * Missing files (ENOENT) are treated as already cleaned up.
 */
export async function deleteUploadedFile(doc, uploadDirOverride = null, options = {}) {
  const uploadRoot = path.resolve(uploadDirOverride || config.upload?.dir || './uploads');
  const baseDelayMs = Number.isFinite(options.baseDelayMs) ? options.baseDelayMs : 75;
  let resolvedTarget = null;

  if (doc.filePath) {
    resolvedTarget = path.resolve(doc.filePath);
  } else if (doc.storedFilename) {
    resolvedTarget = path.resolve(uploadRoot, path.basename(doc.storedFilename));
  } else {
    return { deleted: false, skippedMissingPath: true };
  }

  if (!isPathStrictlyInsideDir(uploadRoot, resolvedTarget)) {
    throw new Error(`Refusing to delete file outside UPLOAD_DIR for document ${doc._id}`);
  }

  await withRetry(
    async () => {
      try {
        await fs.promises.unlink(resolvedTarget);
      } catch (err) {
        if (err?.code === 'ENOENT') {
          return;
        }
        throw err;
      }
    },
    {
      attempts: 3,
      baseDelayMs,
      shouldRetry: (err) => ['EBUSY', 'EPERM', 'EAGAIN'].includes(err?.code),
    }
  );

  return { deleted: true };
}
