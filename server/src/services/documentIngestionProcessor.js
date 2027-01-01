import path from 'path';
import config from '../config/index.js';
import Document from '../models/Document.js';
import DocumentRevision from '../models/DocumentRevision.js';
import documentService from './documentService.js';
import aiServiceClient from './aiServiceClient.js';
import notificationService from './notificationService.js';
import workspaceService from './workspaceService.js';
import ingestionTracker from '../utils/ingestionTracker.js';
import logger from '../utils/logger.js';

const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
]);

const NON_RETRYABLE_HTTP_STATUSES = new Set([400, 401, 403, 404, 422]);

export class IngestionProcessingError extends Error {
  constructor(message, { retryable = true, code = 'INGESTION_FAILED', statusCode = null, cause = null } = {}) {
    super(message);
    this.name = 'IngestionProcessingError';
    this.retryable = Boolean(retryable);
    this.code = code;
    this.statusCode = statusCode;
    if (cause) {
      this.cause = cause;
    }
  }
}

/**
 * Classifies thrown HTTP/network/runtime errors so inline handlers and future
 * BullMQ workers can distinguish transient failures from terminal rejections.
 */
export const classifyIngestionError = (err, fallbackMessage = 'Unknown processing error') => {
  if (err instanceof IngestionProcessingError) {
    return err;
  }

  const statusCode = err?.response?.status ?? err?.statusCode ?? null;
  const responseError = err?.response?.data?.error;
  const message = responseError || err?.message || fallbackMessage;

  if (typeof err?.retryable === 'boolean') {
    return new IngestionProcessingError(message, {
      retryable: err.retryable,
      code: err.errorCode || err.code || (err.retryable ? 'INGESTION_TRANSIENT_ERROR' : 'INGESTION_TERMINAL_ERROR'),
      statusCode,
      cause: err,
    });
  }

  if (statusCode !== null && NON_RETRYABLE_HTTP_STATUSES.has(statusCode)) {
    return new IngestionProcessingError(message, {
      retryable: false,
      code: `AI_HTTP_${statusCode}`,
      statusCode,
      cause: err,
    });
  }

  if (
    RETRYABLE_NETWORK_CODES.has(err?.code) ||
    (statusCode !== null && (statusCode >= 500 || statusCode === 408 || statusCode === 429))
  ) {
    return new IngestionProcessingError(message, {
      retryable: true,
      code: err?.code || `AI_HTTP_${statusCode}`,
      statusCode,
      cause: err,
    });
  }

  return new IngestionProcessingError(message, {
    retryable: true,
    code: err?.code || 'INGESTION_ERROR',
    statusCode,
    cause: err,
  });
};

const isNotFoundError = (err) => err?.statusCode === 404 || err?.response?.status === 404;

const buildNotificationKeys = ({ docIdStr, isReprocess, reprocessRunId }) => {
  if (isReprocess) {
    const suffix = reprocessRunId ?? Date.now();
    return {
      successEventKey: `doc_reprocessed_${docIdStr}_${suffix}`,
      failureEventKey: `doc_reprocess_failed_${docIdStr}_${suffix}`,
    };
  }
  return {
    successEventKey: `doc_processed_${docIdStr}`,
    failureEventKey: `doc_failed_${docIdStr}`,
  };
};

/**
 * Executes a single document ingestion run across MongoDB status updates,
 * AI processing, and user notifications.
 *
 * Designed for both inline execution and future BullMQ worker execution:
 * - Skips cleanly when the document or owner has been deleted/blocked.
 * - Preserves existing MongoDB status values and notification event keys.
 * - Throws `IngestionProcessingError` on failure (after finalizing `failed`
 *   status/notifications unless deferred for a retry attempt).
 */
