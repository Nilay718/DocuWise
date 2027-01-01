import express from 'express';
import collectionController from '../controllers/collectionController.js';
import { validate } from '../middleware/validationMiddleware.js';
import {
  objectIdParamSchema,
  createCollectionSchema,
  updateCollectionSchema,
} from '../utils/validators.js';

const router = express.Router();

router.get('/', collectionController.listCollections);
router.post('/', validate(createCollectionSchema), collectionController.createCollection);
router.patch('/:id', validate(objectIdParamSchema, 'params'), validate(updateCollectionSchema), collectionController.updateCollection);
router.delete('/:id', validate(objectIdParamSchema, 'params'), collectionController.deleteCollection);

export default router;
