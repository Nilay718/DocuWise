import express from 'express';
import tagController from '../controllers/tagController.js';
import { validate } from '../middleware/validationMiddleware.js';
import {
  objectIdParamSchema,
  createTagSchema,
  updateTagSchema,
} from '../utils/validators.js';

const router = express.Router();

router.get('/', tagController.listTags);
router.post('/', validate(createTagSchema), tagController.createTag);
router.patch('/:id', validate(objectIdParamSchema, 'params'), validate(updateTagSchema), tagController.updateTag);
router.delete('/:id', validate(objectIdParamSchema, 'params'), tagController.deleteTag);

export default router;
