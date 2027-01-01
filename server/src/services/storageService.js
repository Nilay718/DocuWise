import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import config from '../config/index.js';
import ApiError from '../utils/ApiError.js';
import {
  deleteUploadedFile,
  resolveSafeUploadFilePath,
  withRetry,
} from '../utils/deletionHelpers.js';
import logger from '../utils/logger.js';

export const isS3NotFoundError = (err) => {
  const status = err?.$metadata?.httpStatusCode;
  const code = err?.name || err?.Code || err?.code;
  return status === 404 || code === 'NoSuchKey' || code === 'NotFound' || code === 'NoSuchBucket';
};

export const isTransientS3Error = (err) => {
  if (isS3NotFoundError(err)) return false;
  const status = err?.$metadata?.httpStatusCode;
  if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return false;
  }
  const code = err?.name || err?.Code || err?.code || '';
  if (['AccessDenied', 'InvalidAccessKeyId', 'SignatureDoesNotMatch', 'CredentialsProviderError'].includes(code)) {
    return false;
  }
  return true;
};

export const validateSafeObjectKey = (storageKey) => {
  const cleaned = String(storageKey || '').trim().replace(/^\/+/, '');
  if (
    !cleaned ||
    cleaned.length > 512 ||
    cleaned.includes('\0') ||
    cleaned.includes('\r') ||
    cleaned.includes('\n') ||
    cleaned.includes('\\') ||
    cleaned.split('/').includes('..')
  ) {
    throw new ApiError(400, 'Invalid object storage key', 'INVALID_STORAGE_KEY');
  }
  return cleaned;
};

const toNodeReadableStream = (body) => {
  if (!body) {
    throw new ApiError(404, 'File body not found in object storage', 'FILE_NOT_FOUND');
  }
  if (typeof body.pipe === 'function') {
    return body;
  }
  if (typeof body.transformToWebStream === 'function') {
    return Readable.fromWeb(body.transformToWebStream());
  }
  if (typeof body[Symbol.asyncIterator] === 'function') {
    return Readable.from(body);
  }
  throw new ApiError(502, 'Unsupported S3 stream response type', 'STORAGE_STREAM_ERROR');
};

export class StorageService {
  constructor(options = {}) {
    this._storageConfig = options.storageConfig || null;
    this._s3ClientOverride = options.s3Client || null;
    this._cachedS3Client = null;
  }

  _getStorageConfig() {
    return this._storageConfig || config.storage || {
      driver: 'local',
      s3: {
        bucket: '',
        region: 'auto',
        endpoint: '',
        accessKeyId: '',
        secretAccessKey: '',
        forcePathStyle: false,
        keyPrefix: 'documents',
        timeoutMs: 30000,
      },
    };
  }

  getDriver() {
    return this._getStorageConfig().driver === 's3' ? 's3' : 'local';
  }

  resolveDocumentProvider(doc) {
    if (doc?.storageProvider === 's3') return 's3';
    return 'local';
  }

  buildObjectKey({ ownerId, storedFilename, prefix = null }) {
    const ownerSegment = String(ownerId || '').trim();
    if (!ownerSegment || !/^[A-Za-z0-9_-]{1,64}$/.test(ownerSegment)) {
      throw new ApiError(400, 'Invalid document owner identifier for storage key', 'INVALID_STORAGE_KEY');
    }
    const baseName = path.basename(String(storedFilename || '').trim());
    if (!baseName || baseName === '.' || baseName === '..') {
      throw new ApiError(400, 'Invalid filename for storage key', 'INVALID_STORAGE_KEY');
    }
    const s3Cfg = this._getStorageConfig().s3 || {};
    const effectivePrefix = (prefix !== null ? String(prefix) : String(s3Cfg.keyPrefix || 'documents'))
      .trim()
      .replace(/^\/+|\/+$/g, '');
    const rawKey = effectivePrefix ? `${effectivePrefix}/${ownerSegment}/${baseName}` : `${ownerSegment}/${baseName}`;
    return validateSafeObjectKey(rawKey);
  }

