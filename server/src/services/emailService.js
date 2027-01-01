import config, {
  extractEmailAddress,
  isPlaceholderSecret,
  normalizeHttpBaseUrl,
  resolveAppBaseUrl,
} from '../config/index.js';
import { renderAuthEmailTemplate } from '../templates/authEmailTemplates.js';
import logger from '../utils/logger.js';

const RESEND_EMAILS_ENDPOINT = 'https://api.resend.com/emails';
let testEmailSink = null;

/**
 * Typed delivery error carrying retryability and parsed Retry-After metadata.
 */
export class EmailDeliveryError extends Error {
  constructor(message, {
    retryable = true,
    errorCode = 'EMAIL_DELIVERY_FAILED',
    statusCode = null,
    retryAfterMs = null,
  } = {}) {
    super(message);
    this.name = 'EmailDeliveryError';
    this.retryable = Boolean(retryable);
    this.errorCode = errorCode;
    this.statusCode = statusCode;
    this.retryAfterMs = retryAfterMs;
  }
}

export const parseRetryAfterMs = (rawHeader) => {
  if (!rawHeader) return null;
  const trimmed = String(rawHeader).trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const secs = Number.parseInt(trimmed, 10);
    return Math.min(120000, Math.max(1000, secs * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) {
      return Math.min(120000, Math.max(1000, delta));
    }
  }
  return null;
};

/**
 * Register an in-memory delivery callback strictly for automated tests (NODE_ENV === 'test').
 */
export const setTestEmailSink = (handler) => {
  if (process.env.NODE_ENV !== 'test' && config.env !== 'test') {
    throw new Error('Test email sink can only be configured in test environment');
  }
  testEmailSink = typeof handler === 'function' ? handler : null;
};

class EmailService {
  _resolveProvider() {
    return (process.env.EMAIL_PROVIDER || config.email?.provider || 'none').trim().toLowerCase();
  }

  _buildActionUrl(pathSuffix, token) {
    const rawExplicit = process.env.APP_BASE_URL !== undefined
      ? process.env.APP_BASE_URL
      : config.email?.appBaseUrl;
    const rawCors = process.env.CORS_ORIGIN !== undefined
      ? process.env.CORS_ORIGIN
      : config.cors?.origin;
    const resolvedBase = resolveAppBaseUrl(rawExplicit, rawCors, process.env.NODE_ENV || config.env);
    const normalizedBase = normalizeHttpBaseUrl(resolvedBase);
    if (!normalizedBase) {
      throw new Error('APP_BASE_URL must be configured as a valid HTTP(S) URL to generate email action links');
    }
    const normalizedSuffix = String(pathSuffix || '').startsWith('/')
      ? String(pathSuffix)
      : `/${String(pathSuffix || '')}`;
    return `${normalizedBase}${normalizedSuffix}?token=${encodeURIComponent(token)}`;
  }

  _resolveSenderAddress(provider) {
    const rawFrom = String(process.env.EMAIL_FROM || config.email?.from || '').trim();
    if (!rawFrom) {
      if (provider === 'resend') return '';
      return 'noreply@docuwise.local';
    }
    return rawFrom;
  }

