import Document from '../models/Document.js';
import config from '../config/index.js';
import ApiError from '../utils/ApiError.js';
import {
  isTransientHttpError,
  resolveSafeUploadFilePath,
  withRetry,
} from '../utils/deletionHelpers.js';
import { cancelDocumentJob } from '../queues/documentIngestionQueue.js';
import logger from '../utils/logger.js';
import aiServiceClient from './aiServiceClient.js';
import storageService from './storageService.js';
import { buildFileTypeFilter } from '../utils/queryHelpers.js';
import {
  ALLOWED_DOCUMENT_CATEGORIES,
  ALLOWED_DOCUMENT_SORT_BY,
  ALLOWED_DOCUMENT_SORT_VALUES,
  ALLOWED_DOCUMENT_STATUSES,
  escapeRegex,
} from '../utils/validators.js';

class DocumentService {
  async createDocument(fileData, userId) {
    const extFallback = String(fileData.originalname || '').split('.').pop().toLowerCase();
    const storageProvider = fileData.storageProvider === 's3' ? 's3' : 'local';
    const doc = new Document({
      title: String(fileData.originalname || 'Untitled').replace(/\.[^/.]+$/, ''),
      originalFilename: fileData.originalname,
      storedFilename: fileData.filename,
      fileType: fileData.verifiedFileType || extFallback,
      mimeType: fileData.verifiedMimeType || fileData.mimetype,
      fileSize: fileData.size,
      filePath: storageProvider === 'local' ? (fileData.filePath ?? fileData.path ?? null) : null,
      storageProvider,
      storageKey: storageProvider === 's3' ? (fileData.storageKey ?? null) : null,
      storageBucket: storageProvider === 's3' ? (fileData.storageBucket ?? null) : null,
      owner: userId,
      status: 'uploaded',
      aiStatus: 'pending'
    });
    return await doc.save();
  }

