import crypto from 'crypto';
import mongoose from 'mongoose';
import config from '../config/index.js';
import ChatMessage from '../models/ChatMessage.js';
import ChatSession from '../models/ChatSession.js';
import Document from '../models/Document.js';
import DocumentRevision from '../models/DocumentRevision.js';
import PdfAnnotation from '../models/PdfAnnotation.js';
import Feedback from '../models/Feedback.js';
import Notification from '../models/Notification.js';
import User from '../models/User.js';
import Workspace from '../models/Workspace.js';
import WorkspaceMember from '../models/WorkspaceMember.js';
import Collection from '../models/Collection.js';
import Tag from '../models/Tag.js';
import SavedSearch from '../models/SavedSearch.js';
import ApiError from '../utils/ApiError.js';
import {
  isTransientHttpError,
  withRetry,
} from '../utils/deletionHelpers.js';
import { cancelOwnerJobs, markOwnerBlocked } from '../queues/documentIngestionQueue.js';
import ingestionTracker from '../utils/ingestionTracker.js';
import logger from '../utils/logger.js';
import aiServiceClient from './aiServiceClient.js';
import storageService from './storageService.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class AdminService {
  constructor() {
    this._deleteLockQueue = Promise.resolve();
  }

  async _withRetry(fn, options = {}) {
    return withRetry(fn, options);
  }

  async _withAdminDeleteLock(fn) {
    let releaseQueue;
    const prevQueue = this._deleteLockQueue;
    this._deleteLockQueue = new Promise((resolve) => {
      releaseQueue = resolve;
    });

    await prevQueue;
    const leaseToken = crypto.randomUUID();
    const lockCollection = mongoose.connection?.db?.collection('admin_deletion_locks');
    let leaseAcquired = false;

    try {
      if (lockCollection) {
        for (let attempt = 0; attempt < 100; attempt++) {
          const now = new Date();
          const expiresAt = new Date(now.getTime() + 30000);
          try {
            const doc = await lockCollection.findOneAndUpdate(
              {
                _id: 'admin_delete_guard',
                $or: [{ ownerToken: null }, { expiresAt: { $lte: now } }],
              },
              {
                $set: { ownerToken: leaseToken, expiresAt },
              },
              { upsert: true, returnDocument: 'after' }
            );
            const resolved = doc?.value ?? doc;
            if (resolved?.ownerToken === leaseToken) {
              leaseAcquired = true;
              break;
            }
          } catch (err) {
            if (err?.code !== 11000) {
              throw err;
            }
          }
          await sleep(50);
        }
        if (!leaseAcquired) {
          throw new ApiError(503, 'Could not acquire deletion lock; please retry', 'DELETION_LOCK_TIMEOUT');
        }
      }

      return await fn();
    } finally {
      if (leaseAcquired && lockCollection) {
        try {
          await lockCollection.updateOne(
            { _id: 'admin_delete_guard', ownerToken: leaseToken },
            { $set: { ownerToken: null, expiresAt: new Date(0) } }
          );
        } catch (err) {
          logger.warn(`Failed to release admin deletion lock: ${err.message}`);
        }
      }
      releaseQueue();
    }
  }

  async _deleteUploadedFile(doc, uploadDirOverride = null, storageOverride = null) {
    const activeStorage = storageOverride || storageService;
    return activeStorage.deleteDocumentFile(doc, { uploadDir: uploadDirOverride });
  }

  async getStats() {
    const totalUsers = await User.countDocuments();
    const totalDocuments = await Document.countDocuments();
    const processedDocuments = await Document.countDocuments({ status: { $in: ['processed', 'completed'] } });
    const failedDocuments = await Document.countDocuments({ status: 'failed' });
    const pendingDocuments = await Document.countDocuments({ status: { $in: ['uploaded', 'pending', 'processing'] } });

    const byTypeAgg = await Document.aggregate([
      { $group: { _id: '$fileType', count: { $sum: 1 } } }
    ]);
    const byFileType = {};
    byTypeAgg.forEach(t => { byFileType[t._id] = t.count; });

    const categories = await Document.aggregate([
      { $match: { predictedCategory: { $ne: null } } },
      { $group: { _id: '$predictedCategory', count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]);

    return {
      totalUsers,
      totalDocuments,
      processedDocuments,
      failedDocuments,
      pendingDocuments,
      byFileType,
      categories
    };
  }

  async getUsers(query = {}) {
    const filter = {};
    const search = query.search || query.q;
    if (search && typeof search === 'string' && search.trim()) {
      const sanitized = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { name: { $regex: sanitized, $options: 'i' } },
        { email: { $regex: sanitized, $options: 'i' } }
      ];
    }
    return await User.find(filter).select('-passwordHash').sort({ createdAt: -1 });
  }

  async updateUser(userId, updates = {}, requestingUser = null) {
    if (requestingUser && requestingUser._id && userId.toString() === requestingUser._id.toString()) {
      if (updates.role !== undefined && updates.role !== 'admin') {
        throw new ApiError(400, 'Administrators cannot demote their own account', 'SELF_DEMOTION_FORBIDDEN');
      }
      if (updates.isActive === false) {
        throw new ApiError(400, 'Administrators cannot deactivate their own account', 'SELF_DEACTIVATION_FORBIDDEN');
      }
    }

    const allowedUpdates = {};
    if (updates.role !== undefined) allowedUpdates.role = updates.role;
    if (updates.isActive !== undefined) allowedUpdates.isActive = updates.isActive;

    const user = await User.findByIdAndUpdate(userId, allowedUpdates, { new: true }).select('-passwordHash');
    if (!user) {
      throw new ApiError(404, 'User not found', 'USER_NOT_FOUND');
    }
    return user;
  }

  async deactivateUser(userId, requestingUser = null) {
    if (requestingUser && requestingUser._id && userId.toString() === requestingUser._id.toString()) {
      throw new ApiError(400, 'Administrators cannot deactivate their own account', 'SELF_DEACTIVATION_FORBIDDEN');
    }

    const user = await User.findByIdAndUpdate(userId, { isActive: false }, { new: true }).select('-passwordHash');
    if (!user) {
      throw new ApiError(404, 'User not found', 'USER_NOT_FOUND');
    }
    return user;
  }

  async _permanentlyDeleteSingleUserLocked(rawUserId, requestingUser = null, options = {}) {
    const userId = typeof rawUserId === 'string' ? rawUserId.trim() : String(rawUserId || '');
    if (!mongoose.Types.ObjectId.isValid(userId)) {
      throw new ApiError(400, 'Invalid user ID format', 'INVALID_USER_ID');
    }

    if (requestingUser && requestingUser._id && userId === requestingUser._id.toString()) {
      throw new ApiError(400, 'Administrators cannot delete their own account', 'SELF_DELETION_FORBIDDEN');
    }

    const targetUser = await User.findById(userId).select('-passwordHash');
    if (!targetUser) {
      throw new ApiError(404, 'User not found', 'USER_NOT_FOUND');
    }

    if (targetUser.role === 'admin' && targetUser.isActive !== false) {
      const otherActiveAdmins = await User.countDocuments({
        _id: { $ne: targetUser._id },
        role: 'admin',
        isActive: true,
      });
      if (otherActiveAdmins < 1) {
        throw new ApiError(400, 'Cannot delete the last active admin account', 'LAST_ADMIN_PROTECTED');
      }
    }

    const aiClient = options.aiClient || aiServiceClient;
    const tracker = options.ingestionTracker || ingestionTracker;
    const uploadDir = options.uploadDir || null;
    const retryBaseDelayMs = Number.isFinite(options.retryBaseDelayMs) ? options.retryBaseDelayMs : 150;
    const ingestionWaitTimeoutMs = Number.isFinite(options.ingestionWaitTimeoutMs) ? options.ingestionWaitTimeoutMs : 15000;
    const targetUserIdStr = targetUser._id.toString();
    const useQueueCoordination = Boolean(options.cancelOwnerJobs) || config.ingestion.queueDriver === 'bullmq';

    // Prevent any new/deferred ingestion workers for this user and drain active local ones first.
    tracker.markOwnerBlocked(targetUserIdStr);
    if (useQueueCoordination) {
      const markBlockedFn = options.markOwnerBlocked || markOwnerBlocked;
      try {
        await markBlockedFn(targetUserIdStr, options.queueOptions || {});
      } catch (err) {
        const apiErr = new ApiError(
          503,
          `User deletion deferred because queue coordination failed: ${err.message}`,
          'QUEUE_UNAVAILABLE'
        );
        apiErr.cleanupReport = {
          userId: targetUserIdStr,
          email: targetUser.email,
          recoverable: true,
          userRecordPreserved: true,
          completedSteps: [],
          failedSteps: [{ step: 'queue_owner_block', message: err.message }],
        };
        throw apiErr;
      }
    }

    const localIngestionDrained = await tracker.waitForOwnerIdle(targetUserIdStr, ingestionWaitTimeoutMs);
    if (!localIngestionDrained) {
      const apiErr = new ApiError(
        503,
        'User deletion deferred because document ingestion is still finishing; please retry',
        'INGESTION_IN_PROGRESS'
      );
      apiErr.cleanupReport = {
        userId: targetUserIdStr,
        email: targetUser.email,
        recoverable: true,
        userRecordPreserved: true,
        completedSteps: [],
        failedSteps: [{ step: 'ingestion_drain', message: 'Timed out waiting for active ingestion workers' }],
      };
      throw apiErr;
    }

    const docs = await Document.find({ owner: targetUser._id }).select(
      '_id filePath storedFilename originalFilename storageProvider storageKey storageBucket'
    );
    const docIds = docs.map((d) => d._id.toString());

    if (useQueueCoordination) {
      const cancelOwnerFn = options.cancelOwnerJobs || cancelOwnerJobs;
      let queueCancelRes;
      try {
        queueCancelRes = await cancelOwnerFn(targetUserIdStr, docIds, {
          waitForActiveMs: ingestionWaitTimeoutMs,
          ...(options.queueOptions || {}),
        });
      } catch (err) {
        const apiErr = new ApiError(
          503,
          `User deletion deferred because queue job cancellation failed: ${err.message}`,
          'QUEUE_UNAVAILABLE'
        );
        apiErr.cleanupReport = {
          userId: targetUserIdStr,
          email: targetUser.email,
          recoverable: true,
          userRecordPreserved: true,
          completedSteps: [],
          failedSteps: [{ step: 'queue_job_cancel', message: err.message }],
        };
        throw apiErr;
      }

      if (queueCancelRes?.pendingActiveIds?.length > 0) {
        const apiErr = new ApiError(
          503,
          'User deletion deferred because queued document ingestion is still finishing; please retry',
          'INGESTION_IN_PROGRESS'
        );
        apiErr.cleanupReport = {
          userId: targetUserIdStr,
          email: targetUser.email,
          recoverable: true,
          userRecordPreserved: true,
          completedSteps: [],
          failedSteps: [{
            step: 'queue_ingestion_drain',
            message: `Timed out waiting for ${queueCancelRes.pendingActiveIds.length} active BullMQ job(s)`,
            pendingDocumentIds: queueCancelRes.pendingActiveIds,
          }],
        };
        throw apiErr;
      }
    }
    const sessions = await ChatSession.find({ user: targetUser._id }).select('_id');
    const sessionIds = sessions.map((s) => s._id);
    const feedbacks = await Feedback.find({ userId: targetUser._id }).select('_id');
    const feedbackIds = feedbacks.map((f) => f._id);
    const ownedWorkspaces = await Workspace.find({ owner: targetUser._id }).select('_id');
    const ownedWorkspaceIds = ownedWorkspaces.map((w) => w._id);

    const completedSteps = [];
    const failedSteps = [];
    let aiCleanupResult = null;

    // Step 1: Clean up Qdrant embeddings & BM25 entries in AI service (with bounded retries).
    try {
      aiCleanupResult = await this._withRetry(
        () => aiClient.cleanupUserData(targetUser._id.toString(), docIds, { rebuildBm25: true }),
        {
          attempts: 3,
          baseDelayMs: retryBaseDelayMs,
          shouldRetry: isTransientHttpError,
        }
      );
      completedSteps.push('ai_vectors_and_bm25');
    } catch (err) {
      const message = err?.response?.data?.error || err?.message || 'AI vector/BM25 cleanup failed';
      failedSteps.push({
        step: 'ai_vectors_and_bm25',
        message,
        pendingDocumentIds: docIds,
      });
      const apiErr = new ApiError(
        502,
        `User deletion aborted because AI index cleanup failed: ${message}`,
        'AI_CLEANUP_FAILED'
      );
      apiErr.cleanupReport = {
        userId: targetUser._id.toString(),
        email: targetUser.email,
        recoverable: true,
        userRecordPreserved: true,
        completedSteps,
        failedSteps,
      };
      logger.error(`Admin deleteUser AI cleanup failed for user ${targetUser._id}: ${message}`);
      throw apiErr;
    }

    // Step 2: Delete original, active, and revision uploaded files from configured storage (local UPLOAD_DIR or S3).
    const activeStorage = options.storageService || storageService;
    const docObjectIds = docs.map((d) => d._id);
    const allUserRevisions = docObjectIds.length > 0
      ? await DocumentRevision.find({ documentId: { $in: docObjectIds } }).lean().catch(() => [])
      : [];
    const revisionsByDocId = new Map();
    for (const rev of allUserRevisions) {
      const k = String(rev.documentId);
      if (!revisionsByDocId.has(k)) revisionsByDocId.set(k, []);
      revisionsByDocId.get(k).push(rev);
    }

    const cleanedDocObjectIds = [];
    const failedFiles = [];
    let filesDeleted = 0;

    for (const doc of docs) {
      try {
        const docRevs = revisionsByDocId.get(doc._id.toString()) || [];
        if (typeof activeStorage.deleteAllDocumentArtifacts === 'function') {
          const results = await activeStorage.deleteAllDocumentArtifacts(doc, docRevs, { uploadDir });
          filesDeleted += results.filter((r) => r?.deleted).length;
        } else {
          const res = await this._deleteUploadedFile(doc, uploadDir, activeStorage);
          if (res.deleted) filesDeleted += 1;
        }
        cleanedDocObjectIds.push(doc._id);
      } catch (err) {
        failedFiles.push({
          documentId: doc._id.toString(),
          storedFilename: doc.storedFilename || null,
          reason: err.message,
        });
      }
    }

    if (failedFiles.length > 0) {
      // Remove only Document metadata whose disk files & AI vectors are already gone so retries are idempotent.
      if (cleanedDocObjectIds.length > 0) {
        await Document.deleteMany({ _id: { $in: cleanedDocObjectIds }, owner: targetUser._id });
        completedSteps.push('partial_documents_cleaned');
      }
      failedSteps.push({
        step: 'uploaded_files',
        message: `Failed to delete ${failedFiles.length} uploaded file(s) from storage`,
        failedFiles,
      });
      const apiErr = new ApiError(
        500,
        `Partial cleanup failure: ${failedFiles.length} uploaded file(s) could not be deleted; user record preserved for retry`,
        'FILE_CLEANUP_FAILED'
      );
      apiErr.cleanupReport = {
        userId: targetUser._id.toString(),
        email: targetUser.email,
        recoverable: true,
        userRecordPreserved: true,
        completedSteps,
        failedSteps,
      };
      logger.error(`Admin deleteUser file cleanup partial failure for user ${targetUser._id}`);
      throw apiErr;
    }
    completedSteps.push('uploaded_files');

    // Step 3: Clean up owned MongoDB collections cleanly before deleting the User record.
    let msgDelRes = { deletedCount: 0 };
    let sessionDelRes = { deletedCount: 0 };
    let notifDelRes = { deletedCount: 0 };
    let orphanedAdminNotifDelRes = { deletedCount: 0 };
    let feedbackDelRes = { deletedCount: 0 };
    let docDelRes = { deletedCount: 0 };
    let wsMemberDelRes = { deletedCount: 0 };
    let wsDelRes = { deletedCount: 0 };

    try {
      if (sessionIds.length > 0) {
        msgDelRes = await ChatMessage.deleteMany({ session: { $in: sessionIds } });
      }
      sessionDelRes = await ChatSession.deleteMany({ user: targetUser._id });
      notifDelRes = await Notification.deleteMany({ recipient: targetUser._id });

      if (feedbackIds.length > 0) {
        orphanedAdminNotifDelRes = await Notification.deleteMany({
          referenceType: 'feedback',
          referenceId: { $in: feedbackIds },
        });
        await Feedback.updateMany(
          { duplicateOf: { $in: feedbackIds }, userId: { $ne: targetUser._id } },
          { $set: { duplicateOf: null } }
        );
      }
      feedbackDelRes = await Feedback.deleteMany({ userId: targetUser._id });
      const revDeleteFilter = {
        $or: [
          ...(docObjectIds.length > 0 ? [{ documentId: { $in: docObjectIds } }] : []),
          ...(ownedWorkspaceIds.length > 0 ? [{ workspace: { $in: ownedWorkspaceIds } }] : []),
          { createdBy: targetUser._id },
        ],
      };
      await DocumentRevision.deleteMany(revDeleteFilter);
      await PdfAnnotation.deleteMany({
        $or: [
          ...(docObjectIds.length > 0 ? [{ documentId: { $in: docObjectIds } }] : []),
          ...(ownedWorkspaceIds.length > 0 ? [{ workspace: { $in: ownedWorkspaceIds } }] : []),
          { author: targetUser._id },
        ],
      });
      docDelRes = await Document.deleteMany({ owner: targetUser._id });
      await SavedSearch.deleteMany({ user: targetUser._id });
      const orgFilter = ownedWorkspaceIds.length > 0
        ? { $or: [{ createdBy: targetUser._id }, { workspace: { $in: ownedWorkspaceIds } }] }
        : { createdBy: targetUser._id };
      await Tag.deleteMany(orgFilter);
      await Collection.deleteMany(orgFilter);
      const memberDeleteFilter = ownedWorkspaceIds.length > 0
        ? { $or: [{ user: targetUser._id }, { workspace: { $in: ownedWorkspaceIds } }] }
        : { user: targetUser._id };
      wsMemberDelRes = await WorkspaceMember.deleteMany(memberDeleteFilter);
      wsDelRes = await Workspace.deleteMany({ owner: targetUser._id });
      completedSteps.push('mongodb_owned_records');
    } catch (err) {
      failedSteps.push({
        step: 'mongodb_owned_records',
        message: err.message,
      });
      const apiErr = new ApiError(
        500,
        `Owned data cleanup failed before user deletion: ${err.message}`,
        'MONGODB_CLEANUP_FAILED'
      );
      apiErr.cleanupReport = {
        userId: targetUser._id.toString(),
        email: targetUser.email,
        recoverable: true,
        userRecordPreserved: true,
        completedSteps,
        failedSteps,
      };
      logger.error(`Admin deleteUser MongoDB cleanup failed for user ${targetUser._id}: ${err.message}`);
      throw apiErr;
    }

    // Step 4: Final ownership verification gate before removing the User record.
    const [remDocs, remSessions, remNotifs, remOrphanedAdminNotifs, remFeedback, remWorkspaces, remWorkspaceMembers, remCollections, remTags, remSavedSearches] = await Promise.all([
      Document.countDocuments({ owner: targetUser._id }),
      ChatSession.countDocuments({ user: targetUser._id }),
      Notification.countDocuments({ recipient: targetUser._id }),
      feedbackIds.length > 0
        ? Notification.countDocuments({ referenceType: 'feedback', referenceId: { $in: feedbackIds } })
        : 0,
      Feedback.countDocuments({ userId: targetUser._id }),
      Workspace.countDocuments({ owner: targetUser._id }),
      WorkspaceMember.countDocuments({ user: targetUser._id }),
      Collection.countDocuments({ createdBy: targetUser._id }),
      Tag.countDocuments({ createdBy: targetUser._id }),
      SavedSearch.countDocuments({ user: targetUser._id }),
    ]);
    const activeIngestionRemaining = tracker.getActiveCount(targetUserIdStr);

    if (
      remDocs > 0 ||
      remSessions > 0 ||
      remNotifs > 0 ||
      remOrphanedAdminNotifs > 0 ||
      remFeedback > 0 ||
      remWorkspaces > 0 ||
      remWorkspaceMembers > 0 ||
      remCollections > 0 ||
      remTags > 0 ||
      remSavedSearches > 0 ||
      activeIngestionRemaining > 0
    ) {
      failedSteps.push({
        step: 'post_cleanup_verification',
        message: 'Associated records or active ingestion still remain',
        remainingCounts: {
          documents: remDocs,
          chatSessions: remSessions,
          notifications: remNotifs,
          orphanedAdminFeedbackNotifications: remOrphanedAdminNotifs,
          feedback: remFeedback,
          workspaces: remWorkspaces,
          workspaceMembers: remWorkspaceMembers,
          activeIngestionJobs: activeIngestionRemaining,
        },
      });
      const apiErr = new ApiError(
        500,
        'Post-cleanup verification detected remaining user data; user record preserved for retry',
        'CLEANUP_VERIFICATION_FAILED'
      );
      apiErr.cleanupReport = {
        userId: targetUser._id.toString(),
        email: targetUser.email,
        recoverable: true,
        userRecordPreserved: true,
        completedSteps,
        failedSteps,
      };
      throw apiErr;
    }

    await User.deleteOne({ _id: targetUser._id });
    completedSteps.push('user_account');

    logger.info(`Admin permanently deleted user ${targetUser._id} (${targetUser.email})`);

    return {
      userId: targetUser._id.toString(),
      email: targetUser.email,
      name: targetUser.name,
      deleted: true,
      completedSteps,
      summary: {
        documentsDeleted: docDelRes.deletedCount || 0,
        filesDeleted,
        chatSessionsDeleted: sessionDelRes.deletedCount || 0,
        chatMessagesDeleted: msgDelRes.deletedCount || 0,
        notificationsDeleted: notifDelRes.deletedCount || 0,
        orphanedAdminFeedbackNotificationsDeleted: orphanedAdminNotifDelRes.deletedCount || 0,
        feedbackDeleted: feedbackDelRes.deletedCount || 0,
        workspacesDeleted: wsDelRes.deletedCount || 0,
        workspaceMembersDeleted: wsMemberDelRes.deletedCount || 0,
        qdrantCleared: Boolean(aiCleanupResult?.qdrant_deleted ?? true),
        bm25RemovedDocuments: aiCleanupResult?.bm25_removed_documents ?? 0,
        bm25Rebuilt: Boolean(aiCleanupResult?.bm25_rebuilt ?? true),
      },
    };
  }

  async deleteUser(userId, requestingUser = null, options = {}) {
    return await this._withAdminDeleteLock(() =>
      this._permanentlyDeleteSingleUserLocked(userId, requestingUser, options)
    );
  }

  async bulkDeleteUsers(userIds = [], requestingUser = null, options = {}) {
    if (!Array.isArray(userIds) || userIds.length === 0) {
      throw new ApiError(400, 'At least one user ID must be provided', 'INVALID_USER_IDS');
    }

    const rawIds = userIds.map((id) => (typeof id === 'string' ? id.trim() : String(id || '')));
    const uniqueIds = Array.from(new Set(rawIds.filter(Boolean)));
    const duplicatesSkipped = rawIds.length - uniqueIds.length;

    const deleted = [];
    const failed = [];

    await this._withAdminDeleteLock(async () => {
      for (const id of uniqueIds) {
        try {
          const result = await this._permanentlyDeleteSingleUserLocked(id, requestingUser, options);
          deleted.push(result);
        } catch (err) {
          failed.push({
            userId: id,
            email: err.cleanupReport?.email || null,
            errorCode: err.errorCode || 'DELETE_FAILED',
            message: err.message,
            statusCode: err.statusCode || 500,
            recoverable: err.cleanupReport?.recoverable ?? true,
            userRecordPreserved: err.cleanupReport?.userRecordPreserved ?? true,
            completedSteps: err.cleanupReport?.completedSteps || [],
            failedSteps: err.cleanupReport?.failedSteps || [],
          });
        }
      }
    });

    return {
      totalRequested: rawIds.length,
      uniqueRequested: uniqueIds.length,
      duplicatesSkipped,
      deletedCount: deleted.length,
      failedCount: failed.length,
      deleted,
      failed,
    };
  }
}

export { AdminService };
export default new AdminService();
