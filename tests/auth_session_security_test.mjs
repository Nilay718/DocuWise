/**
 * Phase 4 - P0 Test Group 1: Authentication & Session Security Regression Suite.
 * Uses an ephemeral MongoMemoryServer and temporary upload directory.
 * Never connects to 127.0.0.1:27017/docuwise or modifies live application data.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Configure isolated test environment before importing app/config
const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_auth_test_'));
const TEST_ACCESS_SECRET = 'isolated_auth_test_access_secret_key_001';
const TEST_REFRESH_SECRET = 'isolated_auth_test_refresh_secret_key_002';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = TEST_ACCESS_SECRET;
process.env.JWT_REFRESH_SECRET = TEST_REFRESH_SECRET;
process.env.JWT_ACCESS_EXPIRY = '15m';
process.env.JWT_REFRESH_EXPIRY = '7d';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.AI_SERVICE_URL = 'http://127.0.0.1:59999';
process.env.AI_SERVICE_API_KEY = 'isolated_auth_test_ai_key';

const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;
const jwt = (await import('../server/node_modules/jsonwebtoken/index.js')).default;

const mongod = await MongoMemoryServer.create();
const memUri = mongod.getUri();
assert.ok(memUri && !memUri.endsWith('/docuwise'), `Expected ephemeral DB URI, got: ${memUri}`);
process.env.MONGODB_URI = memUri;

// Import Express app & models strictly after isolated env setup
const express = (await import('../server/node_modules/express/index.js')).default;
const routes = (await import('../server/src/routes/index.js')).default;
const { errorMiddleware } = await import('../server/src/middleware/errorMiddleware.js');
const User = (await import('../server/src/models/User.js')).default;
const ChatSession = (await import('../server/src/models/ChatSession.js')).default;

let passed = 0;
let failed = 0;

async function runCase(name, fn) {
  try {
    await fn();
    console.log(`  PASSED: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  FAILED: ${name} -> ${err.message}`);
    if (err.stack) console.error(err.stack);
    failed += 1;
  }
}

async function jsonRequest(baseUrl, reqPath, { method = 'GET', token = null, headers = {}, body = undefined } = {}) {
  const reqHeaders = { ...headers };
  if (token !== null) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined && !reqHeaders['Content-Type']) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  const text = await res.text();
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

let httpServer = null;

try {
  await mongoose.connect(memUri);
  assert.notEqual(mongoose.connection.name, 'docuwise', 'Must never connect to live docuwise database');

  const app = express();
  app.use(express.json());
  app.use('/api', routes);
  app.use(errorMiddleware);

  httpServer = http.createServer(app);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}/api`;

  console.log('======================================================================');
  console.log('PHASE 4 P0 GROUP 1: AUTHENTICATION & SESSION SECURITY REGRESSION');
  console.log('======================================================================');

  let aliceId = null;
  let aliceAccess = null;
  let aliceRefresh = null;
  let bobId = null;
  let bobAccess = null;
  let bobRefresh = null;

  await runCase('1. Register, valid normalized login, and response hygiene', async () => {
    const reg = await jsonRequest(baseUrl, '/auth/register', {
      method: 'POST',
      body: { name: 'Alice Auth', email: 'alice.auth.synthetic@example.com', password: 'SyntheticPass!1' },
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.data));
    assert.equal(reg.data.success, true);
    assert.ok(reg.data.data?.accessToken && reg.data.data?.refreshToken);
    assert.equal(reg.data.data?.user?.email, 'alice.auth.synthetic@example.com');
    assert.equal(reg.data.data?.user?.passwordHash, undefined, 'passwordHash must never serialize in HTTP response');
    aliceId = reg.data.data.user._id;

    // Duplicate registration rejected cleanly (case-insensitive email)
    const dup = await jsonRequest(baseUrl, '/auth/register', {
      method: 'POST',
      body: { name: 'Alice Clone', email: 'ALICE.AUTH.SYNTHETIC@EXAMPLE.COM', password: 'SyntheticPass!1' },
    });
    assert.equal(dup.status, 400);
    assert.equal(dup.data.success, false);
    assert.equal(dup.data.errorCode, 'EMAIL_IN_USE');

    // Valid login lowercases email and sets lastLoginAt
    const beforeLogin = (await User.findById(aliceId).lean()).lastLoginAt;
    const login = await jsonRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'ALICE.AUTH.SYNTHETIC@EXAMPLE.COM', password: 'SyntheticPass!1' },
    });
    assert.equal(login.status, 200, JSON.stringify(login.data));
    assert.equal(login.data.success, true);
    assert.ok(login.data.data?.accessToken && login.data.data?.refreshToken);
    assert.equal(login.data.data?.user?.passwordHash, undefined);
    const afterUser = await User.findById(aliceId).lean();
    assert.ok(afterUser.lastLoginAt && afterUser.lastLoginAt !== beforeLogin);

    aliceAccess = login.data.data.accessToken;
    aliceRefresh = login.data.data.refreshToken;
  });

  await runCase('2. Invalid credentials and malformed login payloads grant no access or sessions', async () => {
    const beforeDoc = await User.findById(aliceId).lean();
    const sessionsBefore = await ChatSession.countDocuments({ user: aliceId });

    const wrongPw = await jsonRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'alice.auth.synthetic@example.com', password: 'WrongPassword!9' },
    });
    assert.equal(wrongPw.status, 401);
    assert.equal(wrongPw.data.success, false);
    assert.equal(wrongPw.data.errorCode, 'INVALID_CREDENTIALS');
    assert.equal(wrongPw.data.data, undefined);

    const unknownUser = await jsonRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'nobody.synthetic@example.com', password: 'SyntheticPass!1' },
    });
    assert.equal(unknownUser.status, 401);
    assert.equal(unknownUser.data.success, false);
    assert.equal(unknownUser.data.errorCode, 'INVALID_CREDENTIALS');
    assert.equal(unknownUser.data.data, undefined);

    const badEmail = await jsonRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'not-an-email', password: 'SyntheticPass!1' },
    });
    assert.equal(badEmail.status, 400);
    assert.equal(badEmail.data.errorCode, 'VALIDATION_ERROR');

    const missingPw = await jsonRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'alice.auth.synthetic@example.com' },
    });
    assert.equal(missingPw.status, 400);
    assert.equal(missingPw.data.errorCode, 'VALIDATION_ERROR');

    const afterDoc = await User.findById(aliceId).lean();
    const sessionsAfter = await ChatSession.countDocuments({ user: aliceId });
    assert.equal(String(afterDoc.lastLoginAt), String(beforeDoc.lastLoginAt));
    assert.equal(sessionsAfter, sessionsBefore);
  });

  await runCase('3. Valid refresh token issues working access & refresh tokens for the same user', async () => {
    const ref = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: aliceRefresh },
    });
    assert.equal(ref.status, 200, JSON.stringify(ref.data));
    assert.equal(ref.data.success, true);
    const newAccess = ref.data.data?.accessToken;
    const newRefresh = ref.data.data?.refreshToken;
    assert.ok(newAccess && newRefresh);

    const me = await jsonRequest(baseUrl, '/auth/me', { token: newAccess });
    assert.equal(me.status, 200);
    assert.equal(me.data.data?._id, aliceId);
    assert.equal(me.data.data?.email, 'alice.auth.synthetic@example.com');
    assert.equal(me.data.data?.passwordHash, undefined);

    const docs = await jsonRequest(baseUrl, '/documents', { token: newAccess });
    assert.equal(docs.status, 200);

    aliceAccess = newAccess;
    aliceRefresh = newRefresh;
  });

  await runCase('4. Expired, malformed, missing, wrong-secret, and deleted-user refresh tokens rejected', async () => {
    const missing = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: {},
    });
    assert.equal(missing.status, 400);
    assert.equal(missing.data.errorCode, 'VALIDATION_ERROR');

    const empty = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: '' },
    });
    assert.equal(empty.status, 400);
    assert.equal(empty.data.errorCode, 'VALIDATION_ERROR');

    const malformed = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: 'not.a.valid.jwt' },
    });
    assert.equal(malformed.status, 401);
    assert.equal(malformed.data.errorCode, 'INVALID_REFRESH_TOKEN');

    // Tamper signature on valid refresh token
    const parts = aliceRefresh.split('.');
    const tamperedSig = parts[2].slice(0, -1) + (parts[2].endsWith('A') ? 'B' : 'A');
    const tampered = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: `${parts[0]}.${parts[1]}.${tamperedSig}` },
    });
    assert.equal(tampered.status, 401);
    assert.equal(tampered.data.errorCode, 'INVALID_REFRESH_TOKEN');

    // Expired refresh token
    const expiredRefresh = jwt.sign({ id: aliceId }, TEST_REFRESH_SECRET, { expiresIn: -10 });
    const expiredRes = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: expiredRefresh },
    });
    assert.equal(expiredRes.status, 401);
    assert.equal(expiredRes.data.errorCode, 'INVALID_REFRESH_TOKEN');

    // Access token passed as refreshToken (wrong signing secret)
    const wrongSecretRes = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: aliceAccess },
    });
    assert.equal(wrongSecretRes.status, 401);
    assert.equal(wrongSecretRes.data.errorCode, 'INVALID_REFRESH_TOKEN');

    // Deleted user refresh token
    const ghostId = new mongoose.Types.ObjectId().toString();
    const ghostRefresh = jwt.sign({ id: ghostId }, TEST_REFRESH_SECRET, { expiresIn: '1h' });
    const ghostRes = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: ghostRefresh },
    });
    assert.equal(ghostRes.status, 401);
    assert.equal(ghostRes.data.errorCode, 'INVALID_REFRESH_TOKEN');
  });

  await runCase('5. Protected API access rejects missing, malformed, wrong-secret, expired, deleted-user, and unauthorized roles', async () => {
    const protectedEndpoints = [
      '/auth/me',
      '/users/profile',
      '/documents',
      '/search?q=test',
      '/chat/sessions',
      '/feedback/my',
      '/notifications',
      '/admin/stats',
    ];

    for (const ep of protectedEndpoints) {
      const noTok = await jsonRequest(baseUrl, ep);
      assert.equal(noTok.status, 401, `Expected 401 on ${ep} without token, got ${noTok.status}`);
      assert.equal(noTok.data.errorCode, 'NO_TOKEN');

      const badPrefix = await jsonRequest(baseUrl, ep, {
        headers: { Authorization: `Basic ${aliceAccess}` },
      });
      assert.equal(badPrefix.status, 401, `Expected 401 on ${ep} with Basic header`);
      assert.equal(badPrefix.data.errorCode, 'NO_TOKEN');

      const badJwt = await jsonRequest(baseUrl, ep, { token: 'bad.jwt.token' });
      assert.equal(badJwt.status, 401, `Expected 401 on ${ep} with malformed token`);
      assert.equal(badJwt.data.errorCode, 'INVALID_TOKEN');
    }

    // Wrong secret (refresh token sent as Bearer access token)
    const wrongSecretAccess = await jsonRequest(baseUrl, '/auth/me', { token: aliceRefresh });
    assert.equal(wrongSecretAccess.status, 401);
    assert.equal(wrongSecretAccess.data.errorCode, 'INVALID_TOKEN');

    // Expired access token
    const expiredAccess = jwt.sign({ id: aliceId, role: 'user' }, TEST_ACCESS_SECRET, { expiresIn: -5 });
    const expiredRes = await jsonRequest(baseUrl, '/auth/me', { token: expiredAccess });
    assert.equal(expiredRes.status, 401);
    assert.equal(expiredRes.data.errorCode, 'TOKEN_EXPIRED');

    // Non-existent user access token
    const deletedUserAccess = jwt.sign({ id: new mongoose.Types.ObjectId().toString(), role: 'user' }, TEST_ACCESS_SECRET, { expiresIn: '5m' });
    const deletedRes = await jsonRequest(baseUrl, '/auth/me', { token: deletedUserAccess });
    assert.equal(deletedRes.status, 401);
    assert.equal(deletedRes.data.errorCode, 'USER_NOT_FOUND');

    // Non-admin blocked on admin route
    const nonAdmin = await jsonRequest(baseUrl, '/admin/stats', { token: aliceAccess });
    assert.equal(nonAdmin.status, 403);
    assert.equal(nonAdmin.data.errorCode, 'FORBIDDEN_ROLE');
  });

  await runCase('6. Inactive/blocked user login, refresh, and existing-token access restrictions', async () => {
    const blockedUser = await User.create({
      name: 'Blocked User',
      email: 'blocked.auth.synthetic@example.com',
      passwordHash: 'BlockedPass!1',
      role: 'user',
      isActive: false,
    });

    // Valid password on inactive user -> 403 ACCOUNT_INACTIVE, no tokens issued
    const inactiveLogin = await jsonRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'blocked.auth.synthetic@example.com', password: 'BlockedPass!1' },
    });
    assert.equal(inactiveLogin.status, 403);
    assert.equal(inactiveLogin.data.success, false);
    assert.equal(inactiveLogin.data.errorCode, 'ACCOUNT_INACTIVE');
    assert.equal(inactiveLogin.data.data, undefined);
    assert.equal((await User.findById(blockedUser._id).lean()).lastLoginAt, null);

    // Wrong password on inactive user -> 401 INVALID_CREDENTIALS
    const inactiveWrongPw = await jsonRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'blocked.auth.synthetic@example.com', password: 'WrongPassword!1' },
    });
    assert.equal(inactiveWrongPw.status, 401);
    assert.equal(inactiveWrongPw.data.errorCode, 'INVALID_CREDENTIALS');

    // Active user obtains tokens, then becomes inactive mid-session
    await User.create({
      name: 'MidSession User',
      email: 'midsession.auth.synthetic@example.com',
      passwordHash: 'MidPass!1',
      role: 'user',
      isActive: true,
    });
    const activeLogin = await jsonRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'midsession.auth.synthetic@example.com', password: 'MidPass!1' },
    });
    assert.equal(activeLogin.status, 200);
    const midAccess = activeLogin.data.data.accessToken;
    const midRefresh = activeLogin.data.data.refreshToken;

    await User.updateOne({ email: 'midsession.auth.synthetic@example.com' }, { $set: { isActive: false } });

    for (const ep of ['/auth/me', '/documents', '/chat/sessions']) {
      const denied = await jsonRequest(baseUrl, ep, { token: midAccess });
      assert.equal(denied.status, 403, `Expected 403 USER_INACTIVE on ${ep}, got ${denied.status}`);
      assert.equal(denied.data.errorCode, 'USER_INACTIVE');
    }

    const deniedLogout = await jsonRequest(baseUrl, '/auth/logout', { method: 'POST', token: midAccess });
    assert.equal(deniedLogout.status, 403);
    assert.equal(deniedLogout.data.errorCode, 'USER_INACTIVE');

    const deniedRefresh = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: midRefresh },
    });
    assert.equal(deniedRefresh.status, 401);
    assert.equal(deniedRefresh.data.errorCode, 'INVALID_REFRESH_TOKEN');
  });

  await runCase('7. Logout contract & cross-user refresh/logout isolation', async () => {
    // Unauthenticated logout rejected
    const unauthLogout = await jsonRequest(baseUrl, '/auth/logout', { method: 'POST' });
    assert.equal(unauthLogout.status, 401);
    assert.equal(unauthLogout.data.errorCode, 'NO_TOKEN');

    // Register second isolated user Bob
    const regBob = await jsonRequest(baseUrl, '/auth/register', {
      method: 'POST',
      body: { name: 'Bob Auth', email: 'bob.auth.synthetic@example.com', password: 'BobPass!1' },
    });
    assert.equal(regBob.status, 201);
    bobId = regBob.data.data.user._id;
    bobAccess = regBob.data.data.accessToken;
    bobRefresh = regBob.data.data.refreshToken;

    // Cross-user mixed header + refresh body: Bob's Bearer header + Alice's refreshToken
    // Refresh must mint tokens strictly for Alice (token owner), never Bob
    const mixedRefresh = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      token: bobAccess,
      body: { refreshToken: aliceRefresh },
    });
    assert.equal(mixedRefresh.status, 200);
    const refreshedMe = await jsonRequest(baseUrl, '/auth/me', { token: mixedRefresh.data.data.accessToken });
    assert.equal(refreshedMe.status, 200);
    assert.equal(refreshedMe.data.data?._id, aliceId);
    assert.equal(refreshedMe.data.data?.email, 'alice.auth.synthetic@example.com');
    assert.notEqual(refreshedMe.data.data?._id, bobId);

    // Bob logs out -> 200 OK; Bob's active refresh tokens are revoked while Alice remains unaffected
    const bobLogout = await jsonRequest(baseUrl, '/auth/logout', { method: 'POST', token: bobAccess });
    assert.equal(bobLogout.status, 200);
    assert.equal(bobLogout.data.success, true);
    assert.equal(bobLogout.data.message, 'Logged out successfully');

    // Bob's logout must never interfere with Alice's active session or identity
    const aliceStillValid = await jsonRequest(baseUrl, '/auth/me', { token: aliceAccess });
    assert.equal(aliceStillValid.status, 200);
    assert.equal(aliceStillValid.data.data?.email, 'alice.auth.synthetic@example.com');

    // Revoked refresh token cannot be used after logout
    const bobRefreshAfterLogout = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: bobRefresh },
    });
    assert.equal(bobRefreshAfterLogout.status, 401);
    assert.equal(bobRefreshAfterLogout.data.errorCode, 'INVALID_REFRESH_TOKEN');
  });

  await runCase('8. Refresh token rotation invalidates prior token and reuse revokes the token family', async () => {
    const authService = (await import('../server/src/services/authService.js')).default;
    const RefreshToken = (await import('../server/src/models/RefreshToken.js')).default;

    const rotLogin = await jsonRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'alice.auth.synthetic@example.com', password: 'SyntheticPass!1' },
    });
    assert.equal(rotLogin.status, 200);
    const r1 = rotLogin.data.data.refreshToken;

    // Raw refresh token must NOT be persisted in DB
    const rawMatch = await RefreshToken.findOne({ tokenHash: r1 }).lean();
    assert.equal(rawMatch, null, 'Raw refresh token must never be stored directly');
    const hashedRecord = await RefreshToken.findOne({ tokenHash: (await import('../server/src/services/authService.js')).hashOpaqueToken(r1) }).lean();
    assert.ok(hashedRecord && hashedRecord.familyId, 'Hashed refresh token family record must exist');

    // Rotate r1 -> r2
    const ref1 = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: r1 },
    });
    assert.equal(ref1.status, 200);
    const r2 = ref1.data.data.refreshToken;
    assert.notEqual(r2, r1);

    // Reusing already-rotated r1 must fail AND revoke entire family (including r2)
    const reuseR1 = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: r1 },
    });
    assert.equal(reuseR1.status, 401);
    assert.equal(reuseR1.data.errorCode, 'INVALID_REFRESH_TOKEN');

    const r2AfterReuse = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: r2 },
    });
    assert.equal(r2AfterReuse.status, 401, 'Subsequent r2 in compromised family must be revoked');
    assert.equal(r2AfterReuse.data.errorCode, 'INVALID_REFRESH_TOKEN');
  });

  await runCase('9. Password change invalidates prior access tokens and refresh sessions', async () => {
    const loginBefore = await jsonRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'bob.auth.synthetic@example.com', password: 'BobPass!1' },
    });
    assert.equal(loginBefore.status, 200);
    const oldAccess = loginBefore.data.data.accessToken;
    const oldRefresh = loginBefore.data.data.refreshToken;

    const changeRes = await jsonRequest(baseUrl, '/users/password', {
      method: 'PUT',
      token: oldAccess,
      body: { currentPassword: 'BobPass!1', newPassword: 'BobNewPass!2' },
    });
    assert.equal(changeRes.status, 200);

    // Previous access token must now be rejected (TOKEN_REVOKED)
    const staleAccessRes = await jsonRequest(baseUrl, '/auth/me', { token: oldAccess });
    assert.equal(staleAccessRes.status, 401);
    assert.equal(staleAccessRes.data.errorCode, 'TOKEN_REVOKED');

    // Previous refresh token must also be revoked
    const staleRefreshRes = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: oldRefresh },
    });
    assert.equal(staleRefreshRes.status, 401);
  });

  await runCase('10. Single-use password reset & email verification tokens work once, expire, and invalidate old sessions', async () => {
    const { setTestEmailSink } = await import('../server/src/services/emailService.js');
    const AuthActionToken = (await import('../server/src/models/AuthActionToken.js')).default;
    const capturedEmails = [];
    setTestEmailSink((msg) => { capturedEmails.push(msg); });

    try {
      // Login first so we can verify old session dies after resetPassword
      const preResetLogin = await jsonRequest(baseUrl, '/auth/login', {
        method: 'POST',
        body: { email: 'bob.auth.synthetic@example.com', password: 'BobNewPass!2' },
      });
      assert.equal(preResetLogin.status, 200);
      const preResetAccess = preResetLogin.data.data.accessToken;
      const preResetRefresh = preResetLogin.data.data.refreshToken;

      // Request password reset -> generic 200 response never leaks token
      const forgotRes = await jsonRequest(baseUrl, '/auth/forgot-password', {
        method: 'POST',
        body: { email: 'bob.auth.synthetic@example.com' },
      });
      assert.equal(forgotRes.status, 200);
      assert.equal(JSON.stringify(forgotRes.data).includes('token'), false);

      // Unknown email returns identical 200 without enumeration
      const forgotUnknown = await jsonRequest(baseUrl, '/auth/forgot-password', {
        method: 'POST',
        body: { email: 'unknown.nobody@example.com' },
      });
      assert.equal(forgotUnknown.status, 200);
      assert.equal(forgotUnknown.data.message, forgotRes.data.message);

      const resetEmail = capturedEmails.find((e) => e.type === 'password_reset');
      assert.ok(resetEmail?.token);

      // Expired token rejected
      const expiredToken = 'e'.repeat(64);
      const { hashOpaqueToken } = await import('../server/src/services/authService.js');
      await AuthActionToken.create({
        user: bobId,
        type: 'password_reset',
        tokenHash: hashOpaqueToken(expiredToken),
        expiresAt: new Date(Date.now() - 60000),
      });
      const expRes = await jsonRequest(baseUrl, '/auth/reset-password', {
        method: 'POST',
        body: { token: expiredToken, newPassword: 'ShouldFailPass!9' },
      });
      assert.equal(expRes.status, 400);
      assert.equal(expRes.data.errorCode, 'INVALID_RESET_TOKEN');

      // Valid reset token succeeds once and revokes previous sessions
      const resetOk = await jsonRequest(baseUrl, '/auth/reset-password', {
        method: 'POST',
        body: { token: resetEmail.token, newPassword: 'BobResetPass!3' },
      });
      assert.equal(resetOk.status, 200);

      // Reusing same reset token rejected
      const reuseReset = await jsonRequest(baseUrl, '/auth/reset-password', {
        method: 'POST',
        body: { token: resetEmail.token, newPassword: 'BobResetPass!4' },
      });
      assert.equal(reuseReset.status, 400);
      assert.equal(reuseReset.data.errorCode, 'INVALID_RESET_TOKEN');

      // Prior sessions dead; new password logs in
      assert.equal((await jsonRequest(baseUrl, '/auth/me', { token: preResetAccess })).status, 401);
      assert.equal((await jsonRequest(baseUrl, '/auth/refresh', { method: 'POST', body: { refreshToken: preResetRefresh } })).status, 401);

      const loginAfterReset = await jsonRequest(baseUrl, '/auth/login', {
        method: 'POST',
        body: { email: 'bob.auth.synthetic@example.com', password: 'BobResetPass!3' },
      });
      assert.equal(loginAfterReset.status, 200);

      // Email verification: request, verify once, reject reuse and expired tokens
      const reqVer = await jsonRequest(baseUrl, '/auth/request-verification', {
        method: 'POST',
        body: { email: 'bob.auth.synthetic@example.com' },
      });
      assert.equal(reqVer.status, 200);
      const verEmail = [...capturedEmails].reverse().find((e) => e.type === 'email_verification');
      assert.ok(verEmail?.token);

      const verOk = await jsonRequest(baseUrl, '/auth/verify-email', {
        method: 'POST',
        body: { token: verEmail.token },
      });
      assert.equal(verOk.status, 200);
      const bobDoc = await User.findById(bobId).lean();
      assert.equal(bobDoc.isEmailVerified, true);

      const verReuse = await jsonRequest(baseUrl, '/auth/verify-email', {
        method: 'POST',
        body: { token: verEmail.token },
      });
      assert.equal(verReuse.status, 400);
      assert.equal(verReuse.data.errorCode, 'INVALID_VERIFICATION_TOKEN');

      // Case-insensitive mixed-case email registration normalizes & works cleanly
      const mixedReg = await jsonRequest(baseUrl, '/auth/register', {
        method: 'POST',
        body: { name: 'Mixed Case User', email: '  MiXeD.User@Example.COM ', password: 'MixedPass!123' },
      });
      assert.equal(mixedReg.status, 201);
      assert.equal(mixedReg.data.data.user.email, 'mixed.user@example.com');
    } finally {
      setTestEmailSink(null);
    }
  });

  await runCase('11. Deterministic concurrent refresh race: family revocation during rotation cannot leave child token active', async () => {
    const RefreshToken = (await import('../server/src/models/RefreshToken.js')).default;
    const { hashOpaqueToken } = await import('../server/src/services/authService.js');

    const raceLogin = await jsonRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'alice.auth.synthetic@example.com', password: 'SyntheticPass!1' },
    });
    assert.equal(raceLogin.status, 200);
    const r1 = raceLogin.data.data.refreshToken;
    const r1Record = await RefreshToken.findOne({ tokenHash: hashOpaqueToken(r1) }).lean();
    assert.ok(r1Record && r1Record.familyId);
    const targetFamilyId = r1Record.familyId;

    const originalCreate = RefreshToken.create.bind(RefreshToken);
    let intercepted = false;
    let reqBResult = null;

    RefreshToken.create = async (doc, ...rest) => {
      // Trigger concurrent Request B right after Request A rotates r1 and before Request A persists child r2
      if (!intercepted && doc?.familyId === targetFamilyId) {
        intercepted = true;
        RefreshToken.create = originalCreate;
        reqBResult = await jsonRequest(baseUrl, '/auth/refresh', {
          method: 'POST',
          body: { refreshToken: r1 },
        });
      }
      return originalCreate(doc, ...rest);
    };

    try {
      const reqAResult = await jsonRequest(baseUrl, '/auth/refresh', {
        method: 'POST',
        body: { refreshToken: r1 },
      });

      assert.equal(intercepted, true, 'Expected concurrent race hook to trigger deterministically');
      assert.equal(reqBResult?.status, 401, 'Replayed Request B must fail with 401');
      assert.equal(reqBResult?.data?.errorCode, 'INVALID_REFRESH_TOKEN');
      assert.equal(reqAResult.status, 401, 'In-flight Request A must abort with 401 after concurrent family revocation');
      assert.equal(reqAResult.data.errorCode, 'INVALID_REFRESH_TOKEN');
      assert.equal(reqAResult.data.data?.refreshToken, undefined);

      const familyRecords = await RefreshToken.find({ familyId: targetFamilyId }).lean();
      assert.equal(familyRecords.length, 2, 'Both rotated parent r1 and inserted child r2 records should exist');
      for (const rec of familyRecords) {
        assert.ok(rec.revokedAt instanceof Date, 'Every token in compromised family must be revoked');
        assert.equal(rec.familyRevoked, true, 'Every token in compromised family must carry familyRevoked=true');
      }
      const activeCount = await RefreshToken.countDocuments({ familyId: targetFamilyId, revokedAt: null });
      assert.equal(activeCount, 0, 'Zero unrevoked tokens may remain in the compromised family');
    } finally {
      RefreshToken.create = originalCreate;
    }
  });

  await runCase('12. REQUIRE_EMAIL_VERIFICATION=true blocks unverified register/login/refresh/protected routes and webhook failures hide account existence', async () => {
    const { setTestEmailSink } = await import('../server/src/services/emailService.js');
    const origReqVer = process.env.REQUIRE_EMAIL_VERIFICATION;
    const origProvider = process.env.EMAIL_PROVIDER;
    const origWebhookUrl = process.env.EMAIL_WEBHOOK_URL;
    const origFetch = globalThis.fetch;
    const captured = [];

    try {
      // Pre-existing unverified account holding previously issued session tokens (before flag enabled)
      process.env.REQUIRE_EMAIL_VERIFICATION = 'false';
      const legacyReg = await jsonRequest(baseUrl, '/auth/register', {
        method: 'POST',
        body: { name: 'Legacy Unverified', email: 'legacy.unverified@example.com', password: 'SyntheticPass!1' },
      });
      assert.equal(legacyReg.status, 201);
      const legacyAccess = legacyReg.data.data.accessToken;
      const legacyRefresh = legacyReg.data.data.refreshToken;
      assert.ok(legacyAccess && legacyRefresh);

      // Enable email verification enforcement dynamically
      process.env.REQUIRE_EMAIL_VERIFICATION = 'true';
      setTestEmailSink((evt) => captured.push(evt));

      // Existing unverified session blocked on protected route AND refresh (which revokes family)
      const blockedMe = await jsonRequest(baseUrl, '/auth/me', { token: legacyAccess });
      assert.equal(blockedMe.status, 403);
      assert.equal(blockedMe.data.errorCode, 'EMAIL_NOT_VERIFIED');

      const blockedRefresh = await jsonRequest(baseUrl, '/auth/refresh', {
        method: 'POST',
        body: { refreshToken: legacyRefresh },
      });
      assert.equal(blockedRefresh.status, 403);
      assert.equal(blockedRefresh.data.errorCode, 'EMAIL_NOT_VERIFIED');

      // Registration with verification required issues NO access or refresh token
      const strictEmail = 'strict.verified@example.com';
      const strictReg = await jsonRequest(baseUrl, '/auth/register', {
        method: 'POST',
        body: { name: 'Strict User', email: strictEmail, password: 'SyntheticPass!1' },
      });
      assert.equal(strictReg.status, 201);
      assert.equal(strictReg.data.data.verificationRequired, true);
      assert.equal(strictReg.data.data.accessToken, null);
      assert.equal(strictReg.data.data.refreshToken, null);

      const unverifiedLogin = await jsonRequest(baseUrl, '/auth/login', {
        method: 'POST',
        body: { email: strictEmail, password: 'SyntheticPass!1' },
      });
      assert.equal(unverifiedLogin.status, 403);
      assert.equal(unverifiedLogin.data.errorCode, 'EMAIL_NOT_VERIFIED');

      // Verify email token activates login, refresh, and protected access
      const verifyEvt = [...captured].reverse().find((e) => e.to === strictEmail && e.type === 'email_verification');
      assert.ok(verifyEvt?.token);
      const verifyRes = await jsonRequest(baseUrl, '/auth/verify-email', {
        method: 'POST',
        body: { token: verifyEvt.token },
      });
      assert.equal(verifyRes.status, 200);

      const verifiedLogin = await jsonRequest(baseUrl, '/auth/login', {
        method: 'POST',
        body: { email: strictEmail, password: 'SyntheticPass!1' },
      });
      assert.equal(verifiedLogin.status, 200);
      const strictAccess = verifiedLogin.data.data.accessToken;
      const strictRefresh = verifiedLogin.data.data.refreshToken;
      assert.equal((await jsonRequest(baseUrl, '/auth/me', { token: strictAccess })).status, 200);

      // Refresh works while verified
      const refreshOk = await jsonRequest(baseUrl, '/auth/refresh', {
        method: 'POST',
        body: { refreshToken: strictRefresh },
      });
      assert.equal(refreshOk.status, 200);
      const nextRefresh = refreshOk.data.data.refreshToken;

      // Changing email revokes session and blocks access until new email is verified
      const updateEmail = await jsonRequest(baseUrl, '/users/profile', {
        method: 'PUT',
        token: strictAccess,
        body: { email: 'strict.changed@example.com' },
      });
      assert.equal(updateEmail.status, 200);
      assert.equal((await jsonRequest(baseUrl, '/auth/me', { token: strictAccess })).status, 401);
      assert.equal((await jsonRequest(baseUrl, '/auth/refresh', { method: 'POST', body: { refreshToken: nextRefresh } })).status, 401);

      // Webhook timeout/failure during forgot-password returns uniform 200 for existing & non-existent emails
      process.env.EMAIL_PROVIDER = 'webhook';
      process.env.EMAIL_WEBHOOK_URL = 'https://webhook.example.test/send';
      globalThis.fetch = async (url, init) => {
        if (String(url).includes('webhook.example.test')) {
          return { ok: false, status: 502 };
        }
        return origFetch(url, init);
      };

      const resetExisting = await jsonRequest(baseUrl, '/auth/forgot-password', {
        method: 'POST',
        body: { email: 'strict.changed@example.com' },
      });
      const resetMissing = await jsonRequest(baseUrl, '/auth/forgot-password', {
        method: 'POST',
        body: { email: 'nonexistent.user@example.com' },
      });
      assert.equal(resetExisting.status, 200);
      assert.equal(resetMissing.status, 200);
      assert.equal(resetExisting.data.message, resetMissing.data.message);
    } finally {
      setTestEmailSink(null);
      globalThis.fetch = origFetch;
      if (origReqVer === undefined) delete process.env.REQUIRE_EMAIL_VERIFICATION;
      else process.env.REQUIRE_EMAIL_VERIFICATION = origReqVer;
      if (origProvider === undefined) delete process.env.EMAIL_PROVIDER;
      else process.env.EMAIL_PROVIDER = origProvider;
      if (origWebhookUrl === undefined) delete process.env.EMAIL_WEBHOOK_URL;
      else process.env.EMAIL_WEBHOOK_URL = origWebhookUrl;
    }
  });

  console.log('======================================================================');
  console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('======================================================================');
  process.exitCode = failed > 0 ? 1 : 0;
} finally {
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  await mongod.stop();
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
}