  async getDocuments(userId, role, query = {}) {
    // Strictly enforce document ownership & safe query parameters
    const filter = { owner: userId };

    if (query.status !== undefined && query.status !== '') {
      if (typeof query.status !== 'string' || !ALLOWED_DOCUMENT_STATUSES.includes(query.status)) {
        throw new ApiError(400, 'Invalid document status filter', 'VALIDATION_ERROR');
      }
      filter.status = query.status;
    }

    if (query.fileType !== undefined && query.fileType !== '') {
      if (typeof query.fileType !== 'string') {
        throw new ApiError(400, 'Invalid fileType filter', 'VALIDATION_ERROR');
      }
      const fileTypeFilter = buildFileTypeFilter(query.fileType);
      if (fileTypeFilter !== undefined) filter.fileType = fileTypeFilter;
    }

    if (query.category !== undefined && query.category !== '') {
      if (typeof query.category !== 'string' || !ALLOWED_DOCUMENT_CATEGORIES.includes(query.category)) {
        throw new ApiError(400, 'Invalid document category filter', 'VALIDATION_ERROR');
      }
      filter.category = query.category;
    }

    if (query.search !== undefined && query.search !== '') {
      if (typeof query.search !== 'string') {
        throw new ApiError(400, 'Invalid search filter', 'VALIDATION_ERROR');
      }
      const escapedSearch = escapeRegex(query.search.trim());
      if (escapedSearch) {
        filter.title = { $regex: escapedSearch, $options: 'i' };
      }
    }

    if (query.dateFrom || query.dateTo) {
      filter.createdAt = {};
      if (query.dateFrom) filter.createdAt.$gte = new Date(query.dateFrom);
      if (query.dateTo) filter.createdAt.$lte = new Date(query.dateTo);
    }

    const parsedPage = Number.parseInt(query.page, 10);
    const parsedLimit = Number.parseInt(query.limit, 10);
    const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? Math.min(parsedPage, 10000) : 1;
    const limit = Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.min(parsedLimit, 100) : 10;
    const skip = (page - 1) * limit;

    const sort = {};
    if (query.sort) {
      if (typeof query.sort !== 'string' || !ALLOWED_DOCUMENT_SORT_VALUES.includes(query.sort)) {
        throw new ApiError(400, 'Invalid sort parameter', 'VALIDATION_ERROR');
      }
      const sortStr = query.sort;
      if (sortStr.startsWith('-')) {
        sort[sortStr.substring(1)] = -1;
      } else {
        sort[sortStr] = 1;
      }
    } else if (query.sortBy) {
      if (typeof query.sortBy !== 'string' || !ALLOWED_DOCUMENT_SORT_BY.includes(query.sortBy)) {
        throw new ApiError(400, 'Invalid sortBy parameter', 'VALIDATION_ERROR');
      }
      sort[query.sortBy] = query.sortOrder === 'asc' ? 1 : -1;
    } else {
      sort.createdAt = -1;
    }

    const documents = await Document.find(filter).sort(sort).skip(skip).limit(limit).populate('owner', 'name email');
    const total = await Document.countDocuments(filter);

    return { documents, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async getDocumentById(documentId, userId, role) {
    const doc = await Document.findOne({ _id: documentId, owner: userId }).populate('owner', 'name email');
    if (!doc) throw new ApiError(404, 'Document not found');
    return doc;
  }

  async updateDocument(documentId, userId, role, updates) {
    const doc = await this.getDocumentById(documentId, userId, role);
    if (updates.title !== undefined) doc.title = updates.title;
    if (updates.description !== undefined) doc.description = updates.description;
    if (updates.category !== undefined) doc.category = updates.category;
    return await doc.save();
  }

  async deleteDocument(documentId, userId, role, options = {}) {
    const doc = await this.getDocumentById(documentId, userId, role);
    const aiClient = options.aiClient || aiServiceClient;
    const uploadDir = options.uploadDir || null;
    const retryBaseDelayMs = Number.isFinite(options.retryBaseDelayMs) ? options.retryBaseDelayMs : 150;
    const fileRetryBaseDelayMs = Number.isFinite(options.fileRetryBaseDelayMs) ? options.fileRetryBaseDelayMs : 75;
    const ingestionWaitTimeoutMs = Number.isFinite(options.ingestionWaitTimeoutMs) ? options.ingestionWaitTimeoutMs : 15000;
    const useQueueCoordination = options.cancelDocumentJob || config.ingestion.queueDriver === 'bullmq';

    if (useQueueCoordination) {
      const cancelJobFn = options.cancelDocumentJob || cancelDocumentJob;
      try {
        const cancelRes = await cancelJobFn(doc._id.toString(), {
          waitForActiveMs: ingestionWaitTimeoutMs,
          ...(options.queueOptions || {}),
        });
        if (cancelRes?.active) {
          throw new ApiError(
            503,
            'Document deletion deferred because processing is still finishing; please retry',
            'INGESTION_IN_PROGRESS'
          );
        }
      } catch (err) {
        if (err instanceof ApiError && err.errorCode === 'INGESTION_IN_PROGRESS') {
          throw err;
        }
        const maybeActiveInQueue = ['uploaded', 'pending', 'processing'].includes(doc.status);
        if (maybeActiveInQueue) {
          throw new ApiError(
            503,
            'Cannot delete queued or processing document while the ingestion queue is unavailable; please retry',
            'QUEUE_UNAVAILABLE'
          );
        }
        logger.warn(`Redis queue unavailable while deleting terminal doc ${doc._id}; proceeding with cleanup: ${err.message}`);
      }
    }

    // 1. Delete vector embeddings and BM25 chunks in AI service first (with bounded retries).
    // Abort before modifying files or MongoDB so retries remain recoverable and never orphan vectors.
    try {
      await withRetry(
        () => aiClient.deleteDocument(doc._id.toString()),
        {
          attempts: 3,
          baseDelayMs: retryBaseDelayMs,
          shouldRetry: isTransientHttpError,
        }
      );
    } catch (err) {
      const message = err?.response?.data?.error || err?.message || 'AI index cleanup failed';
      logger.error(`AI service deletion failed for doc ${doc._id}: ${message}`);
      throw new ApiError(
        502,
        `Document deletion aborted because AI index cleanup failed: ${message}`,
        'AI_CLEANUP_FAILED'
      );
    }

    // 2. Delete stored object (S3) or validated local file (with retries).
    // Abort before removing MongoDB metadata so failed deletions remain safely retryable.
    const activeStorage = options.storageService || storageService;
    try {
      await activeStorage.deleteDocumentFile(doc, {
        uploadDir,
        retryBaseDelayMs: fileRetryBaseDelayMs,
      });
    } catch (err) {
      logger.error(`File deletion failed for doc ${doc._id}: ${err.message}`);
      throw new ApiError(
        500,
        `Document deletion aborted because file cleanup failed: ${err.message}`,
        'FILE_CLEANUP_FAILED'
      );
    }

    // 3. Delete document record from MongoDB once external stores are clean.
    await Document.deleteOne({ _id: doc._id });
    return doc;
  }

  async getDocumentFile(documentId, userId, role, options = {}) {
    const doc = await this.getDocumentById(documentId, userId, role);
    const safePath = resolveSafeUploadFilePath(doc, options.uploadDir || null);
    return { doc, safePath };
  }

  async getDocumentStream(documentId, userId, role, options = {}) {
    const doc = await this.getDocumentById(documentId, userId, role);
    const activeStorage = options.storageService || storageService;
    const streamData = await activeStorage.getDocumentStream(doc, {
      uploadDir: options.uploadDir || null,
    });
    return { doc, ...streamData };
  }

  async updateDocumentStatus(documentId, status, aiStatus, extras = {}) {
    const updateFields = {};
    if (status) updateFields.status = status;
    if (aiStatus) updateFields.aiStatus = aiStatus;
    
    // Copy all allowed extras
    const allowedExtras = [
      'extractedText', 'pageCount', 'chunkCount', 'isOcrProcessed',
      'metadata', 'predictedCategory', 'classificationConfidence',
      'embeddingModel', 'embeddingDimensions', 'indexVersion', 'indexedCollection',
      'processedAt', 'processingError'
    ];
    for (const key of allowedExtras) {
      if (extras[key] !== undefined) updateFields[key] = extras[key];
    }

    const doc = await Document.findByIdAndUpdate(documentId, updateFields, { new: true });
    if (!doc) throw new ApiError(404, 'Document not found');
    return doc;
  }

  async getDocumentStats(userId, role) {
    // Strictly enforce document ownership for stats
    const filter = { owner: userId };
    const total = await Document.countDocuments(filter);
    const processed = await Document.countDocuments({ ...filter, status: { $in: ['processed', 'completed'] } });
    const failed = await Document.countDocuments({ ...filter, status: 'failed' });
    const pending = await Document.countDocuments({ ...filter, status: { $in: ['uploaded', 'pending', 'processing'] } });

    const byTypeAgg = await Document.aggregate([
      { $match: filter },
      { $group: { _id: '$fileType', count: { $sum: 1 } } }
    ]);
    const byFileType = {};
    byTypeAgg.forEach(t => { byFileType[t._id] = t.count; });

    const categories = await Document.aggregate([
      { $match: { ...filter, predictedCategory: { $ne: null } } },
      { $group: { _id: '$predictedCategory', count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]);

    return { total, processed, failed, pending, byFileType, categories };
  }
}

export default new DocumentService();
