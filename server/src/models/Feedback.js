import mongoose from 'mongoose';

const feedbackSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  type: {
    type: String,
    enum: ['bug', 'ocr_issue', 'feature_request', 'general'],
    required: true
  },
  title: {
    type: String,
    required: true,
    trim: true,
    maxlength: 200
  },
  description: {
    type: String,
    required: true,
    trim: true,
    maxlength: 2000
  },
  metadata: {
    type: Object,
    default: {}
  },
  status: {
    type: String,
    enum: ['open', 'under_review', 'resolved', 'closed'],
    default: 'open'
  },
  adminNotes: {
    type: String,
    default: '',
    trim: true,
    maxlength: 2000
  },
  duplicateOf: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Feedback',
    default: null
  }
}, { timestamps: true });

feedbackSchema.index({ userId: 1, createdAt: -1 });
feedbackSchema.index({ status: 1, type: 1, createdAt: -1 });
feedbackSchema.index({ createdAt: -1 });

const Feedback = mongoose.model('Feedback', feedbackSchema);

export default Feedback;
