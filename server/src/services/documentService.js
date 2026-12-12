import Document from '../models/Document.js';
import ApiError from '../utils/ApiError.js';
import {
  deleteUploadedFile,
  isTransientHttpError,
  withRetry,
} from '../utils/deletionHelpers.js';
import logger from '../utils/logger.js';
import aiServiceClient from './aiServiceClient.js';
import { buildFileTypeFilter } from '../utils/queryHelpers.js';

class DocumentService {
  async createDocument(fileData, userId) {
    const doc = new Document({
      title: fileData.originalname.replace(/\.[^/.]+$/, ""),
      originalFilename: fileData.originalname,
      storedFilename: fileData.filename,
      fileType: fileData.originalname.split('.').pop().toLowerCase(),
      mimeType: fileData.mimetype,
      fileSize: fileData.size,
      filePath: fileData.path,
      owner: userId,
      status: 'uploaded',
      aiStatus: 'pending'
    });
    return await doc.save();
  }

  async getDocuments(userId, role, query = {}) {
    // Strictly enforce document ownership
    const filter = { owner: userId };
    if (query.status) filter.status = query.status;
    const fileTypeFilter = buildFileTypeFilter(query.fileType);
    if (fileTypeFilter !== undefined) filter.fileType = fileTypeFilter;
    if (query.category) filter.category = query.category;
    if (query.search) {
      filter.title = { $regex: query.search, $options: 'i' };
    }
    if (query.dateFrom || query.dateTo) {
      filter.createdAt = {};
      if (query.dateFrom) filter.createdAt.$gte = new Date(query.dateFrom);
      if (query.dateTo) filter.createdAt.$lte = new Date(query.dateTo);
    }

    const page = parseInt(query.page) || 1;
    const limit = parseInt(query.limit) || 10;
    const skip = (page - 1) * limit;

    const sort = {};
    if (query.sort) {
      // Support '-createdAt' prefix notation
      const sortStr = query.sort;
      if (sortStr.startsWith('-')) {
        sort[sortStr.substring(1)] = -1;
      } else {
        sort[sortStr] = 1;
      }
    } else if (query.sortBy) {
      sort[query.sortBy] = query.sortOrder === 'desc' ? -1 : 1;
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

    // 2. Validate path containment and delete file on disk (missing ENOENT files are ignored).
    try {
      await deleteUploadedFile(doc, uploadDir, { baseDelayMs: fileRetryBaseDelayMs });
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

  async getDocumentFile(documentId, userId, role) {
    const doc = await this.getDocumentById(documentId, userId, role);
    const { existsSync } = await import('fs');
    const { resolve } = await import('path');
    const absPath = resolve(doc.filePath);
    if (!existsSync(absPath)) {
      throw new ApiError(404, 'File not found on disk', 'FILE_NOT_FOUND');
    }
    return doc;
  }

  async updateDocumentStatus(documentId, status, aiStatus, extras = {}) {
    const updateFields = {};
    if (status) updateFields.status = status;
    if (aiStatus) updateFields.aiStatus = aiStatus;
    
    // Copy all allowed extras
    const allowedExtras = [
      'extractedText', 'pageCount', 'chunkCount', 'isOcrProcessed',
      'metadata', 'predictedCategory', 'classificationConfidence',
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