  async deliverPreparedEmail({
    type,
    to,
    name = '',
    subject = null,
    actionUrl = '',
    rawToken = null,
    idempotencyKey = null,
    timeoutMs = null,
    resendEndpoint = null,
    timestamp = null,
  }) {
    const rendered = renderAuthEmailTemplate({
      type,
      name,
      actionUrl,
      expiryMinutes: config.authSecurity?.passwordResetExpiryMinutes || 15,
      expiryHours: config.authSecurity?.emailVerificationExpiryHours || 24,
      timestamp: timestamp || new Date(),
    });
    const effectiveSubject = subject || rendered.subject;

    if (testEmailSink && (process.env.NODE_ENV === 'test' || config.env === 'test')) {
      let sinkToken = rawToken;
      if (!sinkToken && actionUrl) {
        try {
          sinkToken = new URL(actionUrl).searchParams.get('token');
        } catch {
          sinkToken = rawToken;
        }
      }
      await testEmailSink({
        type,
        to,
        subject: effectiveSubject,
        actionUrl,
        html: rendered.html,
        text: rendered.text,
        token: sinkToken,
        idempotencyKey,
      });
    }

    const provider = this._resolveProvider();
    const requestTimeoutMs = Number(timeoutMs) > 0
      ? Number(timeoutMs)
      : (config.email?.requestTimeoutMs || 10000);

    if (provider === 'resend') {
      const apiKey = String(process.env.RESEND_API_KEY || config.email?.resendApiKey || '').trim();
      if (!apiKey || isPlaceholderSecret(apiKey)) {
        throw new EmailDeliveryError('Resend API key is not configured', {
          retryable: false,
          errorCode: 'RESEND_CONFIG_MISSING',
          statusCode: 500,
        });
      }

      const fromAddress = this._resolveSenderAddress('resend');
      const extractedEmail = extractEmailAddress(fromAddress);
      if (!extractedEmail || extractedEmail.endsWith('.local') || extractedEmail.endsWith('.invalid')) {
        throw new EmailDeliveryError('Valid non-.local EMAIL_FROM sender address is required for Resend', {
          retryable: false,
          errorCode: 'RESEND_INVALID_SENDER',
          statusCode: 400,
        });
      }

      const replyTo = String(process.env.EMAIL_REPLY_TO || config.email?.replyTo || '').trim();
      const headers = {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      };
      if (idempotencyKey) {
        headers['Idempotency-Key'] = String(idempotencyKey).slice(0, 256);
      }

      const endpoint = resendEndpoint || RESEND_EMAILS_ENDPOINT;
      let response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            from: fromAddress,
            to: [to],
            subject: effectiveSubject,
            html: rendered.html,
            text: rendered.text,
            ...(replyTo ? { reply_to: replyTo } : {}),
            tags: [{ name: 'email_type', value: String(type) }],
          }),
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
      } catch (err) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        const reason = isTimeout ? 'Resend delivery timed out' : 'Resend network request failed';
        logger.warn(`Failed ${type} email via resend: ${reason}`);
        throw new EmailDeliveryError(reason, {
          retryable: true,
          errorCode: isTimeout ? 'RESEND_TIMEOUT' : 'RESEND_NETWORK_ERROR',
          statusCode: isTimeout ? 504 : 503,
        });
      }

      let resJson = null;
      try {
        resJson = await response.json();
      } catch {
        resJson = null;
      }

      if (response.ok) {
        const providerMessageId = resJson?.id ? String(resJson.id) : null;
        logger.info(`Dispatched ${type} email via resend (messageId=${providerMessageId || 'unknown'})`);
        return {
          delivered: true,
          provider: 'resend',
          providerMessageId,
        };
      }

      const status = Number(response.status || 500);
      const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'));
      const providerErrName = resJson?.name ? String(resJson.name).slice(0, 64) : `HTTP_${status}`;

      if (status === 429) {
        logger.warn(`Rate-limited delivering ${type} email via resend (HTTP 429)`);
        throw new EmailDeliveryError('Resend API rate limit exceeded', {
          retryable: true,
          errorCode: 'RESEND_RATE_LIMITED',
          statusCode: 429,
          retryAfterMs,
        });
      }

      if (status >= 500) {
        logger.warn(`Upstream failure delivering ${type} email via resend (HTTP ${status})`);
        throw new EmailDeliveryError(`Resend API error (HTTP ${status})`, {
          retryable: true,
          errorCode: 'RESEND_UPSTREAM_ERROR',
          statusCode: status,
          retryAfterMs,
        });
      }

      // 400 / 401 / 403 / 422 are configuration or permanent payload rejections — never retry
      logger.warn(`Permanent rejection delivering ${type} email via resend (HTTP ${status}, code=${providerErrName})`);
      throw new EmailDeliveryError(`Resend rejected email request (HTTP ${status})`, {
        retryable: false,
        errorCode: status === 401 || status === 403 ? 'RESEND_AUTH_REJECTED' : 'RESEND_REJECTED',
        statusCode: status,
      });
    }

    if (provider === 'webhook') {
      const webhookUrl = (process.env.EMAIL_WEBHOOK_URL || config.email?.webhookUrl || '').trim();
      if (!webhookUrl) {
        logger.warn(`EMAIL_PROVIDER=webhook configured without EMAIL_WEBHOOK_URL; skipping ${type} delivery`);
        return { delivered: false, provider: 'webhook', reason: 'missing_webhook_url' };
      }

      const headers = { 'Content-Type': 'application/json' };
      const webhookToken = (process.env.EMAIL_WEBHOOK_TOKEN || config.email?.webhookToken || '').trim();
      if (webhookToken) {
        headers.Authorization = `Bearer ${webhookToken}`;
      }

      let response;
      try {
        response = await fetch(webhookUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            to,
            from: this._resolveSenderAddress('webhook'),
            subject: effectiveSubject,
            actionUrl,
            type,
            html: rendered.html,
            text: rendered.text,
          }),
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
      } catch (err) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        const reason = isTimeout ? 'Email webhook delivery timed out' : 'Email webhook delivery failed';
        logger.warn(`Failed ${type} email via webhook: ${reason}`);
        throw new EmailDeliveryError(reason, {
          retryable: true,
          errorCode: isTimeout ? 'WEBHOOK_TIMEOUT' : 'WEBHOOK_NETWORK_ERROR',
          statusCode: isTimeout ? 504 : 503,
        });
      }
      if (!response?.ok) {
        const status = response?.status || 'unknown';
        logger.warn(`Failed ${type} email via webhook: HTTP ${status}`);
        const retryable = Number(status) === 429 || Number(status) >= 500 || status === 'unknown';
        throw new EmailDeliveryError(`Email webhook returned HTTP ${status}`, {
          retryable,
          errorCode: retryable ? 'WEBHOOK_UPSTREAM_ERROR' : 'WEBHOOK_REJECTED',
          statusCode: Number.isFinite(Number(status)) ? Number(status) : 502,
          retryAfterMs: parseRetryAfterMs(response.headers?.get?.('retry-after')),
        });
      }
      logger.info(`Dispatched ${type} email via webhook`);
      return { delivered: true, provider: 'webhook' };
    }

    if (provider === 'none') {
      // Never log raw tokens or URLs to console/files
      logger.info(`Generated ${type} token; external email delivery skipped because EMAIL_PROVIDER=none`);
      return { delivered: false, provider: 'none' };
    }

    throw new EmailDeliveryError(
      `Unsupported EMAIL_PROVIDER "${provider}". Supported providers are "resend", "webhook", and "none"; SMTP transport is not configured.`,
      { retryable: false, errorCode: 'UNSUPPORTED_EMAIL_PROVIDER', statusCode: 400 }
    );
  }

  async sendPasswordResetEmail(user, rawToken, options = {}) {
    const actionUrl = this._buildActionUrl('/reset-password', rawToken);
    return this.deliverPreparedEmail({
      type: 'password_reset',
      to: user.email,
      name: user.name || '',
      actionUrl,
      rawToken,
      idempotencyKey: options.idempotencyKey,
      timeoutMs: options.timeoutMs,
      resendEndpoint: options.resendEndpoint,
    });
  }

  async sendVerificationEmail(user, rawToken, options = {}) {
    const actionUrl = this._buildActionUrl('/verify-email', rawToken);
    return this.deliverPreparedEmail({
      type: 'email_verification',
      to: user.email,
      name: user.name || '',
      actionUrl,
      rawToken,
      idempotencyKey: options.idempotencyKey,
      timeoutMs: options.timeoutMs,
      resendEndpoint: options.resendEndpoint,
    });
  }

  async sendPasswordResetConfirmationEmail(user, options = {}) {
    return this.deliverPreparedEmail({
      type: 'password_reset_confirmation',
      to: user.email,
      name: user.name || '',
      idempotencyKey: options.idempotencyKey,
      timeoutMs: options.timeoutMs,
      resendEndpoint: options.resendEndpoint,
    });
  }

  async sendPasswordChangeConfirmationEmail(user, options = {}) {
    return this.deliverPreparedEmail({
      type: 'password_change_confirmation',
      to: user.email,
      name: user.name || '',
      idempotencyKey: options.idempotencyKey,
      timeoutMs: options.timeoutMs,
      resendEndpoint: options.resendEndpoint,
    });
  }
}

export default new EmailService();
