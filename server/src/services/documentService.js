import mongoose from 'mongoose';
import Document from '../models/Document.js';
import DocumentRevision from '../models/DocumentRevision.js';
import PdfAnnotation from '../models/PdfAnnotation.js';
import Collection from '../models/Collection.js';
import Tag from '../models/Tag.js';
import config from '../config/index.js';
import ApiError from '../utils/ApiError.js';
import {
  isTransientHttpError,
  resolveSafeUploadFilePath,
  withRetry,
} from '../utils/deletionHelpers.js';
import { cancelDocumentJob } from '../queues/documentIngestionQueue.js';
import logger from '../utils/logger.js';
import aiServiceClient, { classifyUpstreamAiError } from './aiServiceClient.js';
import storageService from './storageService.js';
import workspaceService from './workspaceService.js';
import { buildFileTypeFilter } from '../utils/queryHelpers.js';
import {
  ALLOWED_DOCUMENT_CATEGORIES,
  ALLOWED_DOCUMENT_SORT_BY,
  ALLOWED_DOCUMENT_SORT_VALUES,
  ALLOWED_DOCUMENT_STATUSES,
  escapeRegex,
} from '../utils/validators.js';

export const sampleTextForSummarization = (text, maxChars = 180000) => {
  const cleaned = String(text || '').trim();
  if (cleaned.length <= maxChars) {
    return cleaned;
  }
  const headBudget = Math.floor(maxChars * 0.45);
  const midBudget = Math.floor(maxChars * 0.25);
  const tailBudget = Math.max(1000, maxChars - headBudget - midBudget - 120);

  const head = cleaned.slice(0, headBudget).trimEnd();
  const midStart = Math.max(headBudget + 100, Math.floor(cleaned.length / 2) - Math.floor(midBudget / 2));
  const middle = cleaned.slice(midStart, midStart + midBudget).trim();
  const tailStart = Math.max(midStart + middle.length + 50, cleaned.length - tailBudget);
  const tail = cleaned.slice(tailStart).trimStart();

  return [head, `[... middle section excerpt ...]\n${middle}`, `[... closing section excerpt ...]\n${tail}`]
    .filter(Boolean)
    .join('\n\n');
};

class DocumentService {
  async _resolveWorkspaceContext(userId, options = {}) {
    if (options.workspaceContext) {
      return options.workspaceContext;
    }
    if (options.skipWorkspaceResolution) {
      return null;
    }
    const reqWs = options.workspaceId ?? null;
    return await workspaceService.resolvePersonalWorkspaceContext(userId, reqWs);
  }

  serializeDuplicateSummary(doc) {
    if (!doc) return null;
    return {
      _id: doc._id,
      title: doc.title || doc.originalFilename,
      originalFilename: doc.originalFilename,
      fileType: doc.fileType,
      fileSize: doc.fileSize,
      status: doc.status,
      aiStatus: doc.aiStatus,
      processingStage: doc.processingStage || null,
      createdAt: doc.createdAt,
    };
  }

