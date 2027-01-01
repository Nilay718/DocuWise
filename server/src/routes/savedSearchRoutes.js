import express from 'express';
import savedSearchController from '../controllers/savedSearchController.js';
import { validate } from '../middleware/validationMiddleware.js';
import {
  objectIdParamSchema,
  createSavedSearchSchema,
  updateSavedSearchSchema,
} from '../utils/validators.js';

const router = express.Router();

router.get('/', savedSearchController.listSavedSearches);
router.post('/', validate(createSavedSearchSchema), savedSearchController.createSavedSearch);
router.patch('/:id', validate(objectIdParamSchema, 'params'), validate(updateSavedSearchSchema), savedSearchController.updateSavedSearch);
router.delete('/:id', validate(objectIdParamSchema, 'params'), savedSearchController.deleteSavedSearch);

export default router;
