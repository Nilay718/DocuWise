import notificationService from '../services/notificationService.js';
import { success } from '../utils/responseHelper.js';

class NotificationController {
  async getNotifications(req, res, next) {
    try {
      const result = await notificationService.getNotifications(req.user._id, req.query);
      return res.json(success('Notifications retrieved', result));
    } catch (error) {
      next(error);
    }
  }

  async markAsRead(req, res, next) {
    try {
      const result = await notificationService.markAsRead(req.params.id, req.user._id);
      return res.json(success('Notification marked as read', result));
    } catch (error) {
      next(error);
    }
  }

  async markAllAsRead(req, res, next) {
    try {
      const result = await notificationService.markAllAsRead(req.user._id);
      return res.json(success('All notifications marked as read', result));
    } catch (error) {
      next(error);
    }
  }

  async deleteNotification(req, res, next) {
    try {
      const result = await notificationService.deleteNotification(req.params.id, req.user._id);
      return res.json(success('Notification deleted', result));
    } catch (error) {
      next(error);
    }
  }

  async deleteReadNotifications(req, res, next) {
    try {
      const result = await notificationService.deleteReadNotifications(req.user._id);
      return res.json(success('Read notifications deleted', result));
    } catch (error) {
      next(error);
    }
  }

  async deleteAllNotifications(req, res, next) {
    try {
      const result = await notificationService.deleteAllNotifications(req.user._id);
      return res.json(success('All notifications deleted', result));
    } catch (error) {
      next(error);
    }
  }
}

export default new NotificationController();
