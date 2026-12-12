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

    // Bob logs out -> 200 OK; verifies current stateless logout design & Alice isolation
    const bobLogout = await jsonRequest(baseUrl, '/auth/logout', { method: 'POST', token: bobAccess });
    assert.equal(bobLogout.status, 200);
    assert.equal(bobLogout.data.success, true);
    assert.equal(bobLogout.data.message, 'Logged out successfully');

    // Bob's logout must never interfere with Alice's active session or identity
    const aliceStillValid = await jsonRequest(baseUrl, '/auth/me', { token: aliceAccess });
    assert.equal(aliceStillValid.status, 200);
    assert.equal(aliceStillValid.data.data?.email, 'alice.auth.synthetic@example.com');

    // Document & assert actual stateless server behavior on logout (no server-side JWT/refresh blacklist)
    const bobRefreshAfterLogout = await jsonRequest(baseUrl, '/auth/refresh', {
      method: 'POST',
      body: { refreshToken: bobRefresh },
    });
    assert.equal(bobRefreshAfterLogout.status, 200);
    const bobCheck = await jsonRequest(baseUrl, '/auth/me', { token: bobRefreshAfterLogout.data.data.accessToken });
    assert.equal(bobCheck.status, 200);
    assert.equal(bobCheck.data.data?._id, bobId, 'Refreshed token after stateless logout stays bound to Bob, never Alice');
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
