import adminService from '../services/adminService.js';
import feedbackService from '../services/feedbackService.js';
import { success, errorResponse } from '../utils/responseHelper.js';

class AdminController {
  async getStats(req, res, next) {
    try {
      const stats = await adminService.getStats();
      return res.json(success('Admin stats retrieved', stats));
    } catch (error) { next(error); }
  }
  async getUsers(req, res, next) {
    try {
      const users = await adminService.getUsers(req.query);
      return res.json(success('Users retrieved', users));
    } catch (error) { next(error); }
  }
  async updateUser(req, res, next) {
    try {
      const user = await adminService.updateUser(req.params.id, req.body, req.user);
      return res.json(success('User updated', user));
    } catch (error) { next(error); }
  }
  async deactivateUser(req, res, next) {
    try {
      await adminService.deactivateUser(req.params.id, req.user);
      return res.json(success('User deactivated'));
    } catch (error) { next(error); }
  }
  async deleteUser(req, res, next) {
    try {
      const result = await adminService.deleteUser(req.params.id, req.user);
      return res.json(success('User permanently deleted', result));
    } catch (error) {
      if (error.cleanupReport) {
        return res.status(error.statusCode || 500).json({
          ...errorResponse(error.message, error.errorCode || 'DELETE_FAILED'),
          data: error.cleanupReport
        });
      }
      next(error);
    }
  }
  async bulkDeleteUsers(req, res, next) {
    try {
      const result = await adminService.bulkDeleteUsers(req.body.userIds, req.user);
      if (result.deletedCount > 0 && result.failedCount === 0) {
        return res.status(200).json(
          success(`Permanently deleted ${result.deletedCount} user${result.deletedCount === 1 ? '' : 's'}`, result)
        );
      }
      if (result.deletedCount > 0 && result.failedCount > 0) {
        return res.status(207).json({
          ...errorResponse(
            `Deleted ${result.deletedCount} user(s), but ${result.failedCount} deletion(s) failed`,
            'PARTIAL_BULK_DELETE_FAILURE'
          ),
          data: result
        });
      }
      const hasInfraFailure = result.failed.some((f) => (f.statusCode || 500) >= 500);
      const status = hasInfraFailure ? 502 : (result.failed[0]?.statusCode || 400);
      return res.status(status).json({
        ...errorResponse(
          result.failed[0]?.message || 'Failed to delete selected users',
          result.failed[0]?.errorCode || 'BULK_DELETE_FAILED'
        ),
        data: result
      });
    } catch (error) { next(error); }
  }
  async getFeedback(req, res, next) {
    try {
      const result = await feedbackService.getAdminFeedback(req.query);
      return res.json(success('Admin feedback inbox retrieved', result));
    } catch (error) { next(error); }
  }
  async updateFeedback(req, res, next) {
    try {
      const updated = await feedbackService.updateFeedback(req.params.id, req.body, req.user);
      return res.json(success('Feedback updated', updated));
    } catch (error) { next(error); }
  }
}

export default new AdminController();
