import documentService from '../services/documentService.js';
import aiServiceClient from '../services/aiServiceClient.js';
import notificationService from '../services/notificationService.js';
import fs from 'fs';
import path from 'path';
import ApiError from '../utils/ApiError.js';
import { success, errorResponse } from '../utils/responseHelper.js';
import logger from '../utils/logger.js';
import ingestionTracker from '../utils/ingestionTracker.js';

const scheduleIngestionJob = ({
  documentId,
  ownerIdStr,
  recipientId,
  userId,
  role,
  fallbackTitle,
  isReprocess = false,
  reprocessRunId = null,
}) => {
  const docIdStr = String(documentId);
  const successEventKey = isReprocess
    ? `doc_reprocessed_${docIdStr}_${reprocessRunId}`
    : `doc_processed_${docIdStr}`;
  const failureEventKey = isReprocess
    ? `doc_reprocess_failed_${docIdStr}_${reprocessRunId}`
    : `doc_failed_${docIdStr}`;

  setImmediate(() => {
    ingestionTracker.track(ownerIdStr, async () => {
      try {
        if (ingestionTracker.isOwnerBlocked(ownerIdStr)) return;
        await documentService.updateDocumentStatus(docIdStr, 'processing', 'extracting');
        if (ingestionTracker.isOwnerBlocked(ownerIdStr)) return;

        const targetDoc = await documentService.getDocumentById(docIdStr, userId, role);
        const docTitle = targetDoc.title || targetDoc.originalFilename || fallbackTitle;
        const result = await aiServiceClient.processDocument({
          document_id: targetDoc._id.toString(),
          file_path: path.resolve(targetDoc.filePath),
          file_type: targetDoc.fileType,
          original_filename: targetDoc.originalFilename,
          owner_id: (targetDoc.owner._id || targetDoc.owner).toString(),
        });

        if (ingestionTracker.isOwnerBlocked(ownerIdStr)) {
          logger.info(`Ignored ingestion result for deleting/deleted owner ${ownerIdStr} (doc ${docIdStr})`);
          return;
        }

        if (result.success) {
          await documentService.updateDocumentStatus(targetDoc._id, 'processed', 'completed', {
            extractedText: result.extracted_text,
            pageCount: result.page_count,
            chunkCount: result.chunk_count,
            isOcrProcessed: result.is_ocr || false,
            metadata: result.metadata || {},
            predictedCategory: result.predicted_category,
            classificationConfidence: result.classification_confidence,
            processingError: null,
            processedAt: new Date(),
          });
          logger.info(`Document ${targetDoc._id} ${isReprocess ? 'reprocessed' : 'processed'} successfully`);

          if (!ingestionTracker.isOwnerBlocked(ownerIdStr)) {
            notificationService.createNotification({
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
            }).catch(() => { });
          }
        } else {
          const errMsg = result.error || (isReprocess ? 'Unknown reprocessing error' : 'Unknown processing error');
          await documentService.updateDocumentStatus(targetDoc._id, 'failed', 'failed', {
            processingError: errMsg,
          });
          logger.error(`Document ${targetDoc._id} ${isReprocess ? 'reprocessing' : 'processing'} failed: ${errMsg}`);

          if (!ingestionTracker.isOwnerBlocked(ownerIdStr)) {
            notificationService.createNotification({
              recipient: targetDoc.owner._id || targetDoc.owner,
              type: 'document_failed',
              title: isReprocess ? 'Reprocessing Failed' : 'Processing Failed',
              message: isReprocess
                ? `Failed to reprocess "${docTitle}": ${errMsg}`
                : `Failed to process "${docTitle}".`,
              link: `/documents/${targetDoc._id}`,
              referenceId: targetDoc._id,
              referenceType: 'document',
              eventKey: failureEventKey,
            }).catch(() => { });
          }
        }
      } catch (err) {
        if (err?.statusCode === 404 || ingestionTracker.isOwnerBlocked(ownerIdStr)) {
          logger.info(`Skipped status update for deleted document ${docIdStr}`);
          return;
        }
        logger.error(`Document ${docIdStr} ${isReprocess ? 'reprocessing' : 'processing'} error: ${err.message}`);
        await documentService.updateDocumentStatus(docIdStr, 'failed', 'failed', {
          processingError: err.message,
        }).catch(() => { });

        if (!ingestionTracker.isOwnerBlocked(ownerIdStr)) {
          notificationService.createNotification({
            recipient: recipientId,
            type: 'document_failed',
            title: isReprocess ? 'Reprocessing Failed' : 'Processing Failed',
            message: `${isReprocess ? 'Failed to reprocess' : 'Failed to process'} "${fallbackTitle}": ${err.message}`,
            link: `/documents/${docIdStr}`,
            referenceId: docIdStr,
            referenceType: 'document',
            eventKey: failureEventKey,
          }).catch(() => { });
        }
      } finally {
        ingestionTracker.finishDocument(docIdStr);
      }
    });
  });
};

class DocumentController {
  async uploadDocument(req, res, next) {
    try {
      if (!req.file) {
        return res.status(400).json(errorResponse('No file uploaded'));
      }
      let doc;
      try {
        doc = await documentService.createDocument(req.file, req.user._id);
      } catch (createErr) {
        if (req.file.path) {
          try {
            await fs.promises.unlink(req.file.path);
          } catch (unlinkErr) {
            if (unlinkErr?.code !== 'ENOENT') {
              logger.warn(`Failed to clean up orphan upload ${req.file.path}: ${unlinkErr.message}`);
            }
          }
        }
        throw createErr;
      }

      // Trigger async AI processing (don't await — fire and forget)
      const ownerIdStr = (doc.owner._id || doc.owner).toString();
      const docIdStr = doc._id.toString();
      ingestionTracker.tryBeginDocument(docIdStr);
      scheduleIngestionJob({
        documentId: docIdStr,
        ownerIdStr,
        recipientId: doc.owner._id || doc.owner,
        userId: req.user._id,
        role: req.user.role,
        fallbackTitle: doc.title || doc.originalFilename,
        isReprocess: false,
      });

      return res.status(201).json(success('Document uploaded. Processing started.', doc));
    } catch (error) { next(error); }
  }

