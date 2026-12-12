import express from 'express';
import notificationController from '../controllers/notificationController.js';
import { validate } from '../middleware/validationMiddleware.js';
import { objectIdParamSchema } from '../utils/validators.js';

const router = express.Router();

router.get('/', notificationController.getNotifications);
router.patch('/read-all', notificationController.markAllAsRead);
router.patch('/:id/read', validate(objectIdParamSchema, 'params'), notificationController.markAsRead);
router.delete('/read', notificationController.deleteReadNotifications);
router.delete('/all', notificationController.deleteAllNotifications);
router.delete('/:id', validate(objectIdParamSchema, 'params'), notificationController.deleteNotification);

export default router;
