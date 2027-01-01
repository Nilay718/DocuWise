import crypto from 'node:crypto';
import mongoose from 'mongoose';

export const EMAIL_TYPES = [
  'email_verification',
  'password_reset',
  'password_reset_confirmation',
  'password_change_confirmation',
];

export const EMAIL_PROVIDERS = ['resend', 'webhook', 'none'];

export const EMAIL_DELIVERY_STATUSES = [
  'queued',
  'sent',
  'delivered',
  'bounced',
  'complained',
  'suppressed',
  'skipped',
  'failed',
];

export const hashEmailAddress = (rawEmail = '') => (
  crypto.createHash('sha256').update(String(rawEmail || '').trim().toLowerCase()).digest('hex')
);

export const maskEmailAddress = (rawEmail = '') => {
  const normalized = String(rawEmail || '').trim().toLowerCase();
  const parts = normalized.split('@');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return '***';
  }
  const [local, domain] = parts;
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
};

const emailDeliveryLogSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
    index: true,
  },
  type: {
    type: String,
    enum: EMAIL_TYPES,
    required: true,
    index: true,
  },
  recipientHash: {
    type: String,
    required: true,
    index: true,
  },
  recipientMasked: {
    type: String,
    required: true,
  },
  provider: {
    type: String,
    enum: EMAIL_PROVIDERS,
    required: true,
  },
  providerMessageId: {
    type: String,
    default: null,
    trim: true,
  },
  status: {
    type: String,
    enum: EMAIL_DELIVERY_STATUSES,
    default: 'queued',
    index: true,
  },
  attempts: {
    type: Number,
    default: 0,
  },
  lastAttemptAt: {
    type: Date,
    default: null,
  },
  deliveredAt: {
    type: Date,
    default: null,
  },
  bouncedAt: {
    type: Date,
    default: null,
  },
  complainedAt: {
    type: Date,
    default: null,
  },
  errorCode: {
    type: String,
    default: null,
    maxlength: 100,
  },
  errorMessage: {
    type: String,
    default: null,
    maxlength: 300,
  },
  webhookEvents: [{
    eventType: { type: String, maxlength: 64 },
    svixId: { type: String, maxlength: 128 },
    receivedAt: { type: Date, default: Date.now },
  }],
}, {
  timestamps: true,
});

emailDeliveryLogSchema.index({ providerMessageId: 1 }, { sparse: true });
emailDeliveryLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86400 });

const EmailDeliveryLog = mongoose.model('EmailDeliveryLog', emailDeliveryLogSchema);
export default EmailDeliveryLog;