  async getDocuments(req, res, next) {
    try {
      const result = await documentService.getDocuments(req.user._id, req.user.role, req.query);
      return res.json(success('Documents retrieved', result.documents, {
        total: result.total, page: result.page, limit: result.limit, totalPages: result.totalPages
      }));
    } catch (error) { next(error); }
  }

  async getDocumentById(req, res, next) {
    try {
      const doc = await documentService.getDocumentById(req.params.id, req.user._id, req.user.role);
      return res.json(success('Document retrieved', doc));
    } catch (error) { next(error); }
  }

  async updateDocument(req, res, next) {
    try {
      const doc = await documentService.updateDocument(req.params.id, req.user._id, req.user.role, req.body);
      return res.json(success('Document updated', doc));
    } catch (error) { next(error); }
  }

  async deleteDocument(req, res, next) {
    try {
      await documentService.deleteDocument(req.params.id, req.user._id, req.user.role);
      return res.json(success('Document deleted'));
    } catch (error) { next(error); }
  }

  async downloadDocument(req, res, next) {
    try {
      const doc = await documentService.getDocumentFile(req.params.id, req.user._id, req.user.role);
      const absolutePath = path.resolve(doc.filePath);
      res.setHeader('Content-Type', doc.mimeType || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${doc.originalFilename}"`);
      const { createReadStream } = await import('fs');
      const fileStream = createReadStream(absolutePath);
      fileStream.on('error', (err) => {
        if (!res.headersSent) {
          res.status(404).json({ success: false, message: 'File not found on disk' });
        }
      });
      fileStream.pipe(res);
    } catch (error) { next(error); }
  }

  async viewDocument(req, res, next) {
    try {
      const doc = await documentService.getDocumentFile(req.params.id, req.user._id, req.user.role);
      const absolutePath = path.resolve(doc.filePath);
      const { existsSync, createReadStream } = await import('fs');
      if (!existsSync(absolutePath)) {
        return res.status(404).json({ success: false, message: 'File not found on disk', errorCode: 'FILE_NOT_FOUND' });
      }

      const safeMimeTypes = {
        pdf: 'application/pdf',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        png: 'image/png',
        txt: 'text/plain; charset=utf-8',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      };

      const contentType = safeMimeTypes[doc.fileType] || doc.mimeType || 'application/octet-stream';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(doc.originalFilename)}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');

      const fileStream = createReadStream(absolutePath);
      fileStream.on('error', (err) => {
        if (!res.headersSent) {
          res.status(404).json({ success: false, message: 'File not found on disk', errorCode: 'FILE_NOT_FOUND' });
        }
      });
      fileStream.pipe(res);
    } catch (error) { next(error); }
  }

  async getDocumentStatus(req, res, next) {
    try {
      const doc = await documentService.getDocumentById(req.params.id, req.user._id, req.user.role);
      return res.json(success('Status retrieved', {
        status: doc.status,
        aiStatus: doc.aiStatus,
        processingError: doc.processingError,
        processedAt: doc.processedAt,
      }));
    } catch (error) { next(error); }
  }

  async summarizeDocument(req, res, next) {
    try {
      const doc = await documentService.getDocumentById(req.params.id, req.user._id, req.user.role);
      if (!doc.extractedText) {
        return res.status(400).json({ success: false, message: 'Document has not been processed yet' });
      }
      const result = await aiServiceClient.summarize({
        document_id: doc._id.toString(),
        text: doc.extractedText,
        max_length: req.body?.max_length || 500,
        title: doc.metadata?.extracted_title || doc.originalFilename,
        ocr_confidence: doc.metadata?.ocr_confidence,
        ocr_quality_warning: doc.metadata?.ocr_quality_warning || false,
      });
      return res.json(success('Summary generated', result));
    } catch (error) { next(error); }
  }

  async reprocessDocument(req, res, next) {
    let lockAcquired = false;
    const docIdStr = String(req.params.id);
    try {
      // Verify ownership first
      const existingDoc = await documentService.getDocumentById(docIdStr, req.user._id, req.user.role);
      if (!ingestionTracker.tryBeginDocument(docIdStr)) {
        throw new ApiError(409, 'Document is already being processed', 'DOCUMENT_PROCESSING_IN_PROGRESS');
      }
      lockAcquired = true;

      const doc = await documentService.updateDocumentStatus(docIdStr, 'uploaded', 'pending', {
        processingError: null,
      });
      const reprocessRunId = Date.now();
      const recipientId = existingDoc.owner?._id || existingDoc.owner || req.user._id;
      const displayName = existingDoc.title || existingDoc.originalFilename;
      const recipientIdStr = (recipientId?._id || recipientId).toString();

      scheduleIngestionJob({
        documentId: docIdStr,
        ownerIdStr: recipientIdStr,
        recipientId,
        userId: req.user._id,
        role: req.user.role,
        fallbackTitle: displayName,
        isReprocess: true,
        reprocessRunId,
      });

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
      const stats = await documentService.getDocumentStats(req.user._id, req.user.role);
      return res.json(success('Stats retrieved', stats));
    } catch (error) { next(error); }
  }
}

export default new DocumentController();
