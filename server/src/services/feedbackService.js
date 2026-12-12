import Feedback from '../models/Feedback.js';
import Document from '../models/Document.js';
import ApiError from '../utils/ApiError.js';
import notificationService from './notificationService.js';

class FeedbackService {
  /**
   * Submit new user feedback with optional safe document reference
   */
  async createFeedback(payload, requestingUser) {
    if (!requestingUser || !requestingUser._id) {
      throw new ApiError(401, 'Authentication required to submit feedback', 'UNAUTHORIZED');
    }

    const { type, title, description, documentId, metadata = {} } = payload;
    let safeMetadata = {};

    // If an optional document is referenced, enforce ownership and extract ONLY safe diagnostic fields
    if (documentId) {
      const doc = await Document.findOne({ _id: documentId, owner: requestingUser._id });
      if (!doc) {
        throw new ApiError(404, 'Referenced document not found', 'DOCUMENT_NOT_FOUND');
      }

      // Safe technical diagnostics ONLY - NEVER raw text, file paths, or download URLs
      safeMetadata = {
        documentId: doc._id,
        fileType: doc.fileType || null,
        fileSize: doc.fileSize || null,
        pageCount: doc.pageCount || null,
        status: doc.status || null,
        aiStatus: doc.aiStatus || null,
        ocrStatus: doc.ocrStatus || null,
        isOcrProcessed: doc.isOcrProcessed || false,
        processingError: doc.processingError || null,
        ocrQualityWarning: Boolean(doc.metadata?.ocr_quality_warning)
      };
    }

    // Attach safe client context if provided
    if (metadata.clientContext) {
      safeMetadata.clientContext = metadata.clientContext;
    }
    if (metadata.pageUrl) {
      safeMetadata.pageUrl = metadata.pageUrl;
    }
    if (metadata.customNote) {
      safeMetadata.customNote = metadata.customNote;
    }

    // Never trust client-supplied userId, adminNotes, status, or duplicateOf
    const feedback = await Feedback.create({
      userId: requestingUser._id,
      type,
      title: title.trim(),
      description: description.trim(),
      metadata: safeMetadata,
      status: 'open',
      adminNotes: '',
      duplicateOf: null
    });

    // Notify authorized admins about the new feedback ticket
    try {
      await notificationService.notifyAdminsOnNewFeedback(feedback);
    } catch (err) {
      // Don't fail the feedback submission if notification delivery fails
    }

    return feedback;
  }

  /**
   * User's own submitted feedback list (Strict user isolation)
   */
  async getMyFeedback(requestingUserId, query = {}) {
    if (!requestingUserId) {
      throw new ApiError(401, 'Authentication required', 'UNAUTHORIZED');
    }

    const filter = { userId: requestingUserId };

    if (query.status && ['open', 'under_review', 'resolved', 'closed'].includes(query.status)) {
      filter.status = query.status;
    }
    if (query.type && ['bug', 'ocr_issue', 'feature_request', 'general'].includes(query.type)) {
      filter.type = query.type;
    }

    const page = Math.max(1, parseInt(query.page) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(query.limit) || 10));
    const skip = (page - 1) * limit;

    const [items, total] = await Promise.all([
      Feedback.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('duplicateOf', 'title status'),
      Feedback.countDocuments(filter)
    ]);

    return {
      feedback: items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    };
  }

  /**
   * Admin feedback triage inbox (Admins only)
   */
  async getAdminFeedback(query = {}) {
    const filter = {};

    if (query.status && ['open', 'under_review', 'resolved', 'closed'].includes(query.status)) {
      filter.status = query.status;
    }
    if (query.type && ['bug', 'ocr_issue', 'feature_request', 'general'].includes(query.type)) {
      filter.type = query.type;
    }
    if (query.search && typeof query.search === 'string' && query.search.trim()) {
      const sanitized = query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { title: { $regex: sanitized, $options: 'i' } },
        { description: { $regex: sanitized, $options: 'i' } }
      ];
    }

    const page = Math.max(1, parseInt(query.page) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(query.limit) || 10));
    const skip = (page - 1) * limit;

    const [items, total, countsByStatus] = await Promise.all([
      Feedback.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('userId', 'name email role')
        .populate('duplicateOf', 'title status'),
      Feedback.countDocuments(filter),
      Feedback.aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } }
      ])
    ]);

    const statusCounts = {
      open: 0,
      under_review: 0,
      resolved: 0,
      closed: 0
    };
    countsByStatus.forEach(s => {
      if (s._id && statusCounts[s._id] !== undefined) {
        statusCounts[s._id] = s.count;
      }
    });

    return {
      feedback: items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      statusCounts
    };
  }

  /**
   * Update feedback status / admin notes / duplicate reference (Admin only)
   */
  async updateFeedback(feedbackId, updates = {}, adminUser = null) {
    const feedback = await Feedback.findById(feedbackId);
    if (!feedback) {
      throw new ApiError(404, 'Feedback item not found', 'FEEDBACK_NOT_FOUND');
    }

    const previousFeedback = {
      status: feedback.status,
      adminNotes: feedback.adminNotes || ''
    };

    // Validate duplicate reference if provided
    if (updates.duplicateOf !== undefined) {
      if (updates.duplicateOf) {
        if (updates.duplicateOf.toString() === feedbackId.toString()) {
          throw new ApiError(400, 'Cannot mark feedback as duplicate of itself', 'INVALID_DUPLICATE_TARGET');
        }
        const target = await Feedback.findById(updates.duplicateOf);
        if (!target) {
          throw new ApiError(404, 'Referenced duplicate feedback ticket not found', 'DUPLICATE_TARGET_NOT_FOUND');
        }
        feedback.duplicateOf = updates.duplicateOf;
      } else {
        feedback.duplicateOf = null;
      }
    }

    if (updates.status !== undefined) {
      if (!['open', 'under_review', 'resolved', 'closed'].includes(updates.status)) {
        throw new ApiError(400, 'Invalid feedback status value', 'INVALID_STATUS');
      }
      feedback.status = updates.status;
    }

    if (updates.adminNotes !== undefined) {
      feedback.adminNotes = updates.adminNotes.trim();
    }

    await feedback.save();

    // Notify submitting user of status changes or resolution notes
    try {
      await notificationService.notifyUserOnFeedbackUpdate(feedback, previousFeedback, adminUser);
    } catch (err) {
      // Don't fail the feedback update if notification creation fails
    }

    return await Feedback.findById(feedback._id)
      .populate('userId', 'name email role')
      .populate('duplicateOf', 'title status');
  }
}

export default new FeedbackService();
