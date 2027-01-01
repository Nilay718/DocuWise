import express from 'express';
import {
  register,
  login,
  refreshToken,
  getMe,
  logout,
  forgotPassword,
  resetPassword,
  requestVerification,
  verifyEmail,
} from '../controllers/authController.js';
import { validate } from '../middleware/validationMiddleware.js';
import { authMiddleware, optionalAuthMiddleware } from '../middleware/authMiddleware.js';
import { authLimiter } from '../middleware/rateLimitMiddleware.js';
import { authSchemas } from '../utils/validators.js';

const router = express.Router();

router.post('/register', authLimiter, validate(authSchemas.register), register);
router.post('/login', authLimiter, validate(authSchemas.login), login);
router.post('/refresh', authLimiter, validate(authSchemas.refreshToken), refreshToken);
router.post('/logout', authMiddleware, validate(authSchemas.logout), logout);
router.get('/me', authMiddleware, getMe);
router.post('/forgot-password', authLimiter, validate(authSchemas.forgotPassword), forgotPassword);
router.post('/reset-password', authLimiter, validate(authSchemas.resetPassword), resetPassword);
router.post('/request-verification', authLimiter, optionalAuthMiddleware, validate(authSchemas.requestVerification), requestVerification);
router.post('/verify-email', authLimiter, validate(authSchemas.verifyEmail), verifyEmail);

export default router;