  _getS3Client() {
    if (this._s3ClientOverride) {
      return this._s3ClientOverride;
    }
    if (!this._cachedS3Client) {
      const s3Cfg = this._getStorageConfig().s3 || {};
      const rawTimeoutMs = Number(s3Cfg.timeoutMs);
      const timeoutMs = Number.isFinite(rawTimeoutMs) && rawTimeoutMs > 0 ? rawTimeoutMs : 30000;
      const clientOpts = {
        region: s3Cfg.region || 'auto',
        forcePathStyle: Boolean(s3Cfg.forcePathStyle),
        maxAttempts: 3,
        requestHandler: new NodeHttpHandler({
          connectionTimeout: timeoutMs,
          requestTimeout: timeoutMs,
          throwOnRequestTimeout: true,
        }),
      };
      if (s3Cfg.endpoint) {
        clientOpts.endpoint = s3Cfg.endpoint;
      }
      if (s3Cfg.accessKeyId && s3Cfg.secretAccessKey) {
        clientOpts.credentials = {
          accessKeyId: s3Cfg.accessKeyId,
          secretAccessKey: s3Cfg.secretAccessKey,
        };
      }
      this._cachedS3Client = new S3Client(clientOpts);
    }
    return this._cachedS3Client;
  }

  async putObjectFromPath({
    localFilePath,
    storageKey,
    bucket = null,
    contentType = 'application/octet-stream',
    contentLength = undefined,
    metadata = undefined,
  }) {
    const s3Cfg = this._getStorageConfig().s3 || {};
    const targetBucket = String(bucket || s3Cfg.bucket || '').trim();
    if (!targetBucket) {
      throw new ApiError(500, 'S3 bucket is not configured', 'STORAGE_MISCONFIGURED');
    }
    const safeKey = validateSafeObjectKey(storageKey);
    const stat = contentLength !== undefined ? { size: contentLength } : await fs.promises.stat(localFilePath);
    const s3Client = this._getS3Client();

    await withRetry(
      async () => {
        const bodyStream = fs.createReadStream(localFilePath);
        try {
          await s3Client.send(new PutObjectCommand({
            Bucket: targetBucket,
            Key: safeKey,
            Body: bodyStream,
            ContentType: contentType || 'application/octet-stream',
            ContentLength: stat.size,
            ...(metadata ? { Metadata: metadata } : {}),
          }));
        } finally {
          if (!bodyStream.destroyed) {
            bodyStream.destroy();
          }
        }
      },
      { attempts: 2, baseDelayMs: 100, shouldRetry: isTransientS3Error }
    );

    return {
      storageProvider: 's3',
      storageBucket: targetBucket,
      storageKey: safeKey,
      size: stat.size,
    };
  }

  async headObject({ storageKey, bucket = null }) {
    const s3Cfg = this._getStorageConfig().s3 || {};
    const targetBucket = String(bucket || s3Cfg.bucket || '').trim();
    if (!targetBucket) {
      throw new ApiError(500, 'S3 bucket is not configured', 'STORAGE_MISCONFIGURED');
    }
    const safeKey = validateSafeObjectKey(storageKey);
    const s3Client = this._getS3Client();

    try {
      const head = await s3Client.send(new HeadObjectCommand({
        Bucket: targetBucket,
        Key: safeKey,
      }));
      return {
        exists: true,
        contentLength: typeof head.ContentLength === 'number' ? head.ContentLength : null,
        contentType: head.ContentType || null,
        etag: head.ETag || null,
        metadata: head.Metadata || {},
      };
    } catch (err) {
      if (isS3NotFoundError(err)) {
        return { exists: false, contentLength: null, contentType: null, etag: null };
      }
      throw err;
    }
  }

