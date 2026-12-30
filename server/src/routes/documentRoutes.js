import express from 'express';
import documentController from '../controllers/documentController.js';
import { uploadSingle } from '../middleware/uploadMiddleware.js';
import { validate } from '../middleware/validationMiddleware.js';
import { aiLimiter } from '../middleware/rateLimitMiddleware.js';
import {
  objectIdParamSchema,
  documentListQuerySchema,
  updateDocumentSchema,
  summarizeDocumentSchema
} from '../utils/validators.js';

const router = express.Router();

router.post('/', aiLimiter, uploadSingle, documentController.uploadDocument);
router.get('/', validate(documentListQuerySchema, 'query'), documentController.getDocuments);
router.get('/stats', documentController.getDocumentStats);
router.get('/:id', validate(objectIdParamSchema, 'params'), documentController.getDocumentById);
router.put('/:id', validate(objectIdParamSchema, 'params'), validate(updateDocumentSchema), documentController.updateDocument);
router.delete('/:id', validate(objectIdParamSchema, 'params'), documentController.deleteDocument);
router.get('/:id/download', validate(objectIdParamSchema, 'params'), documentController.downloadDocument);
router.get('/:id/view', validate(objectIdParamSchema, 'params'), documentController.viewDocument);
router.get('/:id/status', validate(objectIdParamSchema, 'params'), documentController.getDocumentStatus);
router.post('/:id/summarize', validate(objectIdParamSchema, 'params'), validate(summarizeDocumentSchema), aiLimiter, documentController.summarizeDocument);
router.post('/:id/reprocess', validate(objectIdParamSchema, 'params'), aiLimiter, documentController.reprocessDocument);

export default router;
