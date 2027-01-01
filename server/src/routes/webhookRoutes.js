import express from 'express';
import { handleResendWebhook } from '../controllers/emailWebhookController.js';

const router = express.Router();

router.post('/email/resend', handleResendWebhook);

export default router;
