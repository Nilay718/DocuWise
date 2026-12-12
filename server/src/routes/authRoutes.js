import express from 'express';
import { register, login, refreshToken, getMe, logout } from '../controllers/authController.js';
import { validate } from '../middleware/validationMiddleware.js';
import { authMiddleware } from '../middleware/authMiddleware.js';
import { authLimiter } from '../middleware/rateLimitMiddleware.js';
import { authSchemas } from '../utils/validators.js';

const router = express.Router();

router.post('/register', authLimiter, validate(authSchemas.register), register);
router.post('/login', authLimiter, validate(authSchemas.login), login);
router.post('/refresh', validate(authSchemas.refreshToken), refreshToken);
router.post('/logout', authMiddleware, logout);
router.get('/me', authMiddleware, getMe);

export default router;
