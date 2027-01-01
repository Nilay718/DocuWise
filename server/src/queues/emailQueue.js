import { Queue } from 'bullmq';
import config from '../config/index.js';
import { createRedisClient, getSharedRedisClient } from '../config/redis.js';
import EmailDeliveryLog, { hashEmailAddress, maskEmailAddress } from '../models/EmailDeliveryLog.js';
import { encryptEmailPayload } from '../utils/emailPayloadCrypto.js';
import { executeEmailDelivery } from '../services/emailDeliveryProcessor.js';
import emailService from '../services/emailService.js';
import logger from '../utils/logger.js';

export const EMAIL_COOLDOWN_KEY_PREFIX = 'docuwise:email:cd:';
const memoryCooldowns = new Map();

let sharedEmailQueue = null;
let sharedEmailQueueConnection = null;
let testEmailQueueHooks = null;

export const setEmailQueueTestHooks = (hooks = null) => {
  testEmailQueueHooks = hooks;
};

export const clearEmailCooldownMemoryForTests = () => {
  memoryCooldowns.clear();
};

export const buildEmailActionUrl = (type, rawToken) => {
  if (!rawToken) return '';
  if (type === 'email_verification') {
    return emailService._buildActionUrl('/verify-email', rawToken);
  }
  if (type === 'password_reset') {
    return emailService._buildActionUrl('/reset-password', rawToken);
  }
  return '';
};

export const buildEmailJobOptions = (cfg = config, deliveryLogId = null) => ({
  ...(deliveryLogId ? { jobId: `email-${String(deliveryLogId)}` } : {}),
  attempts: cfg.email?.jobAttempts ?? 5,
  backoff: {
    type: 'resendRetryAfter',
    delay: cfg.email?.backoffMs ?? 5000,
  },
  // Scrub sensitive encrypted action links immediately on completion; retain failed stubs briefly for inspection.
  removeOnComplete: true,
  removeOnFail: {
    count: 500,
    age: 86400,
  },
});

export const acquireEmailCooldown = async ({
  type,
  email,
  cooldownSeconds = config.email?.cooldownSeconds ?? 60,
  redisClient = null,
} = {}) => {
  const secs = Number(cooldownSeconds);
  if (!Number.isFinite(secs) || secs <= 0 || !email) {
    return { allowed: true, reason: 'disabled' };
  }

  const recipientHash = hashEmailAddress(email);
  const key = `${EMAIL_COOLDOWN_KEY_PREFIX}${type}:${recipientHash}`;
  const queueDriver = (process.env.QUEUE_DRIVER || config.ingestion?.queueDriver || 'bullmq').trim().toLowerCase();

  if (redisClient || (queueDriver === 'bullmq' && process.env.NODE_ENV !== 'test')) {
    try {
      const client = redisClient || getSharedRedisClient();
      const setRes = await Promise.race([
        client.set(key, '1', 'EX', Math.ceil(secs), 'NX'),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Cooldown Redis timeout')), 1500)),
      ]);
      return { allowed: setRes === 'OK', reason: setRes === 'OK' ? 'acquired' : 'cooldown_active' };
    } catch (err) {
      logger.warn(`Email cooldown check failed open for ${type}: ${err.message}`);
      return { allowed: true, reason: 'cooldown_unavailable' };
    }
  }

  const now = Date.now();
  const expiresAt = memoryCooldowns.get(key) || 0;
  if (expiresAt > now) {
    return { allowed: false, reason: 'cooldown_active' };
  }
  memoryCooldowns.set(key, now + secs * 1000);
  return { allowed: true, reason: 'acquired' };
};

export const getEmailQueue = (options = {}) => {
  if (options.queue) return options.queue;
  if (testEmailQueueHooks?.queue) return testEmailQueueHooks.queue;

  const queueName = options.queueName || config.email?.queueName || 'docuwise-transactional-email';
  const QueueClass = options.QueueClass || Queue;

  if (options.connection || options.QueueClass || options.queueName) {
    const conn = options.connection || createRedisClient({ name: 'email-queue-custom' });
    return new QueueClass(queueName, {
      connection: conn,
      defaultJobOptions: buildEmailJobOptions(config),
    });
  }

  if (!sharedEmailQueue) {
    sharedEmailQueueConnection = createRedisClient({ name: 'email-queue' });
    sharedEmailQueue = new QueueClass(queueName, {
      connection: sharedEmailQueueConnection,
      defaultJobOptions: buildEmailJobOptions(config),
    });
    if (typeof sharedEmailQueue.on === 'function') {
      sharedEmailQueue.on('error', (err) => {
        logger.error(`Transactional email queue error: ${err?.message || 'Unknown error'}`);
      });
    }
  }

  return sharedEmailQueue;
};