export const executeDocumentIngestion = async (payload, options = {}) => {
  const {
    documentId,
    ownerId = null,
    ownerIdStr: rawOwnerIdStr = null,
    workspaceId = null,
    recipientId = null,
    userId = null,
    role = 'user',
    fallbackTitle = 'Untitled',
    isReprocess = false,
    reprocessRunId = null,
    revisionNumber = null,
    revisionId = null,
    isRevisionSync = false,
  } = payload || {};

  const parsedRevisionNumber =
    revisionNumber !== undefined && revisionNumber !== null ? Number(revisionNumber) : null;
  const RevisionModel = options.DocumentRevisionModel || DocumentRevision;
  const DocModel = options.DocumentModel || Document;

  const docIdStr = documentId ? String(documentId) : '';
  const resolvedOwnerId = userId || ownerId || recipientId || rawOwnerIdStr;
  const ownerIdStr = rawOwnerIdStr
    ? String(rawOwnerIdStr)
    : (resolvedOwnerId ? String(resolvedOwnerId) : '');
  const resolvedRecipientId = recipientId || resolvedOwnerId;

  if (!docIdStr || !resolvedOwnerId) {
    throw new IngestionProcessingError('Invalid ingestion payload: documentId and ownerId are required', {
      retryable: false,
      code: 'INVALID_INGESTION_PAYLOAD',
    });
  }

  const docService = options.documentService || documentService;
  const aiClient = options.aiServiceClient || aiServiceClient;
  const notifService = options.notificationService || notificationService;
  const isOwnerBlocked = options.isOwnerBlocked || ((id) => ingestionTracker.isOwnerBlocked(id));
  const isDocumentDeleted = options.isDocumentDeleted || (() => false);
  const { successEventKey, failureEventKey } = buildNotificationKeys({
    docIdStr,
    isReprocess,
    reprocessRunId,
  });

  const shouldAbort = async () => (
    Boolean(await isOwnerBlocked(ownerIdStr)) || Boolean(await isDocumentDeleted(docIdStr))
  );

  const shouldFinalize = async (classifiedErr) => {
    if (typeof options.shouldFinalizeFailure === 'function') {
      return Boolean(await options.shouldFinalizeFailure(classifiedErr));
    }
    return options.finalizeFailure !== false;
  };

  let resolvedTitle = fallbackTitle;

  try {
    if (await shouldAbort()) {
      return { status: 'skipped', reason: 'cancelled', documentId: docIdStr };
    }

    // Verify document exists and belongs to the expected owner before mutating status
    const targetDoc = await docService.getDocumentById(docIdStr, resolvedOwnerId, role);
    if (!targetDoc || !targetDoc.owner) {
      logger.info(`Skipped ingestion for document ${docIdStr} with missing document or owner`);
      return { status: 'skipped', reason: 'owner_missing', documentId: docIdStr };
    }

    if (
      parsedRevisionNumber !== null &&
      targetDoc.currentRevisionNumber &&
      Number(targetDoc.currentRevisionNumber) > parsedRevisionNumber
    ) {
      logger.info(
        `Skipped stale revision ${parsedRevisionNumber} for doc ${docIdStr} (current=${targetDoc.currentRevisionNumber})`
      );
      return { status: 'skipped', reason: 'stale_revision', documentId: docIdStr };
    }

    if (await shouldAbort()) {
      return { status: 'skipped', reason: 'cancelled', documentId: docIdStr };
    }

    const statusUpdateExtra = {
      processingStage: 'extracting',
    };
    if (isRevisionSync) {
      statusUpdateExtra.revisionIndexingStatus = 'indexing';
      statusUpdateExtra.revisionIndexingError = null;
      await docService.updateDocumentStatus(
        targetDoc._id,
        targetDoc.status === 'failed' ? 'processing' : targetDoc.status,
        'extracting',
        statusUpdateExtra
      );
    } else {
      await docService.updateDocumentStatus(targetDoc._id, 'processing', 'extracting', statusUpdateExtra);
    }

    if (parsedRevisionNumber !== null && !options.documentService) {
      await RevisionModel.updateOne(
        { documentId: targetDoc._id, revisionNumber: parsedRevisionNumber },
        { $set: { indexingStatus: 'indexing', indexingError: null } }
      ).catch(() => {});
    }

    if (await shouldAbort()) {
      return { status: 'skipped', reason: 'cancelled', documentId: docIdStr };
    }

    const docTitle = targetDoc.title || targetDoc.originalFilename || fallbackTitle;
    resolvedTitle = docTitle;
    const ownerRef = (targetDoc.owner._id || targetDoc.owner).toString();
    let resolvedWorkspaceId = workspaceId
      ? String(workspaceId)
      : (targetDoc.workspace ? String(targetDoc.workspace) : null);
    if (!resolvedWorkspaceId && options.workspaceService !== false && !options.documentService) {
      const wsCtx = await (options.workspaceService || workspaceService)
        .ensurePersonalWorkspace(ownerRef)
        .catch(() => null);
      if (wsCtx?.workspace?._id) {
        resolvedWorkspaceId = String(wsCtx.workspace._id);
      }
    }
    const storageProvider = targetDoc.storageProvider === 's3' ? 's3' : 'local';

    const processPayload = {
      document_id: targetDoc._id.toString(),
      file_type: targetDoc.fileType,
      original_filename: targetDoc.originalFilename,
      owner_id: ownerRef,
      storage_provider: storageProvider,
      ...(parsedRevisionNumber !== null ? { revision_number: parsedRevisionNumber } : {}),
    };
    if (resolvedWorkspaceId) {
      processPayload.workspace_id = resolvedWorkspaceId;
    }

    if (storageProvider === 's3') {
      if (!targetDoc.storageKey) {
        throw new IngestionProcessingError('S3 storageKey is missing for document', {
          retryable: false,
          code: 'MISSING_STORAGE_KEY',
          statusCode: 400,
        });
      }
      processPayload.storage_key = targetDoc.storageKey;
      processPayload.storage_bucket = targetDoc.storageBucket || config.storage?.s3?.bucket || null;
    } else {
      if (!targetDoc.filePath) {
        throw new IngestionProcessingError('Local filePath is missing for document', {
          retryable: false,
          code: 'MISSING_FILE_PATH',
          statusCode: 400,
        });
      }
      processPayload.file_path = path.resolve(targetDoc.filePath);
    }

    const result = await aiClient.processDocument(processPayload);

    if (await shouldAbort()) {
      logger.info(`Ignored ingestion result for deleting/deleted owner ${ownerIdStr} (doc ${docIdStr})`);
      if (options.skipPostCancelAiCleanup !== true) {
        await aiClient.deleteDocument(docIdStr).catch(() => {});
      }
      return { status: 'skipped', reason: 'cancelled_after_ai', documentId: docIdStr, aiCleanupDone: options.skipPostCancelAiCleanup !== true };
    }

    if (result?.success) {
      if (parsedRevisionNumber !== null && !options.documentService) {
        const latestDoc = await DocModel.findById(docIdStr).select('currentRevisionNumber').lean().catch(() => null);
        if (latestDoc?.currentRevisionNumber && Number(latestDoc.currentRevisionNumber) > parsedRevisionNumber) {
          logger.info(
            `Ignored stale AI commit for doc ${docIdStr} revision ${parsedRevisionNumber} (current=${latestDoc.currentRevisionNumber})`
          );
          return { status: 'skipped', reason: 'stale_revision_after_ai', documentId: docIdStr };
        }
      }

      const statusExtras = {
        extractedText: result.extracted_text,
        pageCount: result.page_count,
        chunkCount: result.chunk_count,
        isOcrProcessed: result.is_ocr || false,
        metadata: result.metadata || {},
        predictedCategory: result.predicted_category,
        classificationConfidence: result.classification_confidence,
        embeddingModel: result.embedding_model ?? null,
        embeddingDimensions: result.embedding_dimensions ?? null,
        indexVersion: result.index_version ?? null,
        indexedCollection: result.indexed_collection ?? null,
        processingError: null,
        processingStage: 'completed',
        processedAt: new Date(),
        ...(parsedRevisionNumber !== null || isRevisionSync
          ? { revisionIndexingStatus: 'indexed', revisionIndexingError: null }
          : {}),
      };
      if (isReprocess || isRevisionSync) {
        statusExtras.summary = {
          text: null,
          keyPoints: [],
          generatedAt: null,
          model: null,
          provider: null,
          maxLength: null,
        };
      }
      const updatedDoc = await docService.updateDocumentStatus(targetDoc._id, 'processed', 'completed', statusExtras);
      if (parsedRevisionNumber !== null && !options.documentService) {
        await RevisionModel.updateOne(
          { documentId: targetDoc._id, revisionNumber: parsedRevisionNumber },
          {
            $set: {
              extractedText: result.extracted_text,
              metadata: result.metadata || {},
              indexingStatus: 'indexed',
              indexingError: null,
              indexedAt: new Date(),
            },
          }
        ).catch(() => {});
      }
      logger.info(`Document ${targetDoc._id} ${isReprocess ? 'reprocessed' : 'processed'} successfully`);

      if (!(await shouldAbort())) {
        await notifService.createNotification({
          recipient: targetDoc.owner._id || targetDoc.owner,
          type: 'document_processed',
          title: isReprocess ? 'Document Reprocessed' : 'Document Ready',
          message: isReprocess
            ? `"${docTitle}" has been reprocessed and is ready.`
            : `"${docTitle}" is processed and ready.`,
          link: `/documents/${targetDoc._id}`,
          referenceId: targetDoc._id,
          referenceType: 'document',
          eventKey: successEventKey,
        }).catch(() => {});
      }

      return {
        status: 'processed',
        documentId: docIdStr,
        isReprocess,
        document: updatedDoc,
      };
    }

    const fallbackMsg = isReprocess ? 'Unknown reprocessing error' : 'Unknown processing error';
    const errMsg = result?.error || fallbackMsg;
    const isRetryableResult = Boolean(result?.retryable === true);
    throw new IngestionProcessingError(errMsg, {
      retryable: isRetryableResult,
      code: result?.errorCode || 'AI_PROCESSING_FAILED',
      statusCode: result?.statusCode ?? null,
    });
  } catch (err) {
    if (isNotFoundError(err) || (await shouldAbort())) {
      logger.info(`Skipped status update for deleted document ${docIdStr}`);
      return { status: 'skipped', reason: 'not_found_or_cancelled', documentId: docIdStr };
    }

    const fallbackMsg = isReprocess ? 'Unknown reprocessing error' : 'Unknown processing error';
    const classified = classifyIngestionError(err, fallbackMsg);
    logger.error(`Document ${docIdStr} ${isReprocess ? 'reprocessing' : 'processing'} error: ${classified.message}`);

    if (await shouldFinalize(classified)) {
      if (isRevisionSync) {
        const latestDoc = !options.documentService
          ? await DocModel.findById(docIdStr).select('status aiStatus currentRevisionNumber').lean().catch(() => null)
          : null;
        const nextStatus = latestDoc?.status && latestDoc.status !== 'failed' ? latestDoc.status : 'processed';
        await docService.updateDocumentStatus(docIdStr, nextStatus, 'failed', {
          revisionIndexingStatus: 'failed',
          revisionIndexingError: classified.message,
          processingStage: 'failed',
        }).catch(() => {});
        if (parsedRevisionNumber !== null && !options.documentService) {
          await RevisionModel.updateOne(
            { documentId: docIdStr, revisionNumber: parsedRevisionNumber },
            { $set: { indexingStatus: 'failed', indexingError: classified.message } }
          ).catch(() => {});
        }
      } else {
        await docService.updateDocumentStatus(docIdStr, 'failed', 'failed', {
          processingError: classified.message,
          processingStage: 'failed',
        }).catch(() => {});
      }

      if (!(await shouldAbort())) {
        await notifService.createNotification({
          recipient: resolvedRecipientId,
          type: 'document_failed',
          title: isReprocess ? 'Reprocessing Failed' : 'Processing Failed',
          message: isReprocess
            ? `Failed to reprocess "${resolvedTitle}": ${classified.message}`
            : `Failed to process "${resolvedTitle}".`,
          link: `/documents/${docIdStr}`,
          referenceId: docIdStr,
          referenceType: 'document',
          eventKey: failureEventKey,
        }).catch(() => {});
      }
    }

    throw classified;
  }
};
