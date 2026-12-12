import express from 'express';
import authRoutes from './authRoutes.js';
import userRoutes from './userRoutes.js';
import documentRoutes from './documentRoutes.js';
import searchRoutes from './searchRoutes.js';
import chatRoutes from './chatRoutes.js';
import adminRoutes from './adminRoutes.js';
import feedbackRoutes from './feedbackRoutes.js';
import notificationRoutes from './notificationRoutes.js';
import { authMiddleware } from '../middleware/authMiddleware.js';
import { authorize } from '../middleware/roleMiddleware.js';

const router = express.Router();

router.use('/auth', authRoutes);
router.use('/users', authMiddleware, userRoutes);
router.use('/documents', authMiddleware, documentRoutes);
router.use('/search', authMiddleware, searchRoutes);
router.use('/chat', authMiddleware, chatRoutes);
router.use('/feedback', authMiddleware, feedbackRoutes);
router.use('/notifications', authMiddleware, notificationRoutes);
router.use('/admin', authMiddleware, authorize('admin'), adminRoutes);

export default router;
