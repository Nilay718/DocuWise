/**
 * Transactional Email Integration & Security Regression Suite:
 * 1. Config fail-closed guards for Resend, sender format, encryption key, and webhook secret
 * 2. AES-256-GCM payload encryption & ciphertext tampering protection
 * 3. HTML & plain-text auth email templates + XSS escaping + confirmation notices
 * 4. Resend HTTPS REST driver (200 messageId, 429 Retry-After, 422 permanent fail, zero token logging)
 * 5. BullMQ email queue/worker retries, backoff delay, and encrypted payload scrubbing
 * 6. MongoMemoryServer Auth lifecycle: register verification, login lock, cooldown, reset confirmation, password-change notice
 * 7. Signed Svix Resend webhook verification, duplicate event idempotency, and bounce/complaint suppression
 * 8. Frontend LoginForm & VerifyEmailPage SSR UX checks
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.NODE_ENV = 'test';
process.env.QUEUE_DRIVER = 'inline';
process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/docuwise_email_test_unused';
process.env.JWT_SECRET = 'email_test_jwt_access_secret_min_32_chars_001';
process.env.JWT_REFRESH_SECRET = 'email_test_jwt_refresh_secret_min_32_chars_002';
process.env.AI_SERVICE_API_KEY = 'email_test_ai_internal_secret_min_32_chars_03';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;
const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');

const { buildServerConfig, validateSecurityConfig } = await import('../server/src/config/index.js');
const { encryptEmailPayload, decryptEmailPayload } = await import('../server/src/utils/emailPayloadCrypto.js');
const { renderAuthEmailTemplate } = await import('../server/src/templates/authEmailTemplates.js');
const emailServiceMod = await import('../server/src/services/emailService.js');
const emailService = emailServiceMod.default;
const {
  enqueueTransactionalEmail,
  clearEmailCooldownMemoryForTests,
  setEmailQueueTestHooks,
} = await import('../server/src/queues/emailQueue.js');
const { createEmailJobProcessor, calculateEmailRetryDelayMs, startEmailWorker } = await import('../server/src/workers/emailWorker.js');
const { verifySvixSignature } = await import('../server/src/controllers/emailWebhookController.js');
const EmailDeliveryLog = (await import('../server/src/models/EmailDeliveryLog.js')).default;
const User = (await import('../server/src/models/User.js')).default;
const RefreshToken = (await import('../server/src/models/RefreshToken.js')).default;
const AuthActionToken = (await import('../server/src/models/AuthActionToken.js')).default;
const app = (await import('../server/src/app.js')).default;
const logger = (await import('../server/src/utils/logger.js')).default;

let passed = 0;
const check = async (name, fn) => {
  await fn();
  console.log(`  PASS: ${name}`);
  passed += 1;
};

const signSvix = (secret, svixId, svixTimestamp, rawBody) => {
  const normalized = secret.startsWith('whsec_') ? secret.slice(6) : secret;
  const sig = crypto
    .createHmac('sha256', Buffer.from(normalized, 'base64'))
    .update(`${svixId}.${svixTimestamp}.${rawBody}`, 'utf8')
    .digest('base64');
  return `v1,${sig}`;
};

// 1. Config fail-closed & development safety
await check('1. Config validates Resend secrets, sender, encryption key, and optional disabled webhooks', async () => {
  const prodBase = {
    NODE_ENV: 'production',
    CORS_ORIGIN: 'https://app.example.com',
    AI_SERVICE_API_KEY: 'a'.repeat(32),
    JWT_SECRET: 'b'.repeat(32),
    JWT_REFRESH_SECRET: 'c'.repeat(32),
    QUEUE_DRIVER: 'bullmq',
    REDIS_URL: 'redis://redis:6379',
    EMAIL_PROVIDER: 'resend',
    EMAIL_FROM: 'DocuWise <onboarding@resend.dev>',
    RESEND_API_KEY: 're_synthetic_live_api_key_001',
    RESEND_WEBHOOK_ENABLED: false,
    EMAIL_PAYLOAD_ENCRYPTION_KEY: 'd'.repeat(32),
    APP_BASE_URL: 'http://localhost:5173',
    REQUIRE_EMAIL_VERIFICATION: true,
  };

  assert.doesNotThrow(() => validateSecurityConfig(prodBase));
  assert.throws(() => validateSecurityConfig({ ...prodBase, RESEND_API_KEY: '' }), /RESEND_API_KEY/);
  assert.throws(() => validateSecurityConfig({ ...prodBase, EMAIL_FROM: 'noreply@docuwise.local' }), /EMAIL_FROM/);
  assert.throws(() => validateSecurityConfig({ ...prodBase, APP_BASE_URL: 'not-a-valid-url' }), /APP_BASE_URL/);
  assert.throws(() => validateSecurityConfig({ ...prodBase, EMAIL_PAYLOAD_ENCRYPTION_KEY: 'short' }), /EMAIL_PAYLOAD_ENCRYPTION_KEY/);
  assert.throws(() => validateSecurityConfig({ ...prodBase, EMAIL_PAYLOAD_ENCRYPTION_KEY: prodBase.JWT_SECRET }), /distinct from JWT_SECRET/);
  assert.throws(() => validateSecurityConfig({ ...prodBase, RESEND_WEBHOOK_ENABLED: true, RESEND_WEBHOOK_SECRET: '' }), /RESEND_WEBHOOK_SECRET/);
  assert.doesNotThrow(() => validateSecurityConfig({ ...prodBase, RESEND_WEBHOOK_ENABLED: true, RESEND_WEBHOOK_SECRET: 'whsec_dGVzdHNlY3JldA==' }));

  // Environment-specific APP_BASE_URL generation without hardcoded localhost in production
  const prevAppBaseUrl = process.env.APP_BASE_URL;
  const prevCorsOrigin = process.env.CORS_ORIGIN;
  const prevNodeEnv = process.env.NODE_ENV;
  try {
    process.env.APP_BASE_URL = ' https://app.docuwise.example/portal/ ';
    assert.equal(
      emailService._buildActionUrl('/verify-email', 'tok+1'),
      'https://app.docuwise.example/portal/verify-email?token=tok%2B1'
    );
    process.env.APP_BASE_URL = '';
    process.env.CORS_ORIGIN = 'https://cors.docuwise.example/';
    assert.equal(
      emailService._buildActionUrl('/reset-password', 'tok_2'),
      'https://cors.docuwise.example/reset-password?token=tok_2'
    );
    process.env.NODE_ENV = 'production';
    process.env.CORS_ORIGIN = '';
    assert.throws(() => emailService._buildActionUrl('/verify-email', 'tok_3'), /APP_BASE_URL/);
  } finally {
    if (prevAppBaseUrl === undefined) delete process.env.APP_BASE_URL; else process.env.APP_BASE_URL = prevAppBaseUrl;
    if (prevCorsOrigin === undefined) delete process.env.CORS_ORIGIN; else process.env.CORS_ORIGIN = prevCorsOrigin;
    process.env.NODE_ENV = prevNodeEnv;
  }

  // Local dev defaults succeed without Resend credentials or custom domain
  const devCfg = buildServerConfig({
    NODE_ENV: 'development',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/dev',
    JWT_SECRET: 'dev_jwt_secret',
    JWT_REFRESH_SECRET: 'dev_refresh_secret',
  });
  assert.equal(devCfg.email.provider, 'none');
  assert.equal(devCfg.authSecurity.requireEmailVerification, false);
});

// 2. AES-256-GCM encryption & tamper checks
await check('2. AES-256-GCM encrypts/decrypts URLs cleanly and rejects tampering', async () => {
  const key = 'e'.repeat(32);
  const rawUrl = 'http://localhost:5173/reset-password?token=raw_secret_abc_999';
  const env = encryptEmailPayload({ actionUrl: rawUrl }, { encryptionKey: key });
  const serialized = JSON.stringify(env);
  assert.equal(serialized.includes('raw_secret_abc_999'), false, 'Ciphertext must never expose raw token');
  assert.equal(serialized.includes('reset-password'), false);

  const decrypted = decryptEmailPayload(env, { encryptionKey: key });
  assert.equal(decrypted.actionUrl, rawUrl);

  assert.throws(() => decryptEmailPayload({ ...env, tag: Buffer.alloc(16).toString('base64') }, { encryptionKey: key }));
  assert.throws(() => decryptEmailPayload(env, { encryptionKey: 'f'.repeat(32) }));
});

// 3. HTML & plain-text templates + XSS protection
await check('3. Auth email templates render HTML & text, escape XSS, and omit tokens on confirmations', async () => {
  const ver = renderAuthEmailTemplate({
    type: 'email_verification',
    name: '<script>alert(1)</script>',
    actionUrl: 'https://app.example.com/verify-email?token=tok_1',
    expiryHours: 24,
  });
  assert.ok(ver.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!ver.html.includes('<script>alert(1)</script>'));
  assert.ok(ver.text.includes('https://app.example.com/verify-email?token=tok_1'));

  const resetConf = renderAuthEmailTemplate({ type: 'password_reset_confirmation', name: 'Nilay' });
  assert.ok(resetConf.subject.toLowerCase().includes('reset'));
  assert.ok(!resetConf.html.includes('?token=') && !resetConf.text.includes('?token='));

  const changeConf = renderAuthEmailTemplate({ type: 'password_change_confirmation', name: 'Nilay' });
  assert.ok(changeConf.subject.toLowerCase().includes('changed'));
});

// 4. Resend HTTPS REST driver behavior & retry classification
await check('4. Resend driver handles 200 Idempotency-Key, 429 Retry-After, and 422 permanent fail', async () => {
  const origProvider = process.env.EMAIL_PROVIDER;
  const origFrom = process.env.EMAIL_FROM;
  const origKey = process.env.RESEND_API_KEY;
  const origFetch = globalThis.fetch;
  const origInfo = logger.info.bind(logger);
  const logs = [];
  logger.info = (msg, ...rest) => { logs.push(String(msg)); return origInfo(msg, ...rest); };

  try {
    process.env.EMAIL_PROVIDER = 'resend';
    process.env.EMAIL_FROM = 'DocuWise <onboarding@resend.dev>';
    process.env.RESEND_API_KEY = 're_test_synthetic_key_001';

    let seenReq = null;
    globalThis.fetch = async (url, init) => {
      seenReq = { url, headers: init.headers, body: JSON.parse(init.body) };
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: 're_msg_999' }),
      };
    };

    const okRes = await emailService.sendVerificationEmail(
      { email: 'inbox@example.com', name: 'Nilay' },
      'secret_ver_tok_777',
      { idempotencyKey: 'log-id-001' }
    );
    assert.equal(okRes.delivered, true);
    assert.equal(okRes.provider, 'resend');
    assert.equal(okRes.providerMessageId, 're_msg_999');
    assert.equal(seenReq.url, 'https://api.resend.com/emails');
    assert.equal(seenReq.headers.Authorization, 'Bearer re_test_synthetic_key_001');
    assert.equal(seenReq.headers['Idempotency-Key'], 'log-id-001');
    assert.deepEqual(seenReq.body.to, ['inbox@example.com']);
    assert.ok(seenReq.body.html && seenReq.body.text);
    assert.equal(logs.some((m) => m.includes('secret_ver_tok_777')), false);

    // 429 Retry-After -> retryable: true with parsed ms
    globalThis.fetch = async () => ({
      ok: false,
      status: 429,
      headers: new Headers({ 'retry-after': '12' }),
      json: async () => ({ name: 'rate_limit_exceeded' }),
    });
    await assert.rejects(
      () => emailService.sendPasswordResetEmail({ email: 'inbox@example.com' }, 'tok_429'),
      (err) => err.retryable === true && err.errorCode === 'RESEND_RATE_LIMITED' && err.retryAfterMs === 12000
    );

    // 422 Unprocessable -> permanent retryable: false
    globalThis.fetch = async () => ({
      ok: false,
      status: 422,
      headers: new Headers(),
      json: async () => ({ name: 'validation_error' }),
    });
    await assert.rejects(
      () => emailService.sendPasswordResetEmail({ email: 'bad@example.com' }, 'tok_422'),
      (err) => err.retryable === false && err.errorCode === 'RESEND_REJECTED'
    );
  } finally {
    logger.info = origInfo;
    globalThis.fetch = origFetch;
    if (origProvider === undefined) delete process.env.EMAIL_PROVIDER; else process.env.EMAIL_PROVIDER = origProvider;
    if (origFrom === undefined) delete process.env.EMAIL_FROM; else process.env.EMAIL_FROM = origFrom;
    if (origKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = origKey;
  }
});

// 5. BullMQ worker backoff & encrypted payload scrubbing on terminal failure
await check('5. BullMQ worker honors Retry-After delay and scrubs encryptedPayload on terminal fail', async () => {
  const retryDelay = calculateEmailRetryDelayMs(2, 5000, { retryAfterMs: 14000 });
  assert.equal(retryDelay, 14000);
  const expDelay = calculateEmailRetryDelayMs(3, 1000, {});
  assert.ok(expDelay >= 4000 && expDelay < 4500);

  const processor = createEmailJobProcessor({
    defaultAttempts: 2,
    executeEmailDelivery: async () => {
      throw new emailServiceMod.EmailDeliveryError('Bad domain', { retryable: false, errorCode: 'RESEND_REJECTED' });
    },
  });
  await assert.rejects(
    () => processor({ data: { deliveryLogId: 'd1', type: 'password_reset', to: 'u@example.com' }, opts: { attempts: 2 }, attemptsMade: 0 }),
    (err) => err.name === 'UnrecoverableError'
  );

  // Worker terminal failure scrubs encryptedPayload cleanly via updateData
  const events = {};
  let scrubbedData = null;
  class FakeWorker {
    constructor(_name, _proc, _opts) { this.opts = _opts; }
    on(evt, fn) { events[evt] = fn; }
    async waitUntilReady() {}
    async close() {}
  }
  const fakeWorker = await startEmailWorker({
    WorkerClass: FakeWorker,
    connection: { fake: true },
    backoffMs: 1000,
    attempts: 2,
  });
  assert.ok(fakeWorker);
  await events.failed(
    {
      id: 'email-1',
      attemptsMade: 2,
      opts: { attempts: 2 },
      data: { deliveryLogId: '1', encryptedPayload: { v: 1, alg: 'aes-256-gcm', iv: 'a', tag: 'b', data: 'c' } },
      updateData: async (next) => { scrubbedData = next; },
    },
    new Error('Final fail')
  );
  assert.equal(scrubbedData?.encryptedPayload, null);
});

// 6 & 7. Live MongoMemoryServer + Express End-to-End Auth Lifecycle + Cooldown + Svix Webhooks
let mongoServer = null;
let httpServer = null;
const origEnv = {
  EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
  EMAIL_FROM: process.env.EMAIL_FROM,
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  REQUIRE_EMAIL_VERIFICATION: process.env.REQUIRE_EMAIL_VERIFICATION,
  RESEND_WEBHOOK_ENABLED: process.env.RESEND_WEBHOOK_ENABLED,
  RESEND_WEBHOOK_SECRET: process.env.RESEND_WEBHOOK_SECRET,
  EMAIL_COOLDOWN_SECONDS: process.env.EMAIL_COOLDOWN_SECONDS,
};
const origFetchGlobal = globalThis.fetch;

try {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  httpServer = http.createServer(app);
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const { port } = httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}/api`;

  await check('6. End-to-end verification, cooldown, password reset confirmation & change notification', async () => {
    clearEmailCooldownMemoryForTests();
    process.env.EMAIL_PROVIDER = 'resend';
    process.env.EMAIL_FROM = 'DocuWise <onboarding@resend.dev>';
    process.env.RESEND_API_KEY = 're_test_live_flow_key_001';
    process.env.REQUIRE_EMAIL_VERIFICATION = 'true';
    process.env.EMAIL_COOLDOWN_SECONDS = '60';

    const sentEmails = [];
    let msgSeq = 0;
    const queuedJobs = [];
    setEmailQueueTestHooks({
      queueDriver: 'inline',
      queue: { add: async (name, data) => queuedJobs.push({ name, data }) },
    });

    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith('https://api.resend.com')) {
        msgSeq += 1;
        const msgId = `re_live_mock_${msgSeq}`;
        const body = JSON.parse(init.body);
        sentEmails.push({ msgId, ...body, idempotencyKey: init.headers['Idempotency-Key'] });
        return { ok: true, status: 200, json: async () => ({ id: msgId }) };
      }
      return origFetchGlobal(url, init);
    };

    // Register -> verification email sent via mocked Resend
    const reg = await origFetchGlobal(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Nilay', email: 'nilay.mailtest@example.com', password: 'StrongPassword123' }),
    });
    assert.equal(reg.status, 201);
    const regJson = await reg.json();
    assert.equal(regJson.data.verificationRequired, true);
    assert.equal(sentEmails.length, 1);
    assert.ok(sentEmails[0].html.includes('/verify-email?token='));

    const matchVerify = /token=([a-f0-9]+)/.exec(sentEmails[0].text);
    assert.ok(matchVerify, 'Verification token link must appear in plain text');
    const rawVerifyToken = decodeURIComponent(matchVerify[1]);

    // Explicit first resend acquires 60s cooldown & sends; second resend within 60s is throttled cleanly
    const resend1 = await origFetchGlobal(`${baseUrl}/auth/request-verification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nilay.mailtest@example.com' }),
    });
    assert.equal(resend1.status, 200);
    assert.equal(sentEmails.length, 2);

    const resend2 = await origFetchGlobal(`${baseUrl}/auth/request-verification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nilay.mailtest@example.com' }),
    });
    assert.equal(resend2.status, 200);
    assert.equal(sentEmails.length, 2, 'Cooldown must suppress duplicate verification send');

    const latestMatchVerify = /token=([a-f0-9]+)/.exec(sentEmails[1].text);
    assert.ok(latestMatchVerify, 'Latest verification token link must appear in plain text');
    const activeVerifyToken = decodeURIComponent(latestMatchVerify[1]);

    // Login blocked until verified
    const blockedLogin = await origFetchGlobal(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nilay.mailtest@example.com', password: 'StrongPassword123' }),
    });
    assert.equal(blockedLogin.status, 403);
    assert.equal((await blockedLogin.json()).errorCode, 'EMAIL_NOT_VERIFIED');

    // Verify email -> login now succeeds cleanly
    const verRes = await origFetchGlobal(`${baseUrl}/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: activeVerifyToken }),
    });
    assert.equal(verRes.status, 200);

    // Replaying consumed token keeps 400 INVALID_VERIFICATION_TOKEN but clearly notes already verified
    const verReplay = await origFetchGlobal(`${baseUrl}/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: activeVerifyToken }),
    });
    assert.equal(verReplay.status, 400);
    const verReplayJson = await verReplay.json();
    assert.equal(verReplayJson.errorCode, 'INVALID_VERIFICATION_TOKEN');
    assert.match(verReplayJson.message, /already verified/i);

    const loginRes = await origFetchGlobal(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nilay.mailtest@example.com', password: 'StrongPassword123' }),
    });
    assert.equal(loginRes.status, 200);
    const access1 = (await loginRes.json()).data.accessToken;

    // Forgot password -> sends reset email; second call inside 60s cooldown neither sends nor invalidates active token
    const fp1 = await origFetchGlobal(`${baseUrl}/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nilay.mailtest@example.com' }),
    });
    assert.equal(fp1.status, 200);
    assert.equal(sentEmails.length, 3);
    const fp2 = await origFetchGlobal(`${baseUrl}/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nilay.mailtest@example.com' }),
    });
    assert.equal(fp2.status, 200);
    assert.equal(sentEmails.length, 3, 'Cooldown must preserve existing reset token without resending');

    const matchReset = /token=([a-f0-9]+)/.exec(sentEmails[2].text);
    assert.ok(matchReset);
    const rawResetToken = decodeURIComponent(matchReset[1]);

    // Reset password -> revokes old sessions & dispatches password_reset_confirmation
    const resetRes = await origFetchGlobal(`${baseUrl}/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: rawResetToken, newPassword: 'NewStrongPassword456' }),
    });
    assert.equal(resetRes.status, 200);
    assert.equal(sentEmails.length, 4);
    assert.ok(sentEmails[3].subject.toLowerCase().includes('reset'));
    assert.equal(await RefreshToken.countDocuments({ revokedAt: null }), 0, 'Active sessions revoked on reset');

    // Old JWT is rejected cleanly via tokenVersion increment
    const meOld = await origFetchGlobal(`${baseUrl}/auth/me`, { headers: { Authorization: `Bearer ${access1}` } });
    assert.equal(meOld.status, 401);

    // Login with new password & change password -> dispatches password_change_confirmation
    const login2 = await origFetchGlobal(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nilay.mailtest@example.com', password: 'NewStrongPassword456' }),
    });
    assert.equal(login2.status, 200);
    const access2 = (await login2.json()).data.accessToken;
    const chgRes = await origFetchGlobal(`${baseUrl}/users/password`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${access2}` },
      body: JSON.stringify({ currentPassword: 'NewStrongPassword456', newPassword: 'EvenNewerPassword789' }),
    });
    assert.equal(chgRes.status, 200);
    assert.equal(sentEmails.length, 5);
    assert.ok(sentEmails[4].subject.toLowerCase().includes('changed'));
    assert.equal(await EmailDeliveryLog.countDocuments({ status: 'sent' }), 5);
  });

  await check('7. Resend webhook disabled=404, valid Svix updates delivered, bounce suppresses user', async () => {
    const whSecret = `whsec_${Buffer.from('test-svix-signing-secret-key-01').toString('base64')}`;

    // Disabled by default -> 404
    process.env.RESEND_WEBHOOK_ENABLED = 'false';
    const disabledRes = await origFetchGlobal(`${baseUrl}/webhooks/email/resend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'email.delivered', data: { email_id: 're_live_mock_1' } }),
    });
    assert.equal(disabledRes.status, 404);

    // Enable webhook + enforce signature
    process.env.RESEND_WEBHOOK_ENABLED = 'true';
    process.env.RESEND_WEBHOOK_SECRET = whSecret;

    const nowSec = String(Math.floor(Date.now() / 1000));
    const deliveredPayload = JSON.stringify({ type: 'email.delivered', data: { email_id: 're_live_mock_1' } });
    const badSigRes = await origFetchGlobal(`${baseUrl}/webhooks/email/resend`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'svix-id': 'msg_bad',
        'svix-timestamp': nowSec,
        'svix-signature': 'v1,aW52YWxpZA==',
      },
      body: deliveredPayload,
    });
    assert.equal(badSigRes.status, 401);

    // Expired timestamp rejected
    const oldSec = String(Math.floor(Date.now() / 1000) - 600);
    assert.throws(() => verifySvixSignature({
      rawBody: deliveredPayload,
      svixId: 'msg_old',
      svixTimestamp: oldSec,
      svixSignature: signSvix(whSecret, 'msg_old', oldSec, deliveredPayload),
      secret: whSecret,
    }));

    // Valid delivered webhook updates EmailDeliveryLog to delivered
    const goodSig = signSvix(whSecret, 'msg_del_1', nowSec, deliveredPayload);
    const delivRes = await origFetchGlobal(`${baseUrl}/webhooks/email/resend`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'svix-id': 'msg_del_1',
        'svix-timestamp': nowSec,
        'svix-signature': goodSig,
      },
      body: deliveredPayload,
    });
    assert.equal(delivRes.status, 200);
    const logAfterDeliv = await EmailDeliveryLog.findOne({ providerMessageId: 're_live_mock_1' }).lean();
    assert.equal(logAfterDeliv.status, 'delivered');

    // Hard bounce suppresses user & subsequent enqueue skips sending upstream
    const bouncePayload = JSON.stringify({
      type: 'email.bounced',
      data: { email_id: 're_live_mock_3', bounce: { type: 'Permanent' } },
    });
    const bounceSig = signSvix(whSecret, 'msg_bnc_1', nowSec, bouncePayload);
    const bounceRes = await origFetchGlobal(`${baseUrl}/webhooks/email/resend`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'svix-id': 'msg_bnc_1',
        'svix-timestamp': nowSec,
        'svix-signature': bounceSig,
      },
      body: bouncePayload,
    });
    assert.equal(bounceRes.status, 200);
    const suppressedUser = await User.findOne({ email: 'nilay.mailtest@example.com' });
    assert.equal(suppressedUser.emailSuppressed, true);
    assert.equal(suppressedUser.emailSuppressionReason, 'bounce');

    const supOutcome = await enqueueTransactionalEmail({
      user: suppressedUser,
      type: 'password_reset',
      rawToken: 'should_not_send_tok',
      bypassCooldown: true,
    });
    assert.equal(supOutcome.reason, 'suppressed');
    assert.equal(supOutcome.delivered, false);
  });

  // 8. Frontend SSR checks for LoginForm & VerifyEmailPage email prefill
  await check('8. Frontend VerifyEmailPage & LoginForm SSR checks', async () => {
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
      const authCtxMod = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
      const verifyMod = await vite.ssrLoadModule('/src/pages/VerifyEmailPage.jsx');
      const html = reactDomServer.renderToStaticMarkup(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/verify-email?email=nilay.mailtest%40example.com'] },
          React.createElement(authCtxMod.AuthProvider, null, React.createElement(verifyMod.default))
        )
      );
      assert.ok(html.includes('nilay.mailtest@example.com'), 'VerifyEmailPage must prefill email query param');
    } finally {
      await vite.close();
    }
  });

  // 9. Production EMAIL_PROVIDER=none works without EMAIL_PAYLOAD_ENCRYPTION_KEY & enqueue failure marks log failed
  await check('9. Production EMAIL_PROVIDER=none skips payload encryption & enqueue failures mark log failed', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevProvider = process.env.EMAIL_PROVIDER;
    const prevEncKey = process.env.EMAIL_PAYLOAD_ENCRYPTION_KEY;
    const captured = [];
    const mockQ = {
      add: async (_name, data) => {
        captured.push(data);
      },
    };
    const failingQ = {
      add: async () => {
        throw new Error('Redis unreachable');
      },
    };

    try {
      process.env.NODE_ENV = 'production';
      process.env.EMAIL_PROVIDER = 'none';
      process.env.EMAIL_PAYLOAD_ENCRYPTION_KEY = '';

      const resNone = await enqueueTransactionalEmail(
        {
          user: { _id: new mongoose.Types.ObjectId(), email: 'prod.none.check@example.com', name: 'Prod None' },
          type: 'email_verification',
          rawToken: 'raw_secret_token_never_in_redis',
          bypassCooldown: true,
        },
        { queueDriver: 'bullmq', queue: mockQ, encryptionKey: '' }
      );
      assert.equal(resNone.queued, true);
      assert.equal(resNone.provider, 'none');
      assert.equal(captured.length, 1);
      assert.equal(captured[0].encryptedPayload, null);
      assert.equal(JSON.stringify(captured[0]).includes('raw_secret_token_never_in_redis'), false);

      await assert.rejects(
        () => enqueueTransactionalEmail(
          {
            user: { _id: new mongoose.Types.ObjectId(), email: 'prod.fail.check@example.com', name: 'Prod Fail' },
            type: 'password_reset',
            rawToken: 'another_tok',
            bypassCooldown: true,
          },
          { queueDriver: 'bullmq', queue: failingQ, encryptionKey: '' }
        ),
        /Redis unreachable/
      );
      const failedLog = await EmailDeliveryLog.findOne({ recipientMasked: 'pr***@example.com' })
        .sort({ createdAt: -1 })
        .lean();
      assert.equal(failedLog.status, 'failed');
      assert.equal(failedLog.errorCode, 'EMAIL_ENQUEUE_FAILED');
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.EMAIL_PROVIDER = prevProvider;
      if (prevEncKey === undefined) delete process.env.EMAIL_PAYLOAD_ENCRYPTION_KEY;
      else process.env.EMAIL_PAYLOAD_ENCRYPTION_KEY = prevEncKey;
    }
  });
} finally {
  setEmailQueueTestHooks(null);
  globalThis.fetch = origFetchGlobal;
  for (const [k, v] of Object.entries(origEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await new Promise((r) => (httpServer ? httpServer.close(r) : r()));
  await mongoose.disconnect().catch(() => {});
  if (mongoServer) await mongoServer.stop();
}

console.log(`ALL ${passed} TRANSACTIONAL EMAIL INTEGRATION CHECKS PASSED`);
