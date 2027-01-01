import config from '../config/index.js';
import documentService from '../services/documentService.js';
import aiServiceClient from '../services/aiServiceClient.js';
import { executeDocumentIngestion } from '../services/documentIngestionProcessor.js';
import storageService, { cleanupTempUploadFile } from '../services/storageService.js';
import {
  ACTIVE_JOB_STATES,
  enqueueDocument,
  getDocumentJobStatus,
} from '../queues/documentIngestionQueue.js';
import fs from 'fs';
import ApiError from '../utils/ApiError.js';
import { success, errorResponse } from '../utils/responseHelper.js';
import logger from '../utils/logger.js';
import ingestionTracker from '../utils/ingestionTracker.js';

const streamDocumentResponse = (req, res, { doc, stream, contentLength, contentType, disposition }) => {
  const asciiFallback = String(doc.originalFilename || 'document')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\;\r\n]/g, '_');
  const encodedName = encodeURIComponent(doc.originalFilename || 'document');

  res.setHeader('Content-Type', contentType || 'application/octet-stream');
  if (Number.isFinite(contentLength) && contentLength >= 0) {
    res.setHeader('Content-Length', contentLength);
  }
  res.setHeader('Content-Disposition', `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');

  req.on('close', () => {
    if (stream && !stream.destroyed) stream.destroy();
  });
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(404).json({ success: false, message: 'File not found in storage', errorCode: 'FILE_NOT_FOUND' });
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
};

export const scheduleInlineIngestionJob = (payload) => {
  const docIdStr = String(payload.documentId);
  const ownerIdStr = String(payload.ownerIdStr);

  setImmediate(() => {
    ingestionTracker.track(ownerIdStr, async () => {
      try {
        await executeDocumentIngestion(payload, {
          finalizeFailure: true,
          isDocumentDeleted: (id) => ingestionTracker.isDocumentDeleted(id),
        });
      } catch {
        // Inline failures are already persisted and logged inside executeDocumentIngestion
      } finally {
        ingestionTracker.finishDocument(docIdStr);
      }
    });
  });
};

export const enqueueOrScheduleIngestion = async (payload, queueOptions = {}) => {
  if (config.ingestion.queueDriver !== 'bullmq') {
    scheduleInlineIngestionJob(payload);
    return { queued: true, driver: 'inline' };
  }

  try {
    const enqueueRes = await enqueueDocument(payload, queueOptions);
    if (!enqueueRes.queued) {
      const cancelMsg = 'Document processing cancelled because document or account is being deleted';
      await documentService.updateDocumentStatus(payload.documentId, 'failed', 'failed', {
        processingError: cancelMsg,
        processingStage: 'failed',
      }).catch(() => {});
      throw new ApiError(409, cancelMsg, 'INGESTION_CANCELLED');
    }
    return enqueueRes;
  } catch (err) {
    if (err instanceof ApiError && err.statusCode === 409) {
      throw err;
    }
    await documentService.updateDocumentStatus(payload.documentId, 'failed', 'failed', {
      processingError: 'Document processing queue is temporarily unavailable. Please retry reprocessing.',
      processingStage: 'failed',
    }).catch(() => {});

    if (err instanceof ApiError && err.statusCode === 503) {
      throw err;
    }
    logger.error(`Failed to enqueue ingestion for doc ${payload.documentId}: ${err.message}`);
    throw new ApiError(
      503,
      'Document saved, but processing queue is temporarily unavailable. Please retry reprocessing.',
      'QUEUE_UNAVAILABLE'
    );
  }
};

class DocumentController {
  async uploadDocument(req, res, next) {
    try {
      if (!req.file) {
        return res.status(400).json(errorResponse('No file uploaded'));
      }
      const stagedPath = req.file.path;
      const usingCloudStorage = storageService.getDriver() === 's3';
      let storedFileMeta;
      let doc;

      // Deduplicate by SHA-256 inside active workspace before storing/uploading
      if (req.file.contentHash) {
        const existingDup = await documentService.findDuplicateByHash(req.file.contentHash, req.user._id, {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        });
        if (existingDup) {
          await cleanupTempUploadFile(stagedPath);
          return res.status(409).json({
            success: false,
            message: `Duplicate file: "${existingDup.title || existingDup.originalFilename}" is already in your workspace.`,
            errorCode: 'DUPLICATE_DOCUMENT',
            data: {
              existingDocument: documentService.serializeDuplicateSummary(existingDup),
            },
          });
        }
      }

      try {
        storedFileMeta = await storageService.storeUploadedFile(req.file, req.user._id);
      } finally {
        if (usingCloudStorage && stagedPath) {
          await cleanupTempUploadFile(stagedPath);
        }
      }

      try {
        doc = await documentService.createDocument(storedFileMeta, req.user._id, {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        });
      } catch (createErr) {
        if (storedFileMeta?.storageProvider === 's3' && storedFileMeta?.storageKey) {
          await storageService.deleteDocumentFile({
            storageProvider: 's3',
            storageKey: storedFileMeta.storageKey,
            storageBucket: storedFileMeta.storageBucket,
          }).catch((rollbackErr) => {
            logger.warn(`Failed to roll back orphan S3 object ${storedFileMeta.storageKey}: ${rollbackErr.message}`);
          });
        } else if (stagedPath) {
          try {
            await fs.promises.unlink(stagedPath);
          } catch (unlinkErr) {
            if (unlinkErr?.code !== 'ENOENT') {
              logger.warn(`Failed to clean up orphan upload ${stagedPath}: ${unlinkErr.message}`);
            }
          }
        }
        throw createErr;
      }

      // Trigger async AI processing cleanly via BullMQ (or explicit inline fallback)
      const ownerIdStr = (doc.owner._id || doc.owner).toString();
      const workspaceIdStr = doc.workspace ? String(doc.workspace) : (req.workspaceId ? String(req.workspaceId) : null);
      const docIdStr = doc._id.toString();
      const payload = {
        documentId: docIdStr,
        ownerId: ownerIdStr,
        ownerIdStr,
        workspaceId: workspaceIdStr,
        recipientId: doc.owner._id || doc.owner,
        userId: req.user._id,
        role: req.user.role,
        fallbackTitle: doc.title || doc.originalFilename,
        isReprocess: false,
      };

      if (config.ingestion.queueDriver !== 'bullmq') {
        ingestionTracker.tryBeginDocument(docIdStr);
      }
      await enqueueOrScheduleIngestion(payload);

      return res.status(201).json(success('Document uploaded. Processing started.', doc));
    } catch (error) { next(error); }
  }

  async getDocuments(req, res, next) {
    try {
      const result = await documentService.getDocuments(req.user._id, req.user.role, req.query, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Documents retrieved', result.documents, {
        total: result.total, page: result.page, limit: result.limit, totalPages: result.totalPages
      }));
    } catch (error) { next(error); }
  }

  async getDocumentById(req, res, next) {
    try {
      const doc = await documentService.getDocumentById(req.params.id, req.user._id, req.user.role, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Document retrieved', doc));
    } catch (error) { next(error); }
  }

  async updateDocument(req, res, next) {
    try {
      const doc = await documentService.updateDocument(req.params.id, req.user._id, req.user.role, req.body, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Document updated', doc));
    } catch (error) { next(error); }
  }

  async bulkMoveDocuments(req, res, next) {
    try {
      const result = await documentService.bulkMoveDocuments(req.user._id, req.user.role, req.body, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Documents moved', result));
    } catch (error) { next(error); }
  }

  async bulkTagDocuments(req, res, next) {
    try {
      const result = await documentService.bulkUpdateDocumentTags(req.user._id, req.user.role, req.body, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Document tags updated', result));
    } catch (error) { next(error); }
  }

  async deleteDocument(req, res, next) {
    try {
      await documentService.deleteDocument(req.params.id, req.user._id, req.user.role, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Document deleted'));
    } catch (error) { next(error); }
  }

  async downloadDocument(req, res, next) {
    try {
      const { doc, stream, contentLength, contentType } = await documentService.getDocumentStream(
        req.params.id,
        req.user._id,
        req.user.role,
        { workspaceContext: req.workspaceContext, workspaceId: req.workspaceId }
      );
      streamDocumentResponse(req, res, {
        doc,
        stream,
        contentLength,
        contentType: doc.mimeType || contentType || 'application/octet-stream',
        disposition: 'attachment',
      });
    } catch (error) { next(error); }
  }

  async viewDocument(req, res, next) {
    try {
      const { doc, stream, contentLength, contentType } = await documentService.getDocumentStream(
        req.params.id,
        req.user._id,
        req.user.role,
        { workspaceContext: req.workspaceContext, workspaceId: req.workspaceId }
      );
      const safeMimeTypes = {
        pdf: 'application/pdf',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        png: 'image/png',
        txt: 'text/plain; charset=utf-8',
        md: 'text/markdown; charset=utf-8',
        csv: 'text/csv; charset=utf-8',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      };
      streamDocumentResponse(req, res, {
        doc,
        stream,
        contentLength,
        contentType: safeMimeTypes[doc.fileType] || doc.mimeType || contentType || 'application/octet-stream',
        disposition: 'inline',
      });
    } catch (error) { next(error); }
  }

  async getDocumentStatus(req, res, next) {
    try {
      const doc = await documentService.getDocumentById(req.params.id, req.user._id, req.user.role, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      let processingStage = doc.processingStage || null;
      if (doc.status === 'processing') {
        const liveStage = await aiServiceClient.getProcessingStage(doc._id);
        if (liveStage) processingStage = liveStage;
      } else if (doc.status === 'processed' || doc.status === 'completed') {
        processingStage = 'completed';
      } else if (doc.status === 'failed') {
        processingStage = 'failed';
      } else if (!processingStage) {
        processingStage = 'queued';
      }
      return res.json(success('Status retrieved', {
        status: doc.status,
        aiStatus: doc.aiStatus,
        processingStage,
        retryCount: doc.retryCount || 0,
        processingError: doc.processingError,
        processedAt: doc.processedAt,
      }));
    } catch (error) { next(error); }
  }

  async getDocumentSummary(req, res, next) {
    try {
      const result = await documentService.getDocumentSummary(req.params.id, req.user._id, req.user.role, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success(result.exists ? 'Summary retrieved' : 'No summary generated yet', result));
    } catch (error) { next(error); }
  }

  async summarizeDocument(req, res, next) {
    try {
      const result = await documentService.summarizeDocument(
        req.params.id,
        req.user._id,
        req.user.role,
        {
          max_length: req.body?.max_length,
          force: Boolean(req.body?.force),
        },
        {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        }
      );
      return res.json(success(result.cached ? 'Cached summary retrieved' : 'Summary generated', result));
    } catch (error) { next(error); }
  }

  async reprocessDocument(req, res, next) {
    let lockAcquired = false;
    const docIdStr = String(req.params.id);
    const useBullMq = config.ingestion.queueDriver === 'bullmq';
    try {
      // Verify ownership + workspace first
      const existingDoc = await documentService.getDocumentById(docIdStr, req.user._id, req.user.role, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });

      if (useBullMq) {
        const jobStatus = await getDocumentJobStatus(docIdStr);
        if (jobStatus.exists && ACTIVE_JOB_STATES.has(jobStatus.state)) {
          throw new ApiError(409, 'Document is already being processed', 'DOCUMENT_PROCESSING_IN_PROGRESS');
        }
      } else {
        if (!ingestionTracker.tryBeginDocument(docIdStr)) {
          throw new ApiError(409, 'Document is already being processed', 'DOCUMENT_PROCESSING_IN_PROGRESS');
        }
        lockAcquired = true;
      }

      const doc = await documentService.updateDocumentStatus(docIdStr, 'uploaded', 'pending', {
        processingError: null,
        processingStage: 'queued',
        incrementRetryCount: 1,
      });
      const reprocessRunId = Date.now();
      const recipientId = existingDoc.owner?._id || existingDoc.owner || req.user._id;
      const displayName = existingDoc.title || existingDoc.originalFilename;
      const recipientIdStr = (recipientId?._id || recipientId).toString();
      const workspaceIdStr = existingDoc.workspace
        ? String(existingDoc.workspace)
        : (req.workspaceId ? String(req.workspaceId) : null);

      try {
        await enqueueOrScheduleIngestion({
          documentId: docIdStr,
          ownerId: recipientIdStr,
          ownerIdStr: recipientIdStr,
          workspaceId: workspaceIdStr,
          recipientId,
          userId: req.user._id,
          role: req.user.role,
          fallbackTitle: displayName,
          isReprocess: true,
          reprocessRunId,
        });
      } catch (enqueueErr) {
        // Restore active processing state if a concurrent API instance raced to enqueue first
        if (enqueueErr instanceof ApiError && enqueueErr.errorCode === 'DOCUMENT_PROCESSING_IN_PROGRESS') {
          await documentService.updateDocumentStatus(docIdStr, 'processing', 'extracting').catch(() => {});
        }
        throw enqueueErr;
      }

      return res.json(success('Document re-queued for processing', doc));
    } catch (error) {
      if (lockAcquired) {
        ingestionTracker.finishDocument(docIdStr);
      }
      next(error);
    }
  }

  async getDocumentStats(req, res, next) {
    try {
      const stats = await documentService.getDocumentStats(req.user._id, req.user.role, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Stats retrieved', stats));
    } catch (error) { next(error); }
  }
}

export default new DocumentController();
