import config from '../config/index.js';
import aiServiceClient, { classifyUpstreamAiError } from '../services/aiServiceClient.js';
import documentRevisionService from '../services/documentRevisionService.js';
import documentService from '../services/documentService.js';
import pdfAnnotationService from '../services/pdfAnnotationService.js';
import Document from '../models/Document.js';
import DocumentRevision from '../models/DocumentRevision.js';
import ApiError from '../utils/ApiError.js';
import ingestionTracker from '../utils/ingestionTracker.js';
import logger from '../utils/logger.js';
import { success } from '../utils/responseHelper.js';
import { enqueueOrScheduleIngestion } from './documentController.js';

const sendExportResponse = (req, res, exported) => {
  const asciiFallback = String(exported.filename || 'document')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\;\r\n]/g, '_');
  const encodedName = encodeURIComponent(exported.filename || 'document');

  res.setHeader('Content-Type', exported.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (exported.mode === 'buffer') {
    res.setHeader('Content-Length', exported.buffer.length);
    return res.send(exported.buffer);
  }

  if (Number.isFinite(exported.contentLength) && exported.contentLength >= 0) {
    res.setHeader('Content-Length', exported.contentLength);
  }
  req.on('close', () => {
    if (exported.stream && !exported.stream.destroyed) {
      exported.stream.destroy();
    }
  });
  exported.stream.on('error', () => {
    if (!res.headersSent) {
      res.status(404).json({ success: false, message: 'File not found in storage', errorCode: 'FILE_NOT_FOUND' });
    } else {
      res.destroy();
    }
  });
  return exported.stream.pipe(res);
};

const triggerRevisionIndexing = async (req, doc, revision, { isReprocess = true, isRevisionSync = true } = {}) => {
  const ownerIdStr = (doc.owner._id || doc.owner).toString();
  const docIdStr = doc._id.toString();
  const workspaceIdStr = doc.workspace ? String(doc.workspace) : (req.workspaceId ? String(req.workspaceId) : null);

  const payload = {
    documentId: docIdStr,
    ownerId: ownerIdStr,
    ownerIdStr,
    workspaceId: workspaceIdStr,
    recipientId: doc.owner._id || doc.owner,
    userId: req.user._id,
    role: req.user.role,
    fallbackTitle: doc.title || doc.originalFilename,
    isReprocess,
    isRevisionSync,
    reprocessRunId: `rev-${revision.revisionNumber}-${Date.now()}`,
    revisionNumber: revision.revisionNumber,
    revisionId: String(revision._id),
  };

  if (config.ingestion.queueDriver !== 'bullmq') {
    ingestionTracker.tryBeginDocument(docIdStr);
  }

  try {
    await enqueueOrScheduleIngestion(payload, { allowRevisionSupersede: true });
    return { queued: true, error: null };
  } catch (err) {
    logger.warn(`Revision indexing enqueue failed for doc ${docIdStr} v${revision.revisionNumber}: ${err.message}`);
    await DocumentRevision.updateOne(
      { _id: revision._id },
      { $set: { indexingStatus: 'failed', indexingError: err.message } }
    ).catch(() => {});
    await Document.updateOne(
      { _id: doc._id },
      { $set: { revisionIndexingStatus: 'failed', revisionIndexingError: err.message } }
    ).catch(() => {});
    return { queued: false, error: err.message };
  }
};

class StudioController {
  async createBlankDocument(req, res, next) {
    try {
      const { doc, revision } = await documentRevisionService.createBlankDocument(
        req.user._id,
        req.user.role,
        req.body,
        {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        }
      );

      const indexing = await triggerRevisionIndexing(req, doc, revision, {
        isReprocess: false,
        isRevisionSync: true,
      });

      const refreshedDoc = await Document.findById(doc._id);
      return res.status(201).json(
        success('Document created in Studio', {
          document: refreshedDoc || doc,
          revision,
          indexing,
        })
      );
    } catch (error) {
      next(error);
    }
  }

  async openForEditing(req, res, next) {
    try {
      const data = await documentRevisionService.openForEditing(
        req.params.id,
        req.user._id,
        req.user.role,
        {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        }
      );
      return res.json(success('Studio editor payload loaded', data));
    } catch (error) {
      next(error);
    }
  }

  async saveRevision(req, res, next) {
    try {
      const result = await documentRevisionService.saveRevision(
        req.params.id,
        req.user._id,
        req.user.role,
        req.body,
        {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        }
      );

      const indexing = await triggerRevisionIndexing(req, result.document, result.revision, {
        isReprocess: true,
        isRevisionSync: true,
      });

      return res.status(201).json(
        success('Document revision saved', {
          ...result,
          indexing,
        })
      );
    } catch (error) {
      next(error);
    }
  }

  async listRevisions(req, res, next) {
    try {
      const data = await documentRevisionService.listRevisions(
        req.params.id,
        req.user._id,
        req.user.role,
        {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        }
      );
      return res.json(success('Document revisions retrieved', data));
    } catch (error) {
      next(error);
    }
  }