export const closeEmailQueue = async () => {
  const q = sharedEmailQueue;
  sharedEmailQueue = null;
  sharedEmailQueueConnection = null;
  if (q && typeof q.close === 'function') {
    await q.close();
  }
};

/**
 * Enqueues a transactional email (encrypting sensitive action URLs with AES-256-GCM)
 * or executes inline in local test/inline mode.
 */
export const enqueueTransactionalEmail = async ({
  user,
  type,
  rawToken = null,
  bypassCooldown = false,
  timestamp = new Date(),
}, options = {}) => {
  const recipientEmail = String(user?.email || '').trim().toLowerCase();
  if (!recipientEmail) {
    return { queued: false, delivered: false, reason: 'missing_recipient' };
  }

  const DeliveryLogModel = options.DeliveryLogModel || EmailDeliveryLog;
  const mailService = options.emailService || emailService;
  const provider = mailService._resolveProvider();

  if (!bypassCooldown) {
    const cd = await acquireEmailCooldown({
      type,
      email: recipientEmail,
      cooldownSeconds: options.cooldownSeconds ?? config.email?.cooldownSeconds,
      redisClient: options.redisClient,
    });
    if (!cd.allowed) {
      return { queued: false, delivered: false, reason: 'cooldown' };
    }
  }

  const recipientHash = hashEmailAddress(recipientEmail);
  const recipientMasked = maskEmailAddress(recipientEmail);

  if (user?.emailSuppressed) {
    const suppressedLog = await DeliveryLogModel.create({
      user: user._id || null,
      type,
      recipientHash,
      recipientMasked,
      provider,
      status: 'suppressed',
      errorCode: 'RECIPIENT_SUPPRESSED',
      errorMessage: 'Recipient suppressed due to prior bounce or complaint',
    }).catch(() => null);
    return {
      queued: false,
      delivered: false,
      reason: 'suppressed',
      deliveryLogId: suppressedLog?._id ? String(suppressedLog._id) : null,
    };
  }

  const logRecord = await DeliveryLogModel.create({
    user: user?._id || null,
    type,
    recipientHash,
    recipientMasked,
    provider,
    status: 'queued',
  });
  const deliveryLogId = String(logRecord._id);

  try {
    const shouldEncryptActionUrl = Boolean(
      rawToken && (provider !== 'none' || process.env.NODE_ENV === 'test')
    );
    const actionUrl = shouldEncryptActionUrl ? buildEmailActionUrl(type, rawToken) : '';
    const encryptedPayload = actionUrl
      ? encryptEmailPayload({ actionUrl }, { encryptionKey: options.encryptionKey })
      : null;

    const jobPayload = {
      deliveryLogId,
      userId: user?._id ? String(user._id) : null,
      type,
      to: recipientEmail,
      name: user?.name || '',
      encryptedPayload,
      timestamp: timestamp instanceof Date ? timestamp.toISOString() : String(timestamp),
    };

    const effectiveDriver = options.queueDriver
      || testEmailQueueHooks?.queueDriver
      || config.ingestion?.queueDriver
      || 'bullmq';

    if (effectiveDriver !== 'bullmq') {
      const outcome = await executeEmailDelivery(jobPayload, {
        ...options,
        DeliveryLogModel,
        emailService: mailService,
        shouldFinalizeFailure: () => true,
      });
      return {
        queued: false,
        deliveryLogId,
        ...outcome,
      };
    }

    const queue = getEmailQueue(options);
    const jobOpts = buildEmailJobOptions(config, deliveryLogId);
    await queue.add(`email:${type}`, jobPayload, jobOpts);
    return {
      queued: true,
      deliveryLogId,
      jobId: jobOpts.jobId,
      provider,
    };
  } catch (err) {
    await DeliveryLogModel.updateOne(
      { _id: deliveryLogId },
      {
        $set: {
          status: 'failed',
          errorCode: 'EMAIL_ENQUEUE_FAILED',
          errorMessage: String(err?.message || 'Failed to enqueue email job').slice(0, 300),
          lastAttemptAt: new Date(),
        },
      }
    ).catch(() => {});
    throw err;
  }
};
