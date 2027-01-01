import express from 'express';
import chatController from '../controllers/chatController.js';
import { validate } from '../middleware/validationMiddleware.js';
import { aiLimiter } from '../middleware/rateLimitMiddleware.js';
import {
  objectIdParamSchema,
  createChatSessionSchema,
  updateChatSessionSchema,
  chatMessageSchema
} from '../utils/validators.js';

const router = express.Router();

router.post('/sessions', validate(createChatSessionSchema), chatController.createSession);
router.get('/sessions', chatController.listSessions);
router.get('/sessions/:id', validate(objectIdParamSchema, 'params'), chatController.getSession);
router.patch('/sessions/:id', validate(objectIdParamSchema, 'params'), validate(updateChatSessionSchema), chatController.updateSession);
router.delete('/sessions/:id', validate(objectIdParamSchema, 'params'), chatController.deleteSession);
router.post('/sessions/:id/messages', validate(objectIdParamSchema, 'params'), validate(chatMessageSchema), aiLimiter, chatController.sendMessage);

export default router;
