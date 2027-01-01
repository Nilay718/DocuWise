/**
 * Targeted Phase 1 verification for:
 * 1. EmailService provider validation (none, webhook HTTP POST, explicit rejection of smtp/invalid)
 * 2. Production startup EMAIL_PROVIDER / EMAIL_WEBHOOK_URL guards
 * 3. Client auth validation alignment (8-char minimum) and Vite SSR checks for Forgot/Reset/Verify/Profile/Login
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/isolated_unused';
process.env.JWT_SECRET = 'targeted_test_access_secret_key_0001';
process.env.JWT_REFRESH_SECRET = 'targeted_test_refresh_secret_key_0002';

const emailServiceModule = await import('../server/src/services/emailService.js');
const emailService = emailServiceModule.default;
const { validateSecurityConfig } = await import('../server/src/config/index.js');
const logger = (await import('../server/src/utils/logger.js')).default;

const {
  MIN_PASSWORD_LENGTH,
  validatePasswordUpdate,
  validateResetPassword,
} = await import('../client/src/utils/authValidation.js');

let passed = 0;
let failed = 0;

const runCase = async (name, fn) => {
  try {
    await fn();
    console.log(`  PASSED: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  FAILED: ${name} -> ${err.message}`);
    if (err.stack) console.error(err.stack);
    failed += 1;
  }
};

await runCase('1. EmailService handles none without leaking tokens, delivers via webhook, and explicitly rejects smtp', async () => {
  const origProvider = process.env.EMAIL_PROVIDER;
  const origWebhookUrl = process.env.EMAIL_WEBHOOK_URL;
  const origFetch = globalThis.fetch;
  const origLoggerInfo = logger.info.bind(logger);
  const loggedMessages = [];

  logger.info = (msg, ...rest) => {
    loggedMessages.push(String(msg));
    return origLoggerInfo(msg, ...rest);
  };

  try {
    const rawSecretToken = 'super_secret_reset_token_never_log_123456';
    const user = { email: 'user@example.com' };

    // EMAIL_PROVIDER=none skips delivery cleanly and NEVER logs raw token
    process.env.EMAIL_PROVIDER = 'none';
    const noneRes = await emailService.sendPasswordResetEmail(user, rawSecretToken);
    assert.deepEqual(noneRes, { delivered: false, provider: 'none' });
    assert.equal(loggedMessages.some((m) => m.includes(rawSecretToken)), false, 'Raw reset token must never be logged');

    // EMAIL_PROVIDER=smtp explicitly rejects (does not silently appear functional)
    process.env.EMAIL_PROVIDER = 'smtp';
    await assert.rejects(
      () => emailService.sendPasswordResetEmail(user, rawSecretToken),
      /Unsupported EMAIL_PROVIDER "smtp"/
    );

    // EMAIL_PROVIDER=webhook delivers structured payload via fetch without logging token
    const webhookCalls = [];
    globalThis.fetch = async (url, init) => {
      webhookCalls.push({ url, init, body: JSON.parse(init.body) });
      return { ok: true, status: 202 };
    };
    process.env.EMAIL_PROVIDER = 'webhook';
    process.env.EMAIL_WEBHOOK_URL = 'https://mailer.example.com/hook';
    const hookRes = await emailService.sendVerificationEmail(user, 'verify_token_abc_999');
    assert.deepEqual(hookRes, { delivered: true, provider: 'webhook' });
    assert.equal(webhookCalls.length, 1);
    assert.equal(webhookCalls[0].url, 'https://mailer.example.com/hook');
    assert.equal(webhookCalls[0].body.type, 'email_verification');
    assert.equal(webhookCalls[0].body.to, 'user@example.com');
    assert.ok(webhookCalls[0].init.signal instanceof AbortSignal, 'Webhook fetch must configure an AbortSignal timeout');
    assert.equal(loggedMessages.some((m) => m.includes('verify_token_abc_999')), false);

    // Bounded webhook timeout aborts real hung HTTP requests safely without leaking URL or secret token
    process.env.EMAIL_WEBHOOK_TOKEN = 'super_secret_webhook_bearer_token_999';
    globalThis.fetch = origFetch;
    const slowWebhookServer = http.createServer((_req, _res) => {
      // Intentionally never respond so AbortSignal timeout triggers cleanly
    });
    await new Promise((resolve) => slowWebhookServer.listen(0, '127.0.0.1', resolve));
    const slowPort = slowWebhookServer.address().port;
    process.env.EMAIL_WEBHOOK_URL = `http://127.0.0.1:${slowPort}/slow-hook`;
    try {
      await assert.rejects(
        () => emailService.sendPasswordResetEmail(user, rawSecretToken, { timeoutMs: 60 }),
        (err) => err.message === 'Email webhook delivery timed out'
          && !err.message.includes('super_secret_webhook_bearer_token_999')
          && !err.message.includes('slow-hook')
      );
    } finally {
      await new Promise((resolve) => {
        slowWebhookServer.closeAllConnections?.();
        slowWebhookServer.close(resolve);
      });
    }

    // Non-2xx and network failures reject cleanly without exposing secrets or upstream body
    globalThis.fetch = async () => ({ ok: false, status: 502, text: async () => 'upstream internal trace secret' });
    await assert.rejects(
      () => emailService.sendPasswordResetEmail(user, rawSecretToken),
      (err) => err.message === 'Email webhook returned HTTP 502' && !err.message.includes('upstream internal')
    );
    globalThis.fetch = async () => { throw new TypeError('connect ECONNREFUSED 10.0.0.12:8443'); };
    await assert.rejects(
      () => emailService.sendPasswordResetEmail(user, rawSecretToken),
      (err) => err.message === 'Email webhook delivery failed' && !err.message.includes('10.0.0.12')
    );
    delete process.env.EMAIL_WEBHOOK_TOKEN;

    // Production config rejects EMAIL_PROVIDER=webhook without valid EMAIL_WEBHOOK_URL
    // and rejects REQUIRE_EMAIL_VERIFICATION=true when EMAIL_PROVIDER=none
    const validProdBase = {
      NODE_ENV: 'production',
      CORS_ORIGIN: 'https://app.docuwise.io',
      AI_SERVICE_API_KEY: 'a'.repeat(32),
      JWT_SECRET: 'b'.repeat(32),
      JWT_REFRESH_SECRET: 'c'.repeat(32),
      EMAIL_PROVIDER: 'none',
      REQUIRE_EMAIL_VERIFICATION: false,
    };
    assert.doesNotThrow(() => validateSecurityConfig(validProdBase));
    assert.throws(
      () => validateSecurityConfig({ ...validProdBase, EMAIL_PROVIDER: 'webhook', EMAIL_WEBHOOK_URL: '' }),
      /EMAIL_WEBHOOK_URL/
    );
    assert.throws(
      () => validateSecurityConfig({ ...validProdBase, REQUIRE_EMAIL_VERIFICATION: true, EMAIL_PROVIDER: 'none' }),
      /REQUIRE_EMAIL_VERIFICATION/
    );
  } finally {
    logger.info = origLoggerInfo;
    globalThis.fetch = origFetch;
    if (origProvider === undefined) delete process.env.EMAIL_PROVIDER;
    else process.env.EMAIL_PROVIDER = origProvider;
    if (origWebhookUrl === undefined) delete process.env.EMAIL_WEBHOOK_URL;
    else process.env.EMAIL_WEBHOOK_URL = origWebhookUrl;
  }
});

await runCase('2. Frontend password validation aligns with backend 8-character minimum', async () => {
  assert.equal(MIN_PASSWORD_LENGTH, 8);
  assert.equal(validatePasswordUpdate({ newPassword: 'short7', confirmPassword: 'short7' }).valid, false);
  assert.equal(validatePasswordUpdate({ newPassword: 'validPass8', confirmPassword: 'mismatch' }).valid, false);
  assert.equal(validatePasswordUpdate({ newPassword: 'validPass8', confirmPassword: 'validPass8' }).valid, true);
  assert.equal(validateResetPassword({ token: 'short', newPassword: 'validPass8', confirmPassword: 'validPass8' }).valid, false);
  assert.equal(validateResetPassword({ token: 'x'.repeat(24), newPassword: 'validPass8', confirmPassword: 'validPass8' }).valid, true);
});

await runCase('3. Vite SSR renders LoginPage (with Forgot link), ForgotPasswordPage, ResetPasswordPage, VerifyEmailPage, and ProfilePage', async () => {
  const viteMod = await import(pathToFileURL(path.resolve('client/node_modules/vite/dist/node/index.js')).href);
  const reactMod = await import(pathToFileURL(path.resolve('client/node_modules/react/index.js')).href);
  const reactDomServer = await import(pathToFileURL(path.resolve('client/node_modules/react-dom/server.js')).href);
  const routerMod = await import(pathToFileURL(path.resolve('client/node_modules/react-router-dom/dist/index.js')).href);

  const vite = await viteMod.createServer({
    root: path.resolve('client'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const React = reactMod.default;
    const { MemoryRouter } = routerMod;
    const { AuthProvider } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');

    const checks = [
      { modulePath: '/src/pages/LoginPage.jsx', route: '/login', expectedSubstrings: ['Sign in', '/forgot-password', 'Forgot password?'] },
      { modulePath: '/src/pages/RegisterPage.jsx', route: '/register', expectedSubstrings: ['Create account'] },
      { modulePath: '/src/pages/ForgotPasswordPage.jsx', route: '/forgot-password', expectedSubstrings: ['Reset password', 'Send reset instructions'] },
      { modulePath: '/src/pages/ResetPasswordPage.jsx', route: '/reset-password?token=' + 't'.repeat(24), expectedSubstrings: ['Choose a new password', 'At least 8 characters'] },
      { modulePath: '/src/pages/VerifyEmailPage.jsx', route: '/verify-email', expectedSubstrings: ['Verify your email', 'Request new verification email'], forbiddenSubstrings: ['Verify email token', 'Paste verification token'] },
      { modulePath: '/src/pages/VerifyEmailPage.jsx', route: '/verify-email?email=pending.user%40example.com&sent=1', expectedSubstrings: ['Check your inbox', 'pending.user@example.com', 'Resend verification email', 'Back to sign in'], forbiddenSubstrings: ['Verify email token', 'Paste verification token'] },
      { modulePath: '/src/pages/VerifyEmailPage.jsx', route: '/verify-email?token=' + 'v'.repeat(24), expectedSubstrings: ['Verifying your email address...'], forbiddenSubstrings: ['Verify email token', 'Paste verification token'] },
      { modulePath: '/src/pages/ProfilePage.jsx', route: '/profile', expectedSubstrings: ['Profile', 'Change password', 'Email unverified'] },
    ];

    for (const check of checks) {
      const Comp = (await vite.ssrLoadModule(check.modulePath)).default;
      const html = reactDomServer.renderToStaticMarkup(
        React.createElement(
          AuthProvider,
          null,
          React.createElement(MemoryRouter, { initialEntries: [check.route] }, React.createElement(Comp))
        )
      );
      for (const expected of check.expectedSubstrings) {
        assert.ok(html.includes(expected), `${check.modulePath} SSR missing "${expected}"`);
      }
      for (const forbidden of check.forbiddenSubstrings || []) {
        assert.equal(html.includes(forbidden), false, `${check.modulePath} SSR should not show "${forbidden}" on link route`);
      }
    }
  } finally {
    await vite.close();
  }
});

console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
if (failed > 0) process.exit(1);
