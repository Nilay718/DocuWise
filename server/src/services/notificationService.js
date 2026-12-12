import Notification from '../models/Notification.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';

class NotificationService {
  /**
   * Create a single notification with optional deduplication eventKey
   */
  async createNotification({
    recipient,
    type,
    title,
    message,
    link = '',
    referenceId = null,
    referenceType = null,
    metadata = {},
    eventKey = null
  }) {
    if (!recipient) {
      throw new ApiError(400, 'Recipient is required for notification', 'MISSING_RECIPIENT');
    }

    // Deduplication check if eventKey is provided
    if (eventKey) {
      const existing = await Notification.findOne({ recipient, eventKey });
      if (existing) {
        return existing;
      }
    }

    try {
      const notification = await Notification.create({
        recipient,
        type,
        title: title.trim(),
        message: message.trim(),
        link: link.trim(),
        referenceId,
        referenceType,
        metadata,
        eventKey,
        isRead: false
      });
      return notification;
    } catch (err) {
      // In case of race conditions with unique/sparse index
      if (err.code === 11000 && eventKey) {
        return await Notification.findOne({ recipient, eventKey });
      }
      logger.error(`Failed to create notification: ${err.message}`);
      throw err;
    }
  }

  /**
   * Notify all active admins when a user submits new feedback
   */
  async notifyAdminsOnNewFeedback(feedback) {
    if (!feedback || !feedback._id) return [];

    try {
      const admins = await User.find({ role: 'admin', isActive: true }).select('_id');
      const notifications = [];

      for (const admin of admins) {
        const eventKey = `feedback_submitted_${feedback._id}_${admin._id}`;
        const notif = await this.createNotification({
          recipient: admin._id,
          type: 'feedback_submitted',
          title: 'New Feedback Submitted',
          message: `New ${feedback.type.replace('_', ' ')} ticket: "${feedback.title}"`,
          link: '/admin/feedback',
          referenceId: feedback._id,
          referenceType: 'feedback',
          metadata: {
            feedbackType: feedback.type,
            feedbackTitle: feedback.title
          },
          eventKey
        });
        notifications.push(notif);
      }

      return notifications;
    } catch (err) {
      logger.error(`Error notifying admins on feedback submission: ${err.message}`);
      return [];
    }
  }

  /**
   * Notify the submitting user when an admin updates feedback status or resolution notes
   */
  async notifyUserOnFeedbackUpdate(feedback, previousFeedback = null, adminUser = null) {
    if (!feedback || !feedback.userId) return null;

    // Check if status meaningfully changed
    const statusChanged = Boolean(
      previousFeedback &&
      previousFeedback.status &&
      previousFeedback.status !== feedback.status
    );

    // Check if admin notes meaningfully changed / added
    const prevNotes = (previousFeedback?.adminNotes || '').trim();
    const newNotes = (feedback.adminNotes || '').trim();
    const notesChanged = Boolean(newNotes && newNotes !== prevNotes);

    // If neither status changed nor meaningful notes added, do not notify
    if (!statusChanged && !notesChanged) {
      return null;
    }

    let type = 'feedback_status_changed';
    let title = 'Feedback Status Updated';
    let message = '';
    let eventKey = '';

    const formattedStatus = feedback.status ? feedback.status.replace('_', ' ') : 'updated';

    if (statusChanged && notesChanged) {
      type = 'feedback_status_changed';
      title = 'Feedback Status & Notes Updated';
      message = `Your feedback "${feedback.title}" was updated to ${formattedStatus} with resolution notes.`;
      eventKey = `feedback_update_${feedback._id}_${feedback.status}_${newNotes}`;
    } else if (statusChanged) {
      type = 'feedback_status_changed';
      title = 'Feedback Status Updated';
      message = `Your feedback "${feedback.title}" is now ${formattedStatus}.`;
      eventKey = `feedback_status_${feedback._id}_${feedback.status}`;
    } else if (notesChanged) {
      type = 'feedback_replied';
      title = 'Admin Responded to Feedback';
      message = `An administrator added resolution notes to your feedback "${feedback.title}".`;
      eventKey = `feedback_reply_${feedback._id}_${newNotes}`;
    }

    try {
      return await this.createNotification({
        recipient: feedback.userId,
        type,
        title,
        message,
        link: '/feedback',
        referenceId: feedback._id,
        referenceType: 'feedback',
        metadata: {
          status: feedback.status,
          hasNotes: Boolean(newNotes)
        },
        eventKey
      });
    } catch (err) {
      logger.error(`Error notifying user on feedback update: ${err.message}`);
      return null;
    }
  }

