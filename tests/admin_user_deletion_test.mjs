/**
 * Isolated integration & reliability tests for Admin User Deletion (individual & bulk).
 * Uses an ephemeral MongoMemoryServer, temporary upload directory, and local HTTP stubs.
 * Never touches live MongoDB data or real user files.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

dotenv.config({ path: path.resolve('server/.env') });

// Override UPLOAD_DIR before importing server config so disk tests stay strictly isolated
const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_uploads_test_'));
process.env.QUEUE_DRIVER = 'inline';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_key_for_admin_delete';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret_key_for_admin_delete';

const express = (await import('../server/node_modules/express/index.js')).default;
const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const ChatSession = (await import('../server/src/models/ChatSession.js')).default;
const ChatMessage = (await import('../server/src/models/ChatMessage.js')).default;
const Notification = (await import('../server/src/models/Notification.js')).default;
const Feedback = (await import('../server/src/models/Feedback.js')).default;
const notificationService = (await import('../server/src/services/notificationService.js')).default;
const ingestionTracker = (await import('../server/src/utils/ingestionTracker.js')).default;
const authService = (await import('../server/src/services/authService.js')).default;
const adminServiceModule = await import('../server/src/services/adminService.js');
const adminService = adminServiceModule.default;
const aiServiceClient = (await import('../server/src/services/aiServiceClient.js')).default;
const routes = (await import('../server/src/routes/index.js')).default;
const { errorMiddleware } = await import('../server/src/middleware/errorMiddleware.js');

const createUploadFixture = (filename, content = 'sample file bytes') => {
  const filePath = path.join(tempUploadRoot, filename);
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
};

const seedUserFullData = async ({ name, email, role = 'user', isActive = true, tag }) => {
  const user = await User.create({
    name,
    email,
    passwordHash: 'TestPass123!',
    role,
    isActive,
  });

  const file1 = createUploadFixture(`${tag}_1.pdf`, `pdf-${tag}-1`);
  const file2 = createUploadFixture(`${tag}_2.txt`, `txt-${tag}-2`);

  const doc1 = await Document.create({
    owner: user._id,
    originalFilename: `${tag}_1.pdf`,
    storedFilename: path.basename(file1),
    filePath: file1,
    fileType: 'pdf',
    status: 'processed',
  });
  const doc2 = await Document.create({
    owner: user._id,
    originalFilename: `${tag}_2.txt`,
    storedFilename: path.basename(file2),
    filePath: file2,
    fileType: 'txt',
    status: 'processed',
  });

  const session = await ChatSession.create({ user: user._id, document: doc1._id, title: `Chat ${tag}` });
  const msg1 = await ChatMessage.create({ session: session._id, role: 'user', content: `Q ${tag}` });
  const msg2 = await ChatMessage.create({ session: session._id, role: 'assistant', content: `A ${tag}` });

  const notif = await Notification.create({
    recipient: user._id,
    type: 'document_processed',
    title: `Processed ${tag}`,
    message: `Document processed for ${tag}`,
  });

  const feedback = await Feedback.create({
    userId: user._id,
    type: 'general',
    title: `Feedback ${tag}`,
    description: `Feedback details for ${tag}`,
  });

  return {
    user,
    docs: [doc1, doc2],
    files: [file1, file2],
    session,
    messages: [msg1, msg2],
    notif,
    feedback,
  };
};

let mongod;
let httpServer;
const origCleanupFn = aiServiceClient.cleanupUserData.bind(aiServiceClient);

try {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  const app = express();
  app.use(express.json());
  app.use('/api', routes);
  app.use(errorMiddleware);

  httpServer = await new Promise((resolve) => {
    const srv = http.createServer(app);
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const port = httpServer.address().port;
  const apiBase = `http://127.0.0.1:${port}/api`;

  // Track simulated Qdrant/BM25 state per owner
  let aiCleanupCalls = [];
  let aiFailForOwnerId = null;

  aiServiceClient.cleanupUserData = async (ownerId, documentIds = [], opts = {}) => {
    if (aiFailForOwnerId && String(ownerId) === String(aiFailForOwnerId)) {
      const err = new Error('Simulated Qdrant unavailable');
      err.response = { status: 503, data: { error: 'Simulated Qdrant unavailable' } };
      throw err;
    }
    aiCleanupCalls.push({ ownerId: String(ownerId), documentIds: [...documentIds], opts });
    return {
      success: true,
      owner_id: String(ownerId),
      qdrant_deleted: true,
      remaining_qdrant_points: 0,
      bm25_removed_documents: documentIds.length,
      bm25_rebuilt: true,
    };
  };

  // Seed actors
  const adminPrimary = await User.create({
    name: 'Primary Admin',
    email: 'primary-admin@example.com',
    passwordHash: 'AdminPass123!',
    role: 'admin',
    isActive: true,
  });
  const adminToken = authService.generateTokens(adminPrimary._id, 'admin').accessToken;

  const bystander = await seedUserFullData({
    name: 'Bystander User',
    email: 'bystander@example.com',
    role: 'user',
    tag: 'bystander',
  });
  const bystanderToken = authService.generateTokens(bystander.user._id, 'user').accessToken;

  // Test 7: Non-admin & unauthenticated requests rejected
  const unauthRes = await fetch(`${apiBase}/admin/users/${bystander.user._id}`, { method: 'DELETE' });
  assert.equal(unauthRes.status, 401, 'Unauthenticated delete must return 401');

  const nonAdminSingleRes = await fetch(`${apiBase}/admin/users/${bystander.user._id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${bystanderToken}` },
  });
  assert.equal(nonAdminSingleRes.status, 403, 'Non-admin single delete must return 403');

  const nonAdminBulkRes = await fetch(`${apiBase}/admin/users/bulk-delete`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${bystanderToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ userIds: [bystander.user._id.toString()] }),
  });
  assert.equal(nonAdminBulkRes.status, 403, 'Non-admin bulk delete must return 403');
  console.log('PASS: Test 7 - Non-admin and unauthenticated access rejected');

  // Test 5: Admin cannot delete themselves (individual & bulk)
  const selfDeleteRes = await fetch(`${apiBase}/admin/users/${adminPrimary._id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(selfDeleteRes.status, 400, 'Self-deletion must return 400');
  const selfDeleteBody = await selfDeleteRes.json();
  assert.equal(selfDeleteBody.errorCode, 'SELF_DELETION_FORBIDDEN');
  assert.ok(await User.findById(adminPrimary._id), 'Admin self account must still exist');
  console.log('PASS: Test 5 - Admin self-deletion prevented');

  // Test 1 & 3 & 4: Successful individual user deletion + complete cleanup + bystander untouched
  const target1 = await seedUserFullData({
    name: 'Delete Target 1',
    email: 'target1@example.com',
    role: 'user',
    tag: 't1',
  });
  // Point bystander's feedback duplicateOf to target1's feedback to test dangling ref cleanup
  await Feedback.findByIdAndUpdate(bystander.feedback._id, { duplicateOf: target1.feedback._id });

  // Seed admin feedback notifications for target1 AND bystander, plus an unrelated admin general notification
  await notificationService.notifyAdminsOnNewFeedback(target1.feedback);
  await notificationService.notifyAdminsOnNewFeedback(bystander.feedback);
  const unrelatedAdminNotif = await Notification.create({
    recipient: adminPrimary._id,
    type: 'general',
    title: 'System Notice',
    message: 'Unrelated admin notification that must survive user deletion.',
  });

  const singleRes = await fetch(`${apiBase}/admin/users/${target1.user._id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(singleRes.status, 200, 'Single delete should succeed with 200');
  const singleBody = await singleRes.json();
  assert.equal(singleBody.success, true);
  assert.equal(singleBody.data.summary.documentsDeleted, 2);
  assert.equal(singleBody.data.summary.filesDeleted, 2);
  assert.equal(singleBody.data.summary.chatSessionsDeleted, 1);
  assert.equal(singleBody.data.summary.chatMessagesDeleted, 2);
  assert.equal(singleBody.data.summary.notificationsDeleted, 1);
  assert.equal(singleBody.data.summary.orphanedAdminFeedbackNotificationsDeleted, 1);
  assert.equal(singleBody.data.summary.feedbackDeleted, 1);
  assert.equal(singleBody.data.summary.qdrantCleared, true);

  // Verify orphaned admin feedback notification for target1 was removed, while bystander & general admin alerts remain
  assert.equal(
    await Notification.countDocuments({ referenceType: 'feedback', referenceId: target1.feedback._id }),
    0,
    'Orphaned admin feedback notification for deleted user must be removed'
  );
  assert.equal(
    await Notification.countDocuments({ referenceType: 'feedback', referenceId: bystander.feedback._id }),
    1,
    'Admin feedback notification for unrelated user must remain intact'
  );
  assert.ok(await Notification.findById(unrelatedAdminNotif._id), 'Unrelated admin notification must remain intact');

  // Verify repeated deletion request for target1 returns 404 safely without corrupting state
  const repeatDeleteRes = await fetch(`${apiBase}/admin/users/${target1.user._id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(repeatDeleteRes.status, 404, 'Repeated deletion of deleted user should return 404 cleanly');

  // Verify Mongo & disk & AI cleanup for target1
  assert.equal(await User.findById(target1.user._id), null);
  assert.equal(await Document.countDocuments({ owner: target1.user._id }), 0);
  assert.equal(await ChatSession.countDocuments({ user: target1.user._id }), 0);
  assert.equal(await ChatMessage.countDocuments({ session: target1.session._id }), 0);
  assert.equal(await Notification.countDocuments({ recipient: target1.user._id }), 0);
  assert.equal(await Feedback.countDocuments({ userId: target1.user._id }), 0);
  assert.equal(fs.existsSync(target1.files[0]), false);
  assert.equal(fs.existsSync(target1.files[1]), false);
  assert.equal(aiCleanupCalls.length, 1);
  assert.equal(aiCleanupCalls[0].ownerId, target1.user._id.toString());

  // Verify bystander user and all bystander data untouched (and duplicateOf nulled cleanly)
  assert.ok(await User.findById(bystander.user._id));
  assert.equal(await Document.countDocuments({ owner: bystander.user._id }), 2);
  assert.equal(await ChatSession.countDocuments({ user: bystander.user._id }), 1);
  assert.equal(await ChatMessage.countDocuments({ session: bystander.session._id }), 2);
  assert.equal(await Notification.countDocuments({ recipient: bystander.user._id }), 1);
  const bystanderFbAfter = await Feedback.findById(bystander.feedback._id);
  assert.ok(bystanderFbAfter);
  assert.equal(bystanderFbAfter.duplicateOf, null);
  assert.equal(fs.existsSync(bystander.files[0]), true);
  assert.equal(fs.existsSync(bystander.files[1]), true);
  console.log('PASS: Tests 1, 3, 4 - Individual deletion, full cleanup, and bystander isolation');

  // Test 8: Invalid & duplicate IDs handled safely
  const invalidSingleRes = await fetch(`${apiBase}/admin/users/not-a-valid-id`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(invalidSingleRes.status, 400, 'Invalid single user ID must return 400');

  const invalidBulkRes = await fetch(`${apiBase}/admin/users/bulk-delete`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ userIds: ['bad-id', target1.user._id.toString()] }),
  });
  assert.equal(invalidBulkRes.status, 400, 'Bulk delete with invalid ObjectId must return 400');

  const targetDup = await seedUserFullData({ name: 'Dup User', email: 'dup@example.com', tag: 'dup' });
  const dupBulkRes = await fetch(`${apiBase}/admin/users/bulk-delete`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ userIds: [targetDup.user._id.toString(), targetDup.user._id.toString()] }),
  });
  assert.equal(dupBulkRes.status, 200);
  const dupBulkBody = await dupBulkRes.json();
  assert.equal(dupBulkBody.data.uniqueRequested, 1);
  assert.equal(dupBulkBody.data.duplicatesSkipped, 1);
  assert.equal(dupBulkBody.data.deletedCount, 1);
  assert.equal(dupBulkBody.data.failedCount, 0);
  console.log('PASS: Test 8 - Invalid and duplicate IDs handled safely');

  // Test 2 & 9: Successful bulk deletion AND partial cleanup failure reporting + idempotent recovery
  const bulk1 = await seedUserFullData({ name: 'Bulk User 1', email: 'bulk1@example.com', tag: 'b1' });
  const bulk2 = await seedUserFullData({ name: 'Bulk User 2', email: 'bulk2@example.com', tag: 'b2' });
  const failTarget = await seedUserFullData({ name: 'Fail Target', email: 'fail@example.com', tag: 'fail' });

  // First simulate AI service outage for failTarget inside a bulk call
  aiFailForOwnerId = failTarget.user._id.toString();
  const partialBulkRes = await fetch(`${apiBase}/admin/users/bulk-delete`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userIds: [bulk1.user._id.toString(), failTarget.user._id.toString(), bulk2.user._id.toString()],
    }),
  });
  assert.equal(partialBulkRes.status, 207, 'Mixed bulk delete should return 207 Multi-Status');
  const partialBody = await partialBulkRes.json();
  assert.equal(partialBody.data.deletedCount, 2);
  assert.equal(partialBody.data.failedCount, 1);
  assert.equal(partialBody.data.failed[0].userId, failTarget.user._id.toString());
  assert.equal(partialBody.data.failed[0].errorCode, 'AI_CLEANUP_FAILED');
  assert.equal(partialBody.data.failed[0].recoverable, true);
  assert.equal(partialBody.data.failed[0].userRecordPreserved, true);
  assert.equal(partialBody.data.failed[0].failedSteps[0].step, 'ai_vectors_and_bm25');

  // Confirm bulk1 & bulk2 deleted, failTarget & its data preserved for recovery
  assert.equal(await User.findById(bulk1.user._id), null);
  assert.equal(await User.findById(bulk2.user._id), null);
  assert.ok(await User.findById(failTarget.user._id), 'Failed target user must remain for recovery');
  assert.equal(await Document.countDocuments({ owner: failTarget.user._id }), 2);
  assert.equal(fs.existsSync(failTarget.files[0]), true);

  // Recover failTarget once AI service recovers
  aiFailForOwnerId = null;
  const recoveryRes = await fetch(`${apiBase}/admin/users/${failTarget.user._id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(recoveryRes.status, 200, 'Retry after outage should recover cleanly');
  assert.equal(await User.findById(failTarget.user._id), null);
  assert.equal(await Document.countDocuments({ owner: failTarget.user._id }), 0);
  assert.equal(fs.existsSync(failTarget.files[0]), false);

  // Also verify partial uploaded-file failure (path outside UPLOAD_DIR rejected, valid doc cleaned, User preserved, retry recovers)
  const fileFailTarget = await seedUserFullData({ name: 'File Fail Target', email: 'filefail@example.com', tag: 'ff' });
  const outsideFile = path.join(os.tmpdir(), `outside_guard_${Date.now()}.txt`);
  fs.writeFileSync(outsideFile, 'do-not-delete', 'utf8');
  await Document.findByIdAndUpdate(fileFailTarget.docs[1]._id, { filePath: outsideFile });

  const fileFailRes = await fetch(`${apiBase}/admin/users/${fileFailTarget.user._id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(fileFailRes.status, 500);
  const fileFailBody = await fileFailRes.json();
  assert.equal(fileFailBody.errorCode, 'FILE_CLEANUP_FAILED');
  assert.equal(fileFailBody.data.userRecordPreserved, true);
  assert.equal(fileFailBody.data.failedSteps[0].step, 'uploaded_files');
  assert.equal(fs.existsSync(outsideFile), true, 'Must never delete files outside UPLOAD_DIR');
  assert.equal(fs.existsSync(fileFailTarget.files[0]), false, 'Valid doc file cleaned');
  assert.ok(await User.findById(fileFailTarget.user._id), 'User preserved on partial file failure');
  assert.equal(await Document.countDocuments({ owner: fileFailTarget.user._id }), 1, 'Only failed doc kept for recovery');

  // Fix filePath back inside UPLOAD_DIR and retry
  await Document.findByIdAndUpdate(fileFailTarget.docs[1]._id, { filePath: fileFailTarget.files[1] });
  const fileRecoverRes = await fetch(`${apiBase}/admin/users/${fileFailTarget.user._id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(fileRecoverRes.status, 200);
  assert.equal(await User.findById(fileFailTarget.user._id), null);
  assert.equal(fs.existsSync(fileFailTarget.files[1]), false);
  fs.unlinkSync(outsideFile);
  console.log('PASS: Tests 2 & 9 - Bulk deletion, partial failure reporting (AI & storage), and idempotent recovery');

  // Test in-flight Node ingestion coordination during user deletion:
  // 1) If worker does not drain before timeout, deletion refuses with 503 INGESTION_IN_PROGRESS and preserves user.
  // 2) When worker finishes within timeout, deletion blocks post-delete AI writes, cleans up, and completes cleanly.
  const raceUser = await seedUserFullData({ name: 'Race User', email: 'race@example.com', tag: 'race' });
  const raceUserId = raceUser.user._id.toString();
  let releaseWorker;
  const workerGate = new Promise((resolve) => { releaseWorker = resolve; });
  let workerRanPostDeleteWrite = false;

  const trackedWorker = ingestionTracker.track(raceUserId, async () => {
    await workerGate;
    if (!ingestionTracker.isOwnerBlocked(raceUserId)) {
      workerRanPostDeleteWrite = true;
    }
  });

  // Short timeout -> must reject with 503 and preserve user
  await assert.rejects(
    () => adminService.deleteUser(raceUserId, adminPrimary, { ingestionWaitTimeoutMs: 40 }),
    (err) => err.statusCode === 503 && err.errorCode === 'INGESTION_IN_PROGRESS'
  );
  assert.ok(await User.findById(raceUserId), 'User must remain when in-flight ingestion times out');

  // Now run deletion concurrently while releasing worker after 50ms
  setTimeout(() => releaseWorker(), 50);
  const raceDeleteRes = await fetch(`${apiBase}/admin/users/${raceUserId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  await trackedWorker;
  assert.equal(raceDeleteRes.status, 200, 'Deletion should wait for active worker and succeed once drained');
  assert.equal(workerRanPostDeleteWrite, false, 'Blocked worker must not perform post-delete writes');
  assert.equal(await User.findById(raceUserId), null);
  console.log('PASS: In-flight ingestion coordination (timeout guard + drain + blocked writes)');

  // Test 6: Last active admin protection (including concurrent deletion requests!)
  const adminSecond = await User.create({
    name: 'Second Admin',
    email: 'second-admin@example.com',
    passwordHash: 'AdminPass123!',
    role: 'admin',
    isActive: true,
  });
  const secondAdminToken = authService.generateTokens(adminSecond._id, 'admin').accessToken;

  // Fire concurrent requests: adminPrimary deletes adminSecond AND adminSecond deletes adminPrimary
  const [raceRes1, raceRes2] = await Promise.all([
    fetch(`${apiBase}/admin/users/${adminSecond._id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    fetch(`${apiBase}/admin/users/${adminPrimary._id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${secondAdminToken}` },
    }),
  ]);

  const statuses = [raceRes1.status, raceRes2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 400], `Expected one 200 and one 400, got ${statuses}`);
  const remainingActiveAdmins = await User.countDocuments({ role: 'admin', isActive: true });
  assert.equal(remainingActiveAdmins, 1, 'Exactly one active admin must survive concurrent deletion race');
  console.log('PASS: Test 6 - Last active admin protected even under concurrent deletion requests');

  // Ensure bystander still intact at the very end
  assert.ok(await User.findById(bystander.user._id));
  assert.equal(await Document.countDocuments({ owner: bystander.user._id }), 2);
} finally {
  aiServiceClient.cleanupUserData = origCleanupFn;
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (mongod) {
    await mongod.stop();
  }
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
}
