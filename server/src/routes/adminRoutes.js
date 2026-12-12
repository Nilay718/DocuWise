import express from 'express';
import adminController from '../controllers/adminController.js';
import { validate } from '../middleware/validationMiddleware.js';
import {
  updateUserSchema,
  updateFeedbackAdminSchema,
  objectIdParamSchema,
  bulkDeleteUsersSchema
} from '../utils/validators.js';

const router = express.Router();

router.get('/stats', adminController.getStats);
router.get('/users', adminController.getUsers);
router.put('/users/:id', validate(objectIdParamSchema, 'params'), validate(updateUserSchema), adminController.updateUser);
router.post('/users/bulk-delete', validate(bulkDeleteUsersSchema), adminController.bulkDeleteUsers);
router.delete('/users/:id', validate(objectIdParamSchema, 'params'), adminController.deleteUser);
router.get('/feedback', adminController.getFeedback);
router.patch('/feedback/:id', validate(objectIdParamSchema, 'params'), validate(updateFeedbackAdminSchema), adminController.updateFeedback);

export default router;
