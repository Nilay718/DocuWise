/**
 * Isolated integration tests for Admin RBAC, ObjectId Param Validation, User Management,
 * Stats, and Feedback Triage Lifecycle (Phase 4, P1-2).
 * Uses MongoMemoryServer; never connects to live MongoDB.
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

dotenv.config({ path: path.resolve('server/.env') });

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_p12_admin';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret_p12_admin';

const express = (await import('../server/node_modules/express/index.js')).default;
const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const Feedback = (await import('../server/src/models/Feedback.js')).default;
const Notification = (await import('../server/src/models/Notification.js')).default;
const authService = (await import('../server/src/services/authService.js')).default;
const routes = (await import('../server/src/routes/index.js')).default;
const { errorMiddleware } = await import('../server/src/middleware/errorMiddleware.js');

const apiRequest = async (baseUrl, endpoint, { method = 'GET', token = null, body = null } = {}) => {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}/api${endpoint}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
};

let mongoServer;
let httpServer;
let passed = 0;
let failed = 0;

const runCase = async (name, fn) => {
  try {
    await fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    failed += 1;
  }
};

try {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());

  const app = express();
  app.use(express.json());
  app.use('/api', routes);
  app.use(errorMiddleware);

  await new Promise((resolve) => {
    httpServer = app.listen(0, '127.0.0.1', resolve);
  });
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  const adminUser = await User.create({
    name: 'Primary Admin',
    email: 'primary.admin@example.com',
    passwordHash: 'AdminPass123!',
    role: 'admin',
    isActive: true,
  });
  const regularUser = await User.create({
    name: 'Standard [Test(User',
    email: 'regular.user@example.com',
    passwordHash: 'UserPass123!',
    role: 'user',
    isActive: true,
  });
  const inactiveAdmin = await User.create({
    name: 'Inactive Admin',
    email: 'inactive.admin@example.com',
    passwordHash: 'AdminPass123!',
    role: 'admin',
    isActive: false,
  });

  const adminToken = authService.generateTokens(adminUser._id.toString()).accessToken;
  const userToken = authService.generateTokens(regularUser._id.toString()).accessToken;
  const inactiveAdminToken = authService.generateTokens(inactiveAdmin._id.toString()).accessToken;

  await runCase('1. All /api/admin/* endpoints reject unauthenticated (401), non-admin (403), and inactive admin', async () => {
    const fakeId = new mongoose.Types.ObjectId().toString();
    const checks = [
      { method: 'GET', path: '/admin/stats' },
      { method: 'GET', path: '/admin/users' },
      { method: 'PUT', path: `/admin/users/${fakeId}`, body: { role: 'admin' } },
      { method: 'DELETE', path: `/admin/users/${fakeId}` },
      { method: 'POST', path: '/admin/users/bulk-delete', body: { userIds: [fakeId] } },
      { method: 'GET', path: '/admin/feedback' },
      { method: 'PATCH', path: `/admin/feedback/${fakeId}`, body: { status: 'resolved' } },
    ];

    for (const c of checks) {
      const noAuth = await apiRequest(baseUrl, c.path, { method: c.method, body: c.body });
      assert.equal(noAuth.status, 401, `Expected 401 without token on ${c.method} ${c.path}`);

      const nonAdmin = await apiRequest(baseUrl, c.path, { method: c.method, token: userToken, body: c.body });
      assert.equal(nonAdmin.status, 403, `Expected 403 for non-admin on ${c.method} ${c.path}`);

      const inactive = await apiRequest(baseUrl, c.path, { method: c.method, token: inactiveAdminToken, body: c.body });
      assert.ok([401, 403].includes(inactive.status), `Expected 401/403 for inactive admin on ${c.method} ${c.path}`);
    }
  });

  await runCase('2. Malformed ObjectId params on PUT /users/:id, DELETE /users/:id, and PATCH /feedback/:id return 400 VALIDATION_ERROR', async () => {
    const putBad = await apiRequest(baseUrl, '/admin/users/not-a-valid-id', {
      method: 'PUT',
      token: adminToken,
      body: { isActive: false },
    });
    assert.equal(putBad.status, 400);
    assert.equal(putBad.data.errorCode, 'VALIDATION_ERROR');

    const delBad = await apiRequest(baseUrl, '/admin/users/not-a-valid-id', {
      method: 'DELETE',
      token: adminToken,
    });
    assert.equal(delBad.status, 400);
    assert.equal(delBad.data.errorCode, 'VALIDATION_ERROR');

    const patchBad = await apiRequest(baseUrl, '/admin/feedback/not-a-valid-id', {
      method: 'PATCH',
      token: adminToken,
      body: { status: 'resolved' },
    });
    assert.equal(patchBad.status, 400);
    assert.equal(patchBad.data.errorCode, 'VALIDATION_ERROR');
  });

  await runCase('3. Admin user update enforces self-demotion/deactivation guards, 404, regex-safe search, and stats accuracy', async () => {
    const selfDemote = await apiRequest(baseUrl, `/admin/users/${adminUser._id.toString()}`, {
      method: 'PUT',
      token: adminToken,
      body: { role: 'user' },
    });
    assert.equal(selfDemote.status, 400);
    assert.equal(selfDemote.data.errorCode, 'SELF_DEMOTION_FORBIDDEN');

    const selfDeactivate = await apiRequest(baseUrl, `/admin/users/${adminUser._id.toString()}`, {
      method: 'PUT',
      token: adminToken,
      body: { isActive: false },
    });
    assert.equal(selfDeactivate.status, 400);
    assert.equal(selfDeactivate.data.errorCode, 'SELF_DEACTIVATION_FORBIDDEN');

    const missingUser = await apiRequest(baseUrl, `/admin/users/${new mongoose.Types.ObjectId().toString()}`, {
      method: 'PUT',
      token: adminToken,
      body: { isActive: false },
    });
    assert.equal(missingUser.status, 404);
    assert.equal(missingUser.data.errorCode, 'USER_NOT_FOUND');

    const promote = await apiRequest(baseUrl, `/admin/users/${regularUser._id.toString()}`, {
      method: 'PUT',
      token: adminToken,
      body: { role: 'admin', isActive: false },
    });
    assert.equal(promote.status, 200);
    assert.equal(promote.data.data.role, 'admin');
    assert.equal(promote.data.data.isActive, false);

    // Regex metacharacters in search query must not throw RegExp SyntaxError
    const searchRes = await apiRequest(baseUrl, '/admin/users?search=%5BTest(', { token: adminToken });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.data.data.length, 1);
    assert.equal(searchRes.data.data[0].email, 'regular.user@example.com');

    // Restore regularUser to active user
    await User.findByIdAndUpdate(regularUser._id, { role: 'user', isActive: true });

    await Document.create([
      {
        owner: regularUser._id,
        title: 'Processed Doc',
        originalFilename: 'p.pdf',
        storedFilename: 'p.pdf',
        fileType: 'pdf',
        mimeType: 'application/pdf',
        filePath: './uploads/p.pdf',
        status: 'processed',
        predictedCategory: 'Finance',
      },
      {
        owner: regularUser._id,
        title: 'Failed Doc',
        originalFilename: 'f.txt',
        storedFilename: 'f.txt',
        fileType: 'txt',
        mimeType: 'text/plain',
        filePath: './uploads/f.txt',
        status: 'failed',
      },
    ]);

    const stats = await apiRequest(baseUrl, '/admin/stats', { token: adminToken });
    assert.equal(stats.status, 200);
    assert.equal(stats.data.data.totalUsers, 3);
    assert.equal(stats.data.data.totalDocuments, 2);
    assert.equal(stats.data.data.processedDocuments, 1);
    assert.equal(stats.data.data.failedDocuments, 1);
    assert.equal(stats.data.data.byFileType.pdf, 1);
    assert.equal(stats.data.data.byFileType.txt, 1);
  });

  await runCase('4. Admin feedback inbox filters, duplicate validation, status updates, and user notifications', async () => {
    const fbMain = await Feedback.create({
      userId: regularUser._id,
      type: 'bug',
      title: 'Search crash on (brackets)',
      description: 'Repro details for brackets issue',
      status: 'open',
    });
    const fbDuplicate = await Feedback.create({
      userId: regularUser._id,
      type: 'bug',
      title: 'Duplicate bracket issue',
      description: 'Same bracket crash reported twice',
      status: 'open',
    });

    // Regex-safe search in admin feedback inbox
    const inbox = await apiRequest(baseUrl, '/admin/feedback?status=open&search=(brackets)', { token: adminToken });
    assert.equal(inbox.status, 200);
    assert.equal(inbox.data.data.feedback.length, 1);
    assert.equal(inbox.data.data.statusCounts.open, 2);

    // Self-duplicate rejection (400)
    const selfDup = await apiRequest(baseUrl, `/admin/feedback/${fbMain._id.toString()}`, {
      method: 'PATCH',
      token: adminToken,
      body: { duplicateOf: fbMain._id.toString() },
    });
    assert.equal(selfDup.status, 400);
    assert.equal(selfDup.data.errorCode, 'INVALID_DUPLICATE_TARGET');

    // Nonexistent duplicate target rejection (404)
    const missingDup = await apiRequest(baseUrl, `/admin/feedback/${fbMain._id.toString()}`, {
      method: 'PATCH',
      token: adminToken,
      body: { duplicateOf: new mongoose.Types.ObjectId().toString() },
    });
    assert.equal(missingDup.status, 404);
    assert.equal(missingDup.data.errorCode, 'DUPLICATE_TARGET_NOT_FOUND');

    // Valid status + notes + duplicateOf update notifies feedback owner
    const updateRes = await apiRequest(baseUrl, `/admin/feedback/${fbDuplicate._id.toString()}`, {
      method: 'PATCH',
      token: adminToken,
      body: {
        status: 'resolved',
        adminNotes: 'Fixed and tracked under main issue.',
        duplicateOf: fbMain._id.toString(),
      },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.data.data.status, 'resolved');
    assert.equal(updateRes.data.data.duplicateOf._id, fbMain._id.toString());

    const notifs = await Notification.find({ recipient: regularUser._id, referenceId: fbDuplicate._id }).lean();
    assert.ok(notifs.length >= 1, 'Submitting user should receive notification when admin updates feedback');
  });
} finally {
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (mongoServer) {
    await mongoServer.stop();
  }
}

console.log(`\nAdmin RBAC & Feedback Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
