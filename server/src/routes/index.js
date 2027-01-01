import express from 'express';
import authRoutes from './authRoutes.js';
import webhookRoutes from './webhookRoutes.js';
import userRoutes from './userRoutes.js';
import documentRoutes from './documentRoutes.js';
import searchRoutes from './searchRoutes.js';
import chatRoutes from './chatRoutes.js';
import adminRoutes from './adminRoutes.js';
import feedbackRoutes from './feedbackRoutes.js';
import notificationRoutes from './notificationRoutes.js';
import workspaceRoutes from './workspaceRoutes.js';
import collectionRoutes from './collectionRoutes.js';
import tagRoutes from './tagRoutes.js';
import savedSearchRoutes from './savedSearchRoutes.js';
import { authMiddleware } from '../middleware/authMiddleware.js';
import { authorize } from '../middleware/roleMiddleware.js';

const router = express.Router();

router.use('/auth', authRoutes);
router.use('/webhooks', webhookRoutes);
router.use('/users', authMiddleware, userRoutes);
router.use('/workspaces', authMiddleware, workspaceRoutes);
router.use('/collections', authMiddleware, collectionRoutes);
router.use('/tags', authMiddleware, tagRoutes);
router.use('/saved-searches', authMiddleware, savedSearchRoutes);
router.use('/documents', authMiddleware, documentRoutes);
router.use('/search', authMiddleware, searchRoutes);
router.use('/chat', authMiddleware, chatRoutes);
router.use('/feedback', authMiddleware, feedbackRoutes);
router.use('/notifications', authMiddleware, notificationRoutes);
router.use('/admin', authMiddleware, authorize('admin'), adminRoutes);

export default router;