  async storeUploadedFile(fileData, ownerId) {
    if (this.getDriver() !== 's3') {
      return {
        ...fileData,
        storageProvider: 'local',
        storageKey: null,
        storageBucket: null,
        filePath: fileData.path,
      };
    }

    const storageKey = this.buildObjectKey({
      ownerId: (ownerId?._id || ownerId).toString(),
      storedFilename: fileData.filename,
    });
    const uploaded = await this.putObjectFromPath({
      localFilePath: fileData.path,
      storageKey,
      contentType: fileData.verifiedMimeType || fileData.mimetype,
      contentLength: fileData.size,
    });

    return {
      ...fileData,
      storageProvider: 's3',
      storageKey: uploaded.storageKey,
      storageBucket: uploaded.storageBucket,
      filePath: null,
    };
  }

  async storeBuffer({
    buffer,
    storedFilename,
    mimeType = 'application/octet-stream',
    ownerId,
    uploadDir = null,
    prefix = null,
  }) {
    if (!Buffer.isBuffer(buffer)) {
      throw new ApiError(400, 'Buffer payload is required for storage write', 'INVALID_STORAGE_PAYLOAD');
    }
    const safeBaseName = path.basename(String(storedFilename || '').trim());
    if (!safeBaseName || safeBaseName === '.' || safeBaseName === '..') {
      throw new ApiError(400, 'Invalid stored filename', 'INVALID_FILENAME');
    }

    if (this.getDriver() !== 's3') {
      const rootDir = path.resolve(uploadDir || process.env.UPLOAD_DIR || config.upload?.dir || './uploads');
      await fs.promises.mkdir(rootDir, { recursive: true });
      const targetPath = path.resolve(rootDir, safeBaseName);
      await fs.promises.writeFile(targetPath, buffer);
      return {
        storageProvider: 'local',
        storageKey: null,
        storageBucket: null,
        filePath: targetPath,
        storedFilename: safeBaseName,
        fileSize: buffer.length,
      };
    }

    const s3Cfg = this._getStorageConfig().s3 || {};
    const targetBucket = String(s3Cfg.bucket || '').trim();
    if (!targetBucket) {
      throw new ApiError(500, 'S3 bucket is not configured', 'STORAGE_MISCONFIGURED');
    }
    const safeKey = this.buildObjectKey({
      ownerId: (ownerId?._id || ownerId).toString(),
      storedFilename: safeBaseName,
      prefix,
    });
    const s3Client = this._getS3Client();

    await withRetry(
      async () => {
        await s3Client.send(new PutObjectCommand({
          Bucket: targetBucket,
          Key: safeKey,
          Body: buffer,
          ContentType: mimeType || 'application/octet-stream',
          ContentLength: buffer.length,
        }));
      },
      { attempts: 2, baseDelayMs: 100, shouldRetry: isTransientS3Error }
    );

    return {
      storageProvider: 's3',
      storageKey: safeKey,
      storageBucket: targetBucket,
      filePath: null,
      storedFilename: safeBaseName,
      fileSize: buffer.length,
    };
  }

  async getDocumentStream(doc, { uploadDir = null } = {}) {
    const provider = this.resolveDocumentProvider(doc);
    if (provider === 's3') {
      const s3Cfg = this._getStorageConfig().s3 || {};
      const bucket = String(doc?.storageBucket || s3Cfg.bucket || '').trim();
      const safeKey = validateSafeObjectKey(doc?.storageKey);
      if (!bucket) {
        throw new ApiError(500, 'S3 bucket is not configured for stored document', 'STORAGE_MISCONFIGURED');
      }
      const s3Client = this._getS3Client();
      try {
        const obj = await s3Client.send(new GetObjectCommand({
          Bucket: bucket,
          Key: safeKey,
        }));
        const stream = toNodeReadableStream(obj.Body);
        return {
          provider: 's3',
          stream,
          contentLength: typeof obj.ContentLength === 'number' ? obj.ContentLength : (doc.fileSize ?? null),
          contentType: obj.ContentType || doc.mimeType || 'application/octet-stream',
          storageKey: safeKey,
          storageBucket: bucket,
        };
      } catch (err) {
        if (err instanceof ApiError) throw err;
        if (isS3NotFoundError(err)) {
          throw new ApiError(404, 'File not found in object storage', 'FILE_NOT_FOUND');
        }
        logger.error(`S3 GetObject failed for doc ${doc?._id || 'unknown'}: ${err.message}`);
        throw new ApiError(502, 'Failed to read document from object storage', 'STORAGE_READ_FAILED');
      }
    }

    const safePath = resolveSafeUploadFilePath(doc, uploadDir);
    const stat = fs.statSync(safePath);
    return {
      provider: 'local',
      safePath,
      stream: fs.createReadStream(safePath),
      contentLength: stat.size,
      contentType: doc.mimeType || 'application/octet-stream',
    };
  }

