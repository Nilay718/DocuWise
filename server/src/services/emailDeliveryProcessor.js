import EmailDeliveryLog from '../models/EmailDeliveryLog.js';
import User from '../models/User.js';
import { decryptEmailPayload } from '../utils/emailPayloadCrypto.js';
import emailService, { EmailDeliveryError } from './emailService.js';
import logger from '../utils/logger.js';

/**
 * Executes a single transactional email delivery job across suppression checks,
 * AES-GCM payload decryption, provider dispatch, and delivery log updates.
 */
export const executeEmailDelivery = async (payload, options = {}) => {
  const {
    deliveryLogId,
    userId = null,
    type,
    to,
    name = '',
    encryptedPayload = null,
    timestamp = null,
  } = payload || {};

  if (!type || !to) {
    throw new EmailDeliveryError('Invalid email job payload: type and recipient are required', {
      retryable: false,
      errorCode: 'INVALID_EMAIL_JOB',
      statusCode: 400,
    });
  }

  const DeliveryLogModel = options.DeliveryLogModel || EmailDeliveryLog;
  const UserModel = options.UserModel || User;
  const mailService = options.emailService || emailService;
  const decryptFn = options.decryptEmailPayload || decryptEmailPayload;
  const shouldFinalizeFailure = options.shouldFinalizeFailure || (() => true);

  let actionUrl = '';
  if (encryptedPayload) {
    try {
      const decrypted = decryptFn(encryptedPayload);
      actionUrl = String(decrypted?.actionUrl || '');
    } catch {
      if (deliveryLogId) {
        await DeliveryLogModel.updateOne(
          { _id: deliveryLogId },
          {
            $set: {
              status: 'failed',
              errorCode: 'PAYLOAD_DECRYPT_FAILED',
              errorMessage: 'Unable to decrypt email payload',
              lastAttemptAt: new Date(),
            },
            $inc: { attempts: 1 },
          }
        ).catch(() => {});
      }
      throw new EmailDeliveryError('Unable to decrypt email job payload', {
        retryable: false,
        errorCode: 'PAYLOAD_DECRYPT_FAILED',
        statusCode: 500,
      });
    }
  }

  // Re-check recipient suppression right before external dispatch
  if (userId) {
    const userDoc = await UserModel.findById(userId)
      .select('isActive emailSuppressed emailSuppressionReason')
      .lean();
    if (!userDoc || !userDoc.isActive || userDoc.emailSuppressed) {
      if (deliveryLogId) {
        await DeliveryLogModel.updateOne(
          { _id: deliveryLogId },
          {
            $set: {
              status: 'suppressed',
              errorCode: userDoc?.emailSuppressed ? 'RECIPIENT_SUPPRESSED' : 'USER_INACTIVE',
              errorMessage: 'Delivery skipped due to account state or suppression',
              lastAttemptAt: new Date(),
            },
            $inc: { attempts: 1 },
          }
        ).catch(() => {});
      }
      return {
        delivered: false,
        suppressed: true,
        reason: userDoc?.emailSuppressed ? (userDoc.emailSuppressionReason || 'suppressed') : 'inactive',
      };
    }
  }

  if (deliveryLogId) {
    await DeliveryLogModel.updateOne(
      { _id: deliveryLogId },
      {
        $set: { lastAttemptAt: new Date() },
        $inc: { attempts: 1 },
      }
    ).catch(() => {});
  }

  try {
    const result = await mailService.deliverPreparedEmail({
      type,
      to,
      name,
      actionUrl,
      idempotencyKey: deliveryLogId ? String(deliveryLogId) : undefined,
      timeoutMs: options.timeoutMs,
      resendEndpoint: options.resendEndpoint,
      timestamp,
    });

    if (deliveryLogId) {
      const nextStatus = result?.delivered
        ? 'sent'
        : (result?.provider === 'none' || result?.reason === 'missing_webhook_url' ? 'skipped' : 'failed');
      await DeliveryLogModel.updateOne(
        { _id: deliveryLogId },
        {
          $set: {
            provider: result?.provider || mailService._resolveProvider(),
            providerMessageId: result?.providerMessageId || null,
            status: nextStatus,
            errorCode: null,
            errorMessage: null,
          },
        }
      ).catch(() => {});
    }

    return result;
  } catch (err) {
    const classified = err instanceof EmailDeliveryError
      ? err
      : new EmailDeliveryError(err?.message || 'Email delivery failed', {
        retryable: true,
        errorCode: 'EMAIL_DELIVERY_FAILED',
      });

    const terminal = !classified.retryable || Boolean(await shouldFinalizeFailure(classified));

    if (deliveryLogId) {
      await DeliveryLogModel.updateOne(
        { _id: deliveryLogId },
        {
          $set: {
            ...(terminal ? { status: 'failed' } : {}),
            errorCode: String(classified.errorCode || 'EMAIL_DELIVERY_FAILED').slice(0, 100),
            errorMessage: String(classified.message || 'Delivery failed').slice(0, 300),
          },
        }
      ).catch(() => {});
    }

    if (terminal) {
      logger.warn(`Transactional email ${type} marked failed (${classified.errorCode})`);
    }
    throw classified;
  }
};
