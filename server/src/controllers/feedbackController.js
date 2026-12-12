import feedbackService from '../services/feedbackService.js';
import { success } from '../utils/responseHelper.js';

class FeedbackController {
  async createFeedback(req, res, next) {
    try {
      const feedback = await feedbackService.createFeedback(req.body, req.user);
      return res.status(201).json(success('Feedback submitted successfully', feedback));
    } catch (error) {
      next(error);
    }
  }

  async getMyFeedback(req, res, next) {
    try {
      const result = await feedbackService.getMyFeedback(req.user._id, req.query);
      return res.json(success('User feedback retrieved', result));
    } catch (error) {
      next(error);
    }
  }
}

export default new FeedbackController();
