import config from '../config/index.js';
import logger from '../utils/logger.js';

let testEmailSink = null;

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
    const base = (process.env.APP_BASE_URL || config.email?.appBaseUrl || 'http://localhost:5173').replace(/\/+$/, '');
    return `${base}${pathSuffix}?token=${encodeURIComponent(token)}`;
  }

  async _dispatch({ type, to, subject, actionUrl, rawToken, timeoutMs }) {
    if (testEmailSink && (process.env.NODE_ENV === 'test' || config.env === 'test')) {
      await testEmailSink({ type, to, subject, actionUrl, token: rawToken });
    }

    const provider = this._resolveProvider();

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

      const webhookTimeoutMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : 10000;
      let response;
      try {
        response = await fetch(webhookUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            to,
            from: process.env.EMAIL_FROM || config.email?.from || 'noreply@docuwise.local',
            subject,
            actionUrl,
            type,
          }),
          signal: AbortSignal.timeout(webhookTimeoutMs),
        });
      } catch (err) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        const reason = isTimeout ? 'Email webhook delivery timed out' : 'Email webhook delivery failed';
        logger.warn(`Failed ${type} email via webhook: ${reason}`);
        throw new Error(reason);
      }
      if (!response?.ok) {
        const status = response?.status || 'unknown';
        logger.warn(`Failed ${type} email via webhook: HTTP ${status}`);
        throw new Error(`Email webhook returned HTTP ${status}`);
      }
      logger.info(`Dispatched ${type} email via webhook`);
      return { delivered: true, provider: 'webhook' };
    }

    if (provider === 'none') {
      // Never log raw tokens or URLs to console/files
      logger.info(`Generated ${type} token; external email delivery skipped because EMAIL_PROVIDER=none`);
      return { delivered: false, provider: 'none' };
    }

    throw new Error(
      `Unsupported EMAIL_PROVIDER "${provider}". Supported providers are "webhook" and "none"; SMTP transport is not configured.`
    );
  }

  async sendPasswordResetEmail(user, rawToken, options = {}) {
    const resetUrl = this._buildActionUrl('/reset-password', rawToken);
    return this._dispatch({
      type: 'password_reset',
      to: user.email,
      subject: 'Reset your DocuWise password',
      actionUrl: resetUrl,
      rawToken,
      timeoutMs: options.timeoutMs,
    });
  }

  async sendVerificationEmail(user, rawToken, options = {}) {
    const verifyUrl = this._buildActionUrl('/verify-email', rawToken);
    return this._dispatch({
      type: 'email_verification',
      to: user.email,
      subject: 'Verify your DocuWise email address',
      actionUrl: verifyUrl,
      rawToken,
      timeoutMs: options.timeoutMs,
    });
  }
}

export default new EmailService();