  async deleteDocumentFile(doc, { uploadDir = null, retryBaseDelayMs = 75 } = {}) {
    const provider = this.resolveDocumentProvider(doc);
    if (provider === 's3') {
      const s3Cfg = this._getStorageConfig().s3 || {};
      const bucket = String(doc?.storageBucket || s3Cfg.bucket || '').trim();
      if (!doc?.storageKey) {
        return { deleted: false, provider: 's3', skippedMissingKey: true };
      }
      const safeKey = validateSafeObjectKey(doc.storageKey);
      if (!bucket) {
        throw new Error(`Missing S3 bucket configuration while deleting document ${doc._id}`);
      }

      const s3Client = this._getS3Client();
      await withRetry(
        async () => {
          try {
            await s3Client.send(new DeleteObjectCommand({
              Bucket: bucket,
              Key: safeKey,
            }));
          } catch (err) {
            if (isS3NotFoundError(err)) {
              return;
            }
            throw err;
          }
        },
        {
          attempts: 3,
          baseDelayMs: retryBaseDelayMs,
          shouldRetry: isTransientS3Error,
        }
      );

      return { deleted: true, provider: 's3', storageKey: safeKey, storageBucket: bucket };
    }

    const localRes = await deleteUploadedFile(doc, uploadDir, { baseDelayMs: retryBaseDelayMs });
    return { ...localRes, provider: 'local' };
  }

  collectAllStoredDescriptors(doc, revisions = []) {
    const descriptors = [];
    const seen = new Set();

    const addDescriptor = (entry) => {
      if (!entry) return;
      const provider = entry.storageProvider === 's3' ? 's3' : 'local';
      const identity = provider === 's3'
        ? (entry.storageKey ? `s3:${entry.storageBucket || ''}:${entry.storageKey}` : null)
        : (entry.filePath || entry.storedFilename
          ? `local:${entry.filePath || entry.storedFilename}`
          : null);
      if (!identity || seen.has(identity)) return;
      seen.add(identity);
      descriptors.push({
        _id: doc?._id,
        storageProvider: provider,
        storageKey: entry.storageKey || null,
        storageBucket: entry.storageBucket || null,
        filePath: entry.filePath || null,
        storedFilename: entry.storedFilename || null,
      });
    };

    addDescriptor(doc);
    addDescriptor(doc?.originalFile);
    for (const rev of revisions || []) {
      addDescriptor(rev);
    }
    return descriptors;
  }

  async deleteAllDocumentArtifacts(doc, revisions = [], { uploadDir = null, retryBaseDelayMs = 75 } = {}) {
    const descriptors = this.collectAllStoredDescriptors(doc, revisions);
    const results = [];
    for (const desc of descriptors) {
      const res = await this.deleteDocumentFile(desc, { uploadDir, retryBaseDelayMs });
      results.push(res);
    }
    return results;
  }
}

export const cleanupTempUploadFile = async (filePath) => {
  if (!filePath) return;
  try {
    await fs.promises.unlink(filePath);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      logger.warn(`Failed to clean up staged upload file ${filePath}: ${err.message}`);
    }
  }
};

export default new StorageService();
