import express from 'express';
import documentController from '../controllers/documentController.js';
import studioController from '../controllers/studioController.js';
import { uploadSingle } from '../middleware/uploadMiddleware.js';
import { validate } from '../middleware/validationMiddleware.js';
import { aiLimiter } from '../middleware/rateLimitMiddleware.js';
import {
  objectIdParamSchema,
  documentListQuerySchema,
  updateDocumentSchema,
  summarizeDocumentSchema,
  bulkMoveDocumentsSchema,
  bulkTagDocumentsSchema,
  createStudioDocumentSchema,
  saveRevisionSchema,
  restoreRevisionSchema,
  revisionParamSchema,
  exportDocumentQuerySchema,
  writingAssistSchema,
  createPdfAnnotationSchema,
  updatePdfAnnotationSchema,
  annotationParamSchema,
} from '../utils/validators.js';

const router = express.Router();

router.post('/', aiLimiter, uploadSingle, documentController.uploadDocument);
router.get('/', validate(documentListQuerySchema, 'query'), documentController.getDocuments);
router.get('/stats', documentController.getDocumentStats);
router.post('/studio', validate(createStudioDocumentSchema), studioController.createBlankDocument);
router.post('/studio/writing-assist', validate(writingAssistSchema), aiLimiter, studioController.writingAssist);
router.post('/bulk/move', validate(bulkMoveDocumentsSchema), documentController.bulkMoveDocuments);
router.post('/bulk/tags', validate(bulkTagDocumentsSchema), documentController.bulkTagDocuments);
router.get('/:id', validate(objectIdParamSchema, 'params'), documentController.getDocumentById);
router.put('/:id', validate(objectIdParamSchema, 'params'), validate(updateDocumentSchema), documentController.updateDocument);
router.delete('/:id', validate(objectIdParamSchema, 'params'), documentController.deleteDocument);
router.get('/:id/download', validate(objectIdParamSchema, 'params'), documentController.downloadDocument);
router.get('/:id/view', validate(objectIdParamSchema, 'params'), documentController.viewDocument);
router.get('/:id/status', validate(objectIdParamSchema, 'params'), documentController.getDocumentStatus);
router.get('/:id/summary', validate(objectIdParamSchema, 'params'), documentController.getDocumentSummary);
router.post('/:id/summarize', validate(objectIdParamSchema, 'params'), validate(summarizeDocumentSchema), aiLimiter, documentController.summarizeDocument);
router.post('/:id/reprocess', validate(objectIdParamSchema, 'params'), aiLimiter, documentController.reprocessDocument);
router.get('/:id/editor', validate(objectIdParamSchema, 'params'), studioController.openForEditing);
router.post('/:id/revisions', validate(objectIdParamSchema, 'params'), validate(saveRevisionSchema), studioController.saveRevision);
router.get('/:id/revisions', validate(objectIdParamSchema, 'params'), studioController.listRevisions);
router.get('/:id/revisions/:revisionNumber', validate(revisionParamSchema, 'params'), studioController.getRevision);
router.post('/:id/revisions/:revisionNumber/restore', validate(revisionParamSchema, 'params'), validate(restoreRevisionSchema), studioController.restoreRevision);
router.post('/:id/revisions/:revisionNumber/retry-index', validate(revisionParamSchema, 'params'), aiLimiter, studioController.retryRevisionIndexing);
router.get('/:id/export', validate(objectIdParamSchema, 'params'), validate(exportDocumentQuerySchema, 'query'), studioController.exportDocument);
router.get('/:id/annotations', validate(objectIdParamSchema, 'params'), studioController.listAnnotations);
router.post('/:id/annotations', validate(objectIdParamSchema, 'params'), validate(createPdfAnnotationSchema), studioController.createAnnotation);
router.patch('/:id/annotations/:annotationId', validate(annotationParamSchema, 'params'), validate(updatePdfAnnotationSchema), studioController.updateAnnotation);
router.delete('/:id/annotations/:annotationId', validate(annotationParamSchema, 'params'), studioController.deleteAnnotation);

export default router;
