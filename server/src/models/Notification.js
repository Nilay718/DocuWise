import mongoose from 'mongoose';

const notificationSchema = new mongoose.Schema({
  recipient: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  type: {
    type: String,
    enum: [
      'feedback_submitted',
      'feedback_status_changed',
      'feedback_replied',
      'document_processed',
      'document_failed',
      'general'
    ],
    required: true
  },
  title: {
    type: String,
    required: true,
    trim: true,
    maxlength: 200
  },
  message: {
    type: String,
    required: true,
    trim: true,
    maxlength: 1000
  },
  link: {
    type: String,
    default: '',
    trim: true
  },
  referenceId: {
    type: mongoose.Schema.Types.ObjectId,
    default: null
  },
  referenceType: {
    type: String,
    enum: ['feedback', 'document', 'system', null],
    default: null
  },
  metadata: {
    type: Object,
    default: {}
  },
  isRead: {
    type: Boolean,
    default: false,
    index: true
  },
  readAt: {
    type: Date,
    default: null
  },
  eventKey: {
    type: String,
    default: null,
    trim: true
  }
}, {
  timestamps: true
});

notificationSchema.index({ recipient: 1, isRead: 1, createdAt: -1 });
notificationSchema.index({ recipient: 1, createdAt: -1 });
notificationSchema.index(
  { recipient: 1, eventKey: 1 },
  {
    name: 'uniq_recipient_eventKey_string',
    unique: true,
    partialFilterExpression: { eventKey: { $type: 'string' } },
  }
);

const Notification = mongoose.model('Notification', notificationSchema);

export default Notification;