  async findDuplicateByHash(contentHash, userId, options = {}) {
    if (!contentHash) return null;
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    if (!workspaceContext?.workspaceId) return null;
    const filter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext, {
      contentHash: String(contentHash),
    });
    return await Document.findOne(filter)
      .select('_id title originalFilename fileType fileSize status aiStatus processingStage createdAt')
      .lean();
  }

  async createDocument(fileData, userId, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    if (!workspaceContext?.workspaceId) {
      throw new ApiError(500, 'Personal workspace could not be resolved for document creation', 'WORKSPACE_REQUIRED');
    }

    const extFallback = String(fileData.originalname || '').split('.').pop().toLowerCase();
    const storageProvider = fileData.storageProvider === 's3' ? 's3' : 'local';
    const doc = new Document({
      title: String(fileData.originalname || 'Untitled').replace(/\.[^/.]+$/, ''),
      originalFilename: fileData.originalname,
      storedFilename: fileData.filename,
      fileType: fileData.verifiedFileType || extFallback,
      mimeType: fileData.verifiedMimeType || fileData.mimetype,
      fileSize: fileData.size,
      contentHash: fileData.contentHash || null,
      filePath: storageProvider === 'local' ? (fileData.filePath ?? fileData.path ?? null) : null,
      storageProvider,
      storageKey: storageProvider === 's3' ? (fileData.storageKey ?? null) : null,
      storageBucket: storageProvider === 's3' ? (fileData.storageBucket ?? null) : null,
      owner: userId,
      workspace: workspaceContext.workspaceId,
      status: 'uploaded',
      aiStatus: 'pending',
      processingStage: 'queued',
    });
    try {
      return await doc.save();
    } catch (err) {
      if (err?.code === 11000 && fileData.contentHash) {
        const existing = await this.findDuplicateByHash(fileData.contentHash, userId, {
          ...options,
          workspaceContext,
        }).catch(() => null);
        throw new ApiError(
          409,
          existing
            ? `Duplicate file: "${existing.title || existing.originalFilename}" is already in your workspace.`
            : 'Duplicate file: this file already exists in your workspace.',
          'DUPLICATE_DOCUMENT',
          true,
          '',
          { existingDocument: this.serializeDuplicateSummary(existing) }
        );
      }
      throw err;
    }
  }

  async _validateWorkspaceFolder(folderId, userId, workspaceContext) {
    if (folderId === undefined) return undefined;
    if (folderId === null || folderId === '') return null;
    const folderStr = String(folderId).trim();
    if (!mongoose.Types.ObjectId.isValid(folderStr)) {
      throw new ApiError(400, 'Invalid folder ID', 'VALIDATION_ERROR');
    }
    const folder = await Collection.findOne({
      _id: folderStr,
      workspace: workspaceContext.workspaceId,
      createdBy: userId,
    }).select('_id').lean();
    if (!folder) {
      throw new ApiError(404, 'Folder not found', 'FOLDER_NOT_FOUND');
    }
    return folder._id;
  }

  async _validateWorkspaceTags(rawTagIds, userId, workspaceContext) {
    const uniqueIds = [...new Set((Array.isArray(rawTagIds) ? rawTagIds : []).map((t) => String(t).trim()).filter(Boolean))];
    if (uniqueIds.length === 0) return [];
    for (const id of uniqueIds) {
      if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new ApiError(400, 'Invalid tag ID', 'VALIDATION_ERROR');
      }
    }
    const found = await Tag.find({
      _id: { $in: uniqueIds },
      workspace: workspaceContext.workspaceId,
      createdBy: userId,
    }).select('_id').lean();
    if (found.length !== uniqueIds.length) {
      throw new ApiError(404, 'One or more tags were not found', 'TAG_NOT_FOUND');
    }
    return found.map((t) => t._id);
  }

  async getDocuments(userId, role, query = {}, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    // Strictly enforce document ownership & additive personal workspace scoping
    const filter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext);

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

    if (query.folder !== undefined && query.folder !== '') {
      const folderVal = String(query.folder).trim();
      if (folderVal.toLowerCase() === 'unfiled') {
        const unfiledClause = { $or: [{ folder: null }, { folder: { $exists: false } }] };
        filter.$and = filter.$and ? [...filter.$and, unfiledClause] : [unfiledClause];
      } else if (folderVal.toLowerCase() !== 'all') {
        if (!mongoose.Types.ObjectId.isValid(folderVal)) {
          throw new ApiError(400, 'Invalid folder filter', 'VALIDATION_ERROR');
        }
        filter.folder = new mongoose.Types.ObjectId(folderVal);
      }
    }

    if (query.tags !== undefined && query.tags !== '') {
      const tagTokens = String(query.tags)
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      if (tagTokens.length > 0) {
        if (tagTokens.some((t) => !mongoose.Types.ObjectId.isValid(t))) {
          throw new ApiError(400, 'Invalid tags filter', 'VALIDATION_ERROR');
        }
        const tagObjectIds = [...new Set(tagTokens)].map((id) => new mongoose.Types.ObjectId(id));
        filter.tags = query.tagMode === 'all'
          ? { $all: tagObjectIds }
          : { $in: tagObjectIds };
      }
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

    const documents = await Document.find(filter)
      .select('-extractedText')
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .populate('owner', 'name email')
      .populate('folder', 'name color')
      .populate('tags', 'name color');
    const total = await Document.countDocuments(filter);

    return { documents, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async getDocumentById(documentId, userId, role, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const filter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext, { _id: documentId });
    const doc = await Document.findOne(filter)
      .populate('owner', 'name email')
      .populate('folder', 'name color')
      .populate('tags', 'name color');
    if (!doc) throw new ApiError(404, 'Document not found');
    return doc;
  }

  async updateDocument(documentId, userId, role, updates, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const doc = await this.getDocumentById(documentId, userId, role, {
      ...options,
      workspaceContext,
    });
    if (updates.title !== undefined) doc.title = updates.title;
    if (updates.description !== undefined) doc.description = updates.description;
    if (updates.category !== undefined) doc.category = updates.category;
    if (updates.folderId !== undefined) {
      doc.folder = await this._validateWorkspaceFolder(updates.folderId, userId, workspaceContext);
    }
    if (updates.tagIds !== undefined) {
      doc.tags = await this._validateWorkspaceTags(updates.tagIds, userId, workspaceContext);
    }
    await doc.save();
    return this.getDocumentById(documentId, userId, role, {
      ...options,
      workspaceContext,
    });
  }

  async bulkMoveDocuments(userId, role, { documentIds = [], folderId = null } = {}, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const targetFolderId = await this._validateWorkspaceFolder(folderId, userId, workspaceContext);
    const uniqueDocIds = [...new Set(documentIds.map((id) => String(id).trim()).filter(Boolean))];

    const scopeFilter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext, {
      _id: { $in: uniqueDocIds },
    });
    const accessibleDocs = await Document.find(scopeFilter).select('_id').lean();
    const accessibleIdSet = new Set(accessibleDocs.map((d) => String(d._id)));
    const updatedIds = uniqueDocIds.filter((id) => accessibleIdSet.has(id));
    const failedIds = uniqueDocIds.filter((id) => !accessibleIdSet.has(id));

    if (updatedIds.length === 0) {
      throw new ApiError(404, 'No accessible documents found in workspace', 'DOCUMENT_NOT_FOUND');
    }

    await Document.updateMany(
      workspaceService.buildDocumentScopeFilter(userId, workspaceContext, {
        _id: { $in: updatedIds },
      }),
      { $set: { folder: targetFolderId } }
    );

    return {
      updatedCount: updatedIds.length,
      requestedCount: uniqueDocIds.length,
      folderId: targetFolderId ? String(targetFolderId) : null,
      updatedIds,
      failedIds,
    };
  }

  async bulkUpdateDocumentTags(userId, role, { documentIds = [], addTagIds = [], removeTagIds = [] } = {}, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const validatedAdd = await this._validateWorkspaceTags(addTagIds, userId, workspaceContext);
    const validatedRemove = await this._validateWorkspaceTags(removeTagIds, userId, workspaceContext);
    const removeSet = new Set(validatedRemove.map((id) => String(id)));
    const effectiveAdd = validatedAdd.filter((id) => !removeSet.has(String(id)));

    const uniqueDocIds = [...new Set(documentIds.map((id) => String(id).trim()).filter(Boolean))];
    const scopeFilter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext, {
      _id: { $in: uniqueDocIds },
    });
    const accessibleDocs = await Document.find(scopeFilter).select('_id').lean();
    const accessibleIdSet = new Set(accessibleDocs.map((d) => String(d._id)));
    const updatedIds = uniqueDocIds.filter((id) => accessibleIdSet.has(id));
    const failedIds = uniqueDocIds.filter((id) => !accessibleIdSet.has(id));

    if (updatedIds.length === 0) {
      throw new ApiError(404, 'No accessible documents found in workspace', 'DOCUMENT_NOT_FOUND');
    }

    const bulkFilter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext, {
      _id: { $in: updatedIds },
    });
    if (effectiveAdd.length > 0) {
      await Document.updateMany(bulkFilter, { $addToSet: { tags: { $each: effectiveAdd } } });
    }
    if (validatedRemove.length > 0) {
      await Document.updateMany(bulkFilter, { $pull: { tags: { $in: validatedRemove } } });
    }

    return {
      updatedCount: updatedIds.length,
      requestedCount: uniqueDocIds.length,
      updatedIds,
      failedIds,
      addedTagIds: effectiveAdd.map(String),
      removedTagIds: validatedRemove.map(String),
    };
  }

  async deleteDocument(documentId, userId, role, options = {}) {
    const doc = await this.getDocumentById(documentId, userId, role, options);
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
    } else {
      const { default: ingestionTracker } = await import('../utils/ingestionTracker.js');
      const docIdStr = doc._id.toString();
      ingestionTracker.markDocumentDeleted(docIdStr);
      const drained = await ingestionTracker.waitForDocumentIdle(docIdStr, ingestionWaitTimeoutMs);
      if (!drained) {
        throw new ApiError(
          503,
          'Document deletion deferred because in-process ingestion is still finishing; please retry',
          'INGESTION_IN_PROGRESS'
        );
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

    // 2. Delete stored object (S3) or validated local file (active + original + revisions) with retries.
    // Abort before removing MongoDB metadata so failed deletions remain safely retryable.
    const activeStorage = options.storageService || storageService;
    const revisions = !options.skipRevisionLookup
      ? await DocumentRevision.find({ documentId: doc._id }).lean().catch(() => [])
      : [];
    try {
      if (typeof activeStorage.deleteAllDocumentArtifacts === 'function') {
        await activeStorage.deleteAllDocumentArtifacts(doc, revisions, {
          uploadDir,
          retryBaseDelayMs: fileRetryBaseDelayMs,
        });
      } else {
        await activeStorage.deleteDocumentFile(doc, {
          uploadDir,
          retryBaseDelayMs: fileRetryBaseDelayMs,
        });
      }
    } catch (err) {
      logger.error(`File deletion failed for doc ${doc._id}: ${err.message}`);
      throw new ApiError(
        500,
        `Document deletion aborted because file cleanup failed: ${err.message}`,
        'FILE_CLEANUP_FAILED'
      );
    }

    // 3. Delete revision history, annotations, and document record from MongoDB once external stores are clean.
    await DocumentRevision.deleteMany({ documentId: doc._id }).catch(() => {});
    await PdfAnnotation.deleteMany({ documentId: doc._id }).catch(() => {});
    await Document.deleteOne({ _id: doc._id });
    return doc;
  }

  async getDocumentFile(documentId, userId, role, options = {}) {
    const doc = await this.getDocumentById(documentId, userId, role, options);
    const safePath = resolveSafeUploadFilePath(doc, options.uploadDir || null);
    return { doc, safePath };
  }

  async getDocumentStream(documentId, userId, role, options = {}) {
    const doc = await this.getDocumentById(documentId, userId, role, options);
    const activeStorage = options.storageService || storageService;
    const streamData = await activeStorage.getDocumentStream(doc, {
      uploadDir: options.uploadDir || null,
    });
    return { doc, ...streamData };
  }

  async getDocumentSummary(documentId, userId, role, options = {}) {
    const doc = await this.getDocumentById(documentId, userId, role, options);
    const saved = doc.summary || {};
    const hasSummary = typeof saved.text === 'string' && saved.text.trim().length > 0;
    const currentRevision = Number(doc.currentRevisionNumber || 1);
    const savedRevision = saved.revisionNumber !== null && saved.revisionNumber !== undefined
      ? Number(saved.revisionNumber)
      : null;
    const isStaleRevision = hasSummary && savedRevision !== null && savedRevision !== currentRevision;
    return {
      exists: hasSummary,
      cached: hasSummary && !isStaleRevision,
      isStaleRevision,
      revisionNumber: savedRevision,
      summary: hasSummary ? saved.text : null,
      key_points: hasSummary && Array.isArray(saved.keyPoints) ? saved.keyPoints : [],
      generatedAt: hasSummary ? (saved.generatedAt || null) : null,
      model: hasSummary ? (saved.model || null) : null,
      provider: hasSummary ? (saved.provider || null) : null,
      max_length: hasSummary ? (saved.maxLength ?? null) : null,
    };
  }

  async summarizeDocument(documentId, userId, role, { max_length, force = false } = {}, options = {}) {
    const doc = await this.getDocumentById(documentId, userId, role, options);
    if (!doc.extractedText || !String(doc.extractedText).trim()) {
      throw new ApiError(400, 'Document has not been processed yet', 'DOCUMENT_NOT_PROCESSED');
    }

    const saved = doc.summary || {};
    const currentRevision = Number(doc.currentRevisionNumber || 1);
    const hasValidCachedSummary = typeof saved.text === 'string' && saved.text.trim().length > 0;
    const requestedMaxLength = max_length !== undefined && max_length !== null ? Number(max_length) : null;
    const matchesMaxLength =
      requestedMaxLength === null ||
      saved.maxLength === null ||
      saved.maxLength === undefined ||
      Number(saved.maxLength) === requestedMaxLength;
    const matchesRevision =
      saved.revisionNumber === null ||
      saved.revisionNumber === undefined ||
      Number(saved.revisionNumber) === currentRevision;

    if (!force && hasValidCachedSummary && matchesMaxLength && matchesRevision) {
      return {
        success: true,
        cached: true,
        revisionNumber: currentRevision,
        summary: saved.text,
        key_points: Array.isArray(saved.keyPoints) ? saved.keyPoints : [],
        generatedAt: saved.generatedAt || null,
        model: saved.model || null,
        provider: saved.provider || null,
        max_length: saved.maxLength ?? null,
      };
    }

    const aiClient = options.aiClient || aiServiceClient;
    const effectiveMaxLength = requestedMaxLength || 500;
    const summarizeInputText = sampleTextForSummarization(doc.extractedText, 180000);
    let result;
    try {
      result = await aiClient.summarize({
        document_id: doc._id.toString(),
        text: summarizeInputText,
        max_length: effectiveMaxLength,
        title: doc.metadata?.extracted_title || doc.originalFilename,
        ocr_confidence: doc.metadata?.ocr_confidence,
        ocr_quality_warning: doc.metadata?.ocr_quality_warning || false,
      });
    } catch (err) {
      throw classifyUpstreamAiError(err, null, 'Unable to summarize document right now. Please try again.');
    }

    if (!result || result.success === false || typeof result.summary !== 'string' || !result.summary.trim()) {
      throw classifyUpstreamAiError(null, result, 'Unable to summarize document right now. Please try again.');
    }

    const cleanSummary = result.summary.trim();
    const cleanKeyPoints = Array.isArray(result.key_points)
      ? result.key_points.map((point) => String(point || '').trim()).filter(Boolean)
      : [];
    const generatedAt = new Date();

    doc.summary = {
      text: cleanSummary,
      keyPoints: cleanKeyPoints,
      generatedAt,
      model: result.model || null,
      provider: result.provider || null,
      maxLength: effectiveMaxLength,
      revisionNumber: currentRevision,
    };
    await doc.save();

    return {
      success: true,
      cached: false,
      revisionNumber: currentRevision,
      summary: doc.summary.text,
      key_points: doc.summary.keyPoints,
      generatedAt: doc.summary.generatedAt,
      model: doc.summary.model,
      provider: doc.summary.provider,
      max_length: doc.summary.maxLength,
    };
  }

  async updateDocumentStatus(documentId, status, aiStatus, extras = {}) {
    const updateOps = {};
    const updateFields = {};
    if (status) updateFields.status = status;
    if (aiStatus) updateFields.aiStatus = aiStatus;

    // Copy all allowed extras
    const allowedExtras = [
      'extractedText', 'pageCount', 'chunkCount', 'isOcrProcessed',
      'metadata', 'summary', 'predictedCategory', 'classificationConfidence',
      'embeddingModel', 'embeddingDimensions', 'indexVersion', 'indexedCollection',
      'processedAt', 'processingError', 'processingStage', 'retryCount',
      'revisionIndexingStatus', 'revisionIndexingError',
    ];
    for (const key of allowedExtras) {
      if (extras[key] !== undefined) updateFields[key] = extras[key];
    }

    if (Object.keys(updateFields).length > 0) {
      updateOps.$set = updateFields;
    }
    if (Number.isFinite(extras.incrementRetryCount) && extras.incrementRetryCount !== 0) {
      updateOps.$inc = { retryCount: extras.incrementRetryCount };
    }

    const doc = await Document.findByIdAndUpdate(documentId, updateOps, { new: true });
    if (!doc) throw new ApiError(404, 'Document not found');
    return doc;
  }

  async getDocumentStats(userId, role, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    // Strictly enforce document ownership + additive personal workspace filter for stats
    const filter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext);

    const trendStart = new Date();
    trendStart.setUTCHours(0, 0, 0, 0);
    trendStart.setUTCDate(trendStart.getUTCDate() - 13);

    const [facetResult] = await Document.aggregate([
      { $match: filter },
      {
        $facet: {
          overview: [
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                processed: {
                  $sum: { $cond: [{ $in: ['$status', ['processed', 'completed']] }, 1, 0] },
                },
                failed: {
                  $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] },
                },
                pending: {
                  $sum: { $cond: [{ $in: ['$status', ['uploaded', 'pending', 'processing']] }, 1, 0] },
                },
                totalBytes: { $sum: { $ifNull: ['$fileSize', 0] } },
                processedBytes: {
                  $sum: {
                    $cond: [
                      { $in: ['$status', ['processed', 'completed']] },
                      { $ifNull: ['$fileSize', 0] },
                      0,
                    ],
                  },
                },
                pendingBytes: {
                  $sum: {
                    $cond: [
                      { $in: ['$status', ['uploaded', 'pending', 'processing']] },
                      { $ifNull: ['$fileSize', 0] },
                      0,
                    ],
                  },
                },
                failedBytes: {
                  $sum: {
                    $cond: [
                      { $eq: ['$status', 'failed'] },
                      { $ifNull: ['$fileSize', 0] },
                      0,
                    ],
                  },
                },
                extractedTextBytes: {
                  $sum: {
                    $cond: [
                      { $eq: [{ $type: '$extractedText' }, 'string'] },
                      { $strLenBytes: '$extractedText' },
                      0,
                    ],
                  },
                },
              },
            },
          ],
          byType: [
            {
              $group: {
                _id: '$fileType',
                count: { $sum: 1 },
                totalBytes: { $sum: { $ifNull: ['$fileSize', 0] } },
              },
            },
            { $sort: { totalBytes: -1, count: -1, _id: 1 } },
          ],
          categories: [
            { $match: { predictedCategory: { $ne: null } } },
            { $group: { _id: '$predictedCategory', count: { $sum: 1 } } },
            { $sort: { count: -1 } },
          ],
          trend: [
            { $match: { createdAt: { $gte: trendStart } } },
            {
              $group: {
                _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } },
                count: { $sum: 1 },
                totalBytes: { $sum: { $ifNull: ['$fileSize', 0] } },
              },
            },
            { $sort: { _id: 1 } },
          ],
        },
      },
    ]);

    const overview = facetResult?.overview?.[0] || {};
    const total = overview.total || 0;
    const processed = overview.processed || 0;
    const failed = overview.failed || 0;
    const pending = overview.pending || 0;

    const byTypeRows = facetResult?.byType || [];
    const byFileType = {};
    const storageByType = [];
    for (const row of byTypeRows) {
      if (!row._id) continue;
      byFileType[row._id] = row.count;
      storageByType.push({
        fileType: row._id,
        count: row.count,
        totalBytes: row.totalBytes || 0,
      });
    }

    const trendMap = new Map((facetResult?.trend || []).map((t) => [t._id, t]));
    const recentTrend = [];
    for (let i = 0; i < 14; i += 1) {
      const d = new Date(trendStart.getTime());
      d.setUTCDate(trendStart.getUTCDate() + i);
      const isoDay = d.toISOString().slice(0, 10);
      const hit = trendMap.get(isoDay);
      recentTrend.push({
        date: isoDay,
        count: hit?.count || 0,
        totalBytes: hit?.totalBytes || 0,
      });
    }

    const activeBytes = overview.totalBytes || 0;
    let historicalRevisionBytes = 0;
    let revisionCount = 0;
    try {
      const docRows = await Document.find(filter)
        .select('_id activeRevisionId storedFilename storageKey storageProvider')
        .lean();
      if (docRows.length > 0) {
        const docIds = docRows.map((d) => d._id);
        const activeIdentifiersByDoc = new Map(
          docRows.map((d) => [
            String(d._id),
            d.storageProvider === 's3' ? (d.storageKey || '') : (d.storedFilename || ''),
          ])
        );
        const revRows = await DocumentRevision.find({ documentId: { $in: docIds } })
          .select('documentId fileSize storedFilename storageKey storageProvider')
          .lean();
        revisionCount = revRows.length;
        const countedHistoricalIds = new Set();
        for (const rev of revRows) {
          const revIdentity = rev.storageProvider === 's3' ? (rev.storageKey || '') : (rev.storedFilename || '');
          const activeIdentity = activeIdentifiersByDoc.get(String(rev.documentId)) || '';
          const dedupeKey = `${rev.documentId}:${revIdentity || rev._id}`;
          if (revIdentity && revIdentity !== activeIdentity && !countedHistoricalIds.has(dedupeKey)) {
            countedHistoricalIds.add(dedupeKey);
            historicalRevisionBytes += Number(rev.fileSize || 0);
          }
        }
      }
    } catch {
      historicalRevisionBytes = 0;
      revisionCount = 0;
    }

    return {
      total,
      processed,
      failed,
      pending,
      byFileType,
      categories: facetResult?.categories || [],
      storage: {
        documentCount: total,
        activeBytes,
        revisionCount,
        revisionBytes: historicalRevisionBytes,
        totalBytes: activeBytes + historicalRevisionBytes,
        processedBytes: overview.processedBytes || 0,
        pendingBytes: overview.pendingBytes || 0,
        failedBytes: overview.failedBytes || 0,
        extractedTextBytes: overview.extractedTextBytes || 0,
        byFileType: storageByType,
      },
      recentTrend,
    };
  }

  async getWorkspaceStorage(userId, role, options = {}) {
    const stats = await this.getDocumentStats(userId, role, options);
    return stats.storage;
  }
}

export default new DocumentService();