  /**
   * Retrieve paginated notifications for the requesting user
   */
  async getNotifications(userId, query = {}) {
    if (!userId) {
      throw new ApiError(401, 'Authentication required', 'UNAUTHORIZED');
    }

    const filter = { recipient: userId };

    if (query.unreadOnly === 'true' || query.unreadOnly === true) {
      filter.isRead = false;
    }

    const page = Math.max(1, parseInt(query.page) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(query.limit) || 20));
    const skip = (page - 1) * limit;

    const [notifications, total, unreadCount] = await Promise.all([
      Notification.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Notification.countDocuments(filter),
      Notification.countDocuments({ recipient: userId, isRead: false })
    ]);

    return {
      notifications,
      total,
      unreadCount,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    };
  }

  /**
   * Mark a single notification as read (with recipient ownership enforcement)
   */
  async markAsRead(notificationId, userId) {
    if (!userId) {
      throw new ApiError(401, 'Authentication required', 'UNAUTHORIZED');
    }

    const notification = await Notification.findOne({ _id: notificationId, recipient: userId });
    if (!notification) {
      throw new ApiError(404, 'Notification not found', 'NOTIFICATION_NOT_FOUND');
    }

    if (!notification.isRead) {
      notification.isRead = true;
      notification.readAt = new Date();
      await notification.save();
    }

    const unreadCount = await Notification.countDocuments({ recipient: userId, isRead: false });

    return {
      notification,
      unreadCount
    };
  }

  /**
   * Mark all notifications as read for the requesting user
   */
  async markAllAsRead(userId) {
    if (!userId) {
      throw new ApiError(401, 'Authentication required', 'UNAUTHORIZED');
    }

    const result = await Notification.updateMany(
      { recipient: userId, isRead: false },
      { $set: { isRead: true, readAt: new Date() } }
    );

    return {
      updatedCount: result.modifiedCount || 0,
      unreadCount: 0
    };
  }

  /**
   * Delete a single notification (with recipient ownership enforcement)
   * Note: Deleting a notification never deletes the referenced feedback or document.
   */
  async deleteNotification(notificationId, userId) {
    if (!userId) {
      throw new ApiError(401, 'Authentication required', 'UNAUTHORIZED');
    }

    const deleted = await Notification.findOneAndDelete({ _id: notificationId, recipient: userId });
    if (!deleted) {
      throw new ApiError(404, 'Notification not found', 'NOTIFICATION_NOT_FOUND');
    }
    const unreadCount = await Notification.countDocuments({ recipient: userId, isRead: false });

    return {
      deleted: true,
      unreadCount
    };
  }

  /**
   * Delete all read notifications for the requesting user
   */
  async deleteReadNotifications(userId) {
    if (!userId) {
      throw new ApiError(401, 'Authentication required', 'UNAUTHORIZED');
    }

    const result = await Notification.deleteMany({ recipient: userId, isRead: true });
    const unreadCount = await Notification.countDocuments({ recipient: userId, isRead: false });

    return {
      deletedCount: result.deletedCount || 0,
      unreadCount
    };
  }

  /**
   * Delete all notifications for the requesting user
   * Note: Deleting notifications never deletes referenced feedback or documents.
   */
  async deleteAllNotifications(userId) {
    if (!userId) {
      throw new ApiError(401, 'Authentication required', 'UNAUTHORIZED');
    }

    const result = await Notification.deleteMany({ recipient: userId });

    return {
      deletedCount: result.deletedCount || 0,
      unreadCount: 0
    };
  }
}

export default new NotificationService();