  async getRevision(req, res, next) {
    try {
      const revision = await documentRevisionService.getRevision(
        req.params.id,
        req.params.revisionNumber,
        req.user._id,
        req.user.role,
        {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        }
      );
      return res.json(success('Revision retrieved', revision));
    } catch (error) {
      next(error);
    }
  }

  async restoreRevision(req, res, next) {
    try {
      const result = await documentRevisionService.restoreRevision(
        req.params.id,
        req.params.revisionNumber,
        req.user._id,
        req.user.role,
        req.body,
        {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        }
      );

      const indexing = await triggerRevisionIndexing(req, result.document, result.revision, {
        isReprocess: true,
        isRevisionSync: true,
      });

      return res.status(201).json(
        success(`Restored v${req.params.revisionNumber} as v${result.revision.revisionNumber}`, {
          ...result,
          indexing,
        })
      );
    } catch (error) {
      next(error);
    }
  }

  async retryRevisionIndexing(req, res, next) {
    try {
      const { document, revision } = await documentRevisionService.prepareRevisionRetryIndex(
        req.params.id,
        req.params.revisionNumber,
        req.user._id,
        req.user.role,
        {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        }
      );

      const indexing = await triggerRevisionIndexing(req, document, revision, {
        isReprocess: true,
        isRevisionSync: true,
      });

      return res.json(
        success('Revision re-indexing queued', {
          documentId: document._id,
          revisionNumber: revision.revisionNumber,
          indexing,
        })
      );
    } catch (error) {
      next(error);
    }
  }

  async exportDocument(req, res, next) {
    try {
      const includeAnnotations = req.query.includeAnnotations !== 'false' && req.query.includeAnnotations !== false;
      const exported = await documentRevisionService.exportDocument(
        req.params.id,
        req.query.format,
        req.user._id,
        req.user.role,
        { includeAnnotations },
        {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        }
      );
      return sendExportResponse(req, res, exported);
    } catch (error) {
      next(error);
    }
  }

  async writingAssist(req, res, next) {
    try {
      let documentTitle = req.body.documentTitle || null;
      if (req.body.documentId) {
        const doc = await documentService.getDocumentById(req.body.documentId, req.user._id, req.user.role, {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        });
        documentTitle = documentTitle || doc.title || doc.originalFilename;
      }

      let result;
      try {
        result = await aiServiceClient.writingAssist({
          action: req.body.action,
          text: req.body.text,
          document_title: documentTitle,
          target_language: req.body.targetLanguage || 'English',
          custom_instruction: req.body.customInstruction || null,
        });
      } catch (err) {
        throw classifyUpstreamAiError(err, null, 'AI writing assistant is temporarily unavailable. Please try again.');
      }

      if (!result?.success || typeof result?.suggested_text !== 'string' || !result.suggested_text.trim()) {
        throw classifyUpstreamAiError(null, result, 'AI writing assistant returned an invalid response');
      }

      return res.json(success('Writing suggestion generated', {
        action: result.action,
        originalText: result.original_text,
        suggestedText: result.suggested_text,
        provider: result.provider || null,
        model: result.model || null,
      }));
    } catch (error) {
      next(error);
    }
  }

  async listAnnotations(req, res, next) {
    try {
      const pageNumber = req.query.pageNumber ? Number(req.query.pageNumber) : null;
      const annotations = await pdfAnnotationService.listAnnotations(
        req.params.id,
        req.user._id,
        req.user.role,
        {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
          pageNumber,
        }
      );
      return res.json(success('PDF annotations retrieved', annotations));
    } catch (error) {
      next(error);
    }
  }

  async createAnnotation(req, res, next) {
    try {
      const result = await pdfAnnotationService.createAnnotation(
        req.params.id,
        req.user._id,
        req.user.role,
        req.body,
        {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
          authorName: req.user.name || req.user.email || 'User',
        }
      );
      return res.status(201).json(success('PDF annotation saved', result));
    } catch (error) {
      next(error);
    }
  }

  async updateAnnotation(req, res, next) {
    try {
      const annotation = await pdfAnnotationService.updateAnnotation(
        req.params.id,
        req.params.annotationId,
        req.user._id,
        req.user.role,
        req.body,
        {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        }
      );
      return res.json(success('PDF annotation updated', annotation));
    } catch (error) {
      next(error);
    }
  }

  async deleteAnnotation(req, res, next) {
    try {
      const result = await pdfAnnotationService.deleteAnnotation(
        req.params.id,
        req.params.annotationId,
        req.user._id,
        req.user.role,
        {
          workspaceContext: req.workspaceContext,
          workspaceId: req.workspaceId,
        }
      );
      return res.json(success('PDF annotation deleted', result));
    } catch (error) {
      next(error);
    }
  }
}

export default new StudioController();
