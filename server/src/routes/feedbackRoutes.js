import express from 'express';
import feedbackController from '../controllers/feedbackController.js';
import { validate } from '../middleware/validationMiddleware.js';
import { createFeedbackSchema } from '../utils/validators.js';

const router = express.Router();

router.post('/', validate(createFeedbackSchema), feedbackController.createFeedback);
router.get('/my', feedbackController.getMyFeedback);

export default router;
