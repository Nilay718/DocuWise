import crypto from 'node:crypto';
import config, { isPlaceholderSecret } from '../config/index.js';
import EmailDeliveryLog from '../models/EmailDeliveryLog.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';

const SVIX_TOLERANCE_SECONDS = 300;

export const isResendWebhookEnabled = () => {
  if (process.env.RESEND_WEBHOOK_ENABLED !== undefined) {
    return String(process.env.RESEND_WEBHOOK_ENABLED).trim().toLowerCase() === 'true';
  }
  return Boolean(config.email?.resendWebhookEnabled);
};

export const decodeWebhookSecretBytes = (rawSecret) => {
  const trimmed = String(rawSecret || '').trim();
  if (!trimmed || isPlaceholderSecret(trimmed)) {
    throw new ApiError(503, 'Resend webhook secret is not configured', 'EMAIL_WEBHOOK_NOT_CONFIGURED');
  }
  const normalized = trimmed.startsWith('whsec_') ? trimmed.slice(6) : trimmed;
  const decoded = Buffer.from(normalized, 'base64');
  if (decoded.length === 0) {
    throw new ApiError(503, 'Invalid Resend webhook secret format', 'EMAIL_WEBHOOK_NOT_CONFIGURED');
  }
  return decoded;
};

export const verifySvixSignature = ({
  rawBody,
  svixId,
  svixTimestamp,
  svixSignature,
  secret,
  nowSeconds = Math.floor(Date.now() / 1000),
}) => {
  const id = String(svixId || '').trim();
  const tsRaw = String(svixTimestamp || '').trim();
  const sigHeader = String(svixSignature || '').trim();

  if (!id || !tsRaw || !sigHeader) {
    throw new ApiError(401, 'Missing webhook signature headers', 'INVALID_WEBHOOK_SIGNATURE');
  }

  const tsNum = Number.parseInt(tsRaw, 10);
  if (!Number.isFinite(tsNum) || Math.abs(nowSeconds - tsNum) > SVIX_TOLERANCE_SECONDS) {
    throw new ApiError(401, 'Webhook timestamp outside tolerance window', 'INVALID_WEBHOOK_TIMESTAMP');
  }

  const bodyText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  const secretBytes = decodeWebhookSecretBytes(secret);
  const expectedBase64 = crypto
    .createHmac('sha256', secretBytes)
    .update(`${id}.${tsRaw}.${bodyText}`, 'utf8')
    .digest('base64');
  const expectedBuf = Buffer.from(expectedBase64, 'utf8');

  const entries = sigHeader.split(/\s+/).filter(Boolean);
  let matched = false;
  for (const entry of entries) {
    const commaIdx = entry.indexOf(',');
    if (commaIdx <= 0) continue;
    const version = entry.slice(0, commaIdx);
    const candidate = entry.slice(commaIdx + 1);
    if (version !== 'v1' || !candidate) continue;
    const candidateBuf = Buffer.from(candidate, 'utf8');
    if (
      candidateBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(candidateBuf, expectedBuf)
    ) {
      matched = true;
      break;
    }
  }

  if (!matched) {
    throw new ApiError(401, 'Invalid webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
  }
};

export const handleResendWebhook = async (req, res, next) => {
  try {
    if (!isResendWebhookEnabled()) {
      return next(new ApiError(404, 'Resend webhook endpoint is disabled', 'ROUTE_NOT_FOUND'));
    }

    const secret = process.env.RESEND_WEBHOOK_SECRET ?? config.email?.resendWebhookSecret;
    const rawBody = req.rawBody ?? JSON.stringify(req.body || {});
    const svixId = req.headers['svix-id'];
    const svixTimestamp = req.headers['svix-timestamp'];
    const svixSignature = req.headers['svix-signature'];

    verifySvixSignature({
      rawBody,
      svixId,
      svixTimestamp,
      svixSignature,
      secret,
    });

    const event = req.body || {};
    const eventType = String(event.type || '').trim();
    const emailId = event.data?.email_id ? String(event.data.email_id).trim() : null;

    if (!eventType || !emailId) {
      return res.status(200).json({ received: true, ignored: true });
    }

    const logRecord = await EmailDeliveryLog.findOne({ providerMessageId: emailId });
    if (!logRecord) {
      return res.status(200).json({ received: true, matched: false });
    }

    const cleanSvixId = String(svixId).slice(0, 128);
    const alreadyProcessed = Array.isArray(logRecord.webhookEvents)
      && logRecord.webhookEvents.some((ev) => ev.svixId === cleanSvixId && ev.eventType === eventType);
    if (alreadyProcessed) {
      return res.status(200).json({ received: true, duplicate: true });
    }

    const now = new Date();
    const updateSet = {};
    let suppressionReason = null;

    if (eventType === 'email.sent' && logRecord.status === 'queued') {
      updateSet.status = 'sent';
    } else if (eventType === 'email.delivered') {
      updateSet.status = 'delivered';
      updateSet.deliveredAt = now;
    } else if (eventType === 'email.bounced') {
      updateSet.status = 'bounced';
      updateSet.bouncedAt = now;
      const bounceType = String(event.data?.bounce?.type || '').toLowerCase();
      if (bounceType !== 'transient') {
        suppressionReason = 'bounce';
      }
    } else if (eventType === 'email.complained') {
      updateSet.status = 'complained';
      updateSet.complainedAt = now;
      suppressionReason = 'complaint';
    }

    await EmailDeliveryLog.updateOne(
      { _id: logRecord._id },
      {
        ...(Object.keys(updateSet).length > 0 ? { $set: updateSet } : {}),
        $push: {
          webhookEvents: {
            $each: [{ eventType: eventType.slice(0, 64), svixId: cleanSvixId, receivedAt: now }],
            $slice: -20,
          },
        },
      }
    );

    if (suppressionReason && logRecord.user) {
      await User.updateOne(
        { _id: logRecord.user },
        {
          $set: {
            emailSuppressed: true,
            emailSuppressionReason: suppressionReason,
            emailSuppressedAt: now,
          },
        }
      );
      logger.warn(`Suppressed email delivery for user ${logRecord.user} due to ${suppressionReason}`);
    }

    return res.status(200).json({ received: true, matched: true, status: updateSet.status || logRecord.status });
  } catch (error) {
    return next(error);
  }
};
