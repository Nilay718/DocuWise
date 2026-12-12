/**
 * Phase 4 - P0 Test Group 2: Cross-User Endpoint Isolation Regression Suite.
 * Uses an ephemeral MongoMemoryServer, temporary upload storage, and an isolated AI stub server.
 * Never connects to 127.0.0.1:27017/docuwise or modifies live application data.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_isolation_test_'));
const TEST_ACCESS_SECRET = 'isolated_xuser_access_secret_key_001';
const TEST_REFRESH_SECRET = 'isolated_xuser_refresh_secret_key_002';
const TEST_AI_KEY = 'isolated_xuser_ai_internal_key';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = TEST_ACCESS_SECRET;
process.env.JWT_REFRESH_SECRET = TEST_REFRESH_SECRET;
process.env.JWT_ACCESS_EXPIRY = '15m';
process.env.JWT_REFRESH_EXPIRY = '7d';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.AI_SERVICE_API_KEY = TEST_AI_KEY;

const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const mongod = await MongoMemoryServer.create();
const memUri = mongod.getUri();
assert.ok(memUri && !memUri.endsWith('/docuwise'), `Expected ephemeral DB URI, got: ${memUri}`);
process.env.MONGODB_URI = memUri;

// Stub AI service to capture outbound /search and /chat payloads cleanly without external calls
const capturedSearchRequests = [];
const capturedChatRequests = [];
let aiReprocessCalls = 0;
let aiSummarizeCalls = 0;

const aiStubServer = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const ch of req) chunks.push(ch);
  const raw = Buffer.concat(chunks).toString('utf8');
  const body = raw ? JSON.parse(raw) : {};

  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  if (req.url === '/search') {
    capturedSearchRequests.push(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      results: [],
      total: 0,
      query: body.query,
      search_type: body.search_type,
      search_time_ms: 1,
    }));
    return;
  }
  if (req.url === '/chat') {
    capturedChatRequests.push(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      answer: 'Isolated stub response [NO_CITATIONS]',
      sources: [],
      has_sufficient_context: false,
      needs_clarification: false,
      clarification_candidates: [],
      pending_clarification: null,
      response_time_ms: 5,
    }));
    return;
  }
  if (req.url === '/chat/summarize') {
    aiSummarizeCalls += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, summary: 'stub summary', key_points: [] }));
    return;
  }
  if (req.url === '/process/document') {
    aiReprocessCalls += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, extracted_text: 'reprocessed', page_count: 1, chunk_count: 1 }));
    return;
  }
  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => aiStubServer.listen(0, '127.0.0.1', resolve));
process.env.AI_SERVICE_URL = `http://127.0.0.1:${aiStubServer.address().port}`;

const express = (await import('../server/node_modules/express/index.js')).default;
const routes = (await import('../server/src/routes/index.js')).default;
const { errorMiddleware } = await import('../server/src/middleware/errorMiddleware.js');
const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const ChatSession = (await import('../server/src/models/ChatSession.js')).default;
const ChatMessage = (await import('../server/src/models/ChatMessage.js')).default;
const Notification = (await import('../server/src/models/Notification.js')).default;
const Feedback = (await import('../server/src/models/Feedback.js')).default;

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

async function apiRequest(baseUrl, reqPath, { method = 'GET', token = null, body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data, text };
}

let appServer = null;

try {
  await mongoose.connect(memUri);
  assert.notEqual(mongoose.connection.name, 'docuwise', 'Must never connect to live docuwise database');

  const app = express();
  app.use(express.json());
  app.use('/api', routes);
  app.use(errorMiddleware);

  appServer = http.createServer(app);
  await new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${appServer.address().port}/api`;

  console.log('======================================================================');
  console.log('PHASE 4 P0 GROUP 2: CROSS-USER ENDPOINT ISOLATION REGRESSION');
  console.log('======================================================================');

  // Seed User A and User B via API + isolated documents/sessions/notifications/feedback
  const regA = await apiRequest(baseUrl, '/auth/register', {
    method: 'POST',
    body: { name: 'User Alpha', email: 'alpha.isolation@example.com', password: 'AlphaPass!1' },
  });
  const regB = await apiRequest(baseUrl, '/auth/register', {
    method: 'POST',
    body: { name: 'User Beta', email: 'beta.isolation@example.com', password: 'BetaPass!1' },
  });
  assert.equal(regA.status, 201);
  assert.equal(regB.status, 201);

  const tokenA = regA.data.data.accessToken;
  const userAId = regA.data.data.user._id;
  const tokenB = regB.data.data.accessToken;
  const userBId = regB.data.data.user._id;

  const fileA = path.join(tempUploadRoot, 'alpha_doc.txt');
  const fileB = path.join(tempUploadRoot, 'beta_secret.txt');
  fs.writeFileSync(fileA, 'Alpha confidential text QUANTUM_A', 'utf8');
  fs.writeFileSync(fileB, 'Beta private secret ZEBRA_B', 'utf8');

  const docA = await Document.create({
    owner: userAId,
    title: 'Alpha Contract',
    originalFilename: 'alpha_doc.txt',
    storedFilename: 'alpha_doc.txt',
    filePath: fileA,
    fileType: 'txt',
    mimeType: 'text/plain',
    fileSize: fs.statSync(fileA).size,
    extractedText: 'Alpha confidential text QUANTUM_A',
    status: 'processed',
    aiStatus: 'completed',
    chunkCount: 1,
  });

  const docB = await Document.create({
    owner: userBId,
    title: 'Beta Secret Report',
    originalFilename: 'beta_secret.txt',
    storedFilename: 'beta_secret.txt',
    filePath: fileB,
    fileType: 'txt',
    mimeType: 'text/plain',
    fileSize: fs.statSync(fileB).size,
    extractedText: 'Beta private secret ZEBRA_B',
    status: 'processed',
    aiStatus: 'completed',
    chunkCount: 1,
  });

  const sessionA = await ChatSession.create({ user: userAId, title: 'Alpha Session', messageCount: 2 });
  await ChatMessage.create({ session: sessionA._id, role: 'user', content: 'Alpha question' });
  await ChatMessage.create({ session: sessionA._id, role: 'assistant', content: 'Alpha answer' });

  const sessionB = await ChatSession.create({ user: userBId, title: 'Beta Secret Session', messageCount: 2 });
  await ChatMessage.create({ session: sessionB._id, role: 'user', content: 'Beta secret question' });
  await ChatMessage.create({ session: sessionB._id, role: 'assistant', content: 'Beta secret answer' });

  const notifAUnread = await Notification.create({
    recipient: userAId,
    type: 'document_processed',
    title: 'Alpha Doc Ready',
    message: 'Alpha doc ready',
    isRead: false,
  });
  const notifBUnread = await Notification.create({
    recipient: userBId,
    type: 'document_processed',
    title: 'Beta Unread Secret',
    message: 'Beta unread message',
    isRead: false,
  });
  const notifBRead = await Notification.create({
    recipient: userBId,
    type: 'feedback_replied',
    title: 'Beta Read Secret',
    message: 'Beta read message',
    isRead: true,
    readAt: new Date(),
  });

  const fbA = await Feedback.create({
    userId: userAId,
    type: 'general',
    title: 'Alpha Feedback Ticket',
    description: 'Alpha user feedback description',
    status: 'open',
  });
  const fbB = await Feedback.create({
    userId: userBId,
    type: 'bug',
    title: 'Beta Private Bug Report',
    description: 'Beta private ticket details',
    status: 'open',
  });

  const guessedId = new mongoose.Types.ObjectId().toString();

  await runCase('1. Documents: list, details, preview/view, download, update, delete, summarize, reprocess isolation', async () => {
    // List & stats return strictly User A's document
    const listA = await apiRequest(baseUrl, '/documents', { token: tokenA });
    assert.equal(listA.status, 200);
    assert.deepEqual(listA.data.data.map((d) => d._id), [docA._id.toString()]);

    const statsA = await apiRequest(baseUrl, '/documents/stats', { token: tokenA });
    assert.equal(statsA.status, 200);
    assert.equal(statsA.data.data.total, 1);

    // User A authorized own-document operations succeed cleanly
    const ownDocRes = await apiRequest(baseUrl, `/documents/${docA._id.toString()}`, { token: tokenA });
    assert.equal(ownDocRes.status, 200);
    assert.equal(ownDocRes.data.data._id, docA._id.toString());

    // Guessed non-existent ID returns uniform 404
    const guessed = await apiRequest(baseUrl, `/documents/${guessedId}`, { token: tokenA });
    assert.equal(guessed.status, 404);
    assert.equal(guessed.data.success, false);
    assert.equal(guessed.data.message, 'Document not found');

    // User A receives indistinguishable 404 on every User B single-document endpoint (no 403/404 enumeration)
    const docBId = docB._id.toString();
    for (const check of [
      { method: 'GET', path: `/documents/${docBId}` },
      { method: 'GET', path: `/documents/${docBId}/status` },
      { method: 'GET', path: `/documents/${docBId}/view` },
      { method: 'GET', path: `/documents/${docBId}/download` },
      { method: 'PUT', path: `/documents/${docBId}`, body: { title: 'Tampered By Alpha' } },
      { method: 'DELETE', path: `/documents/${docBId}` },
      { method: 'POST', path: `/documents/${docBId}/summarize`, body: { max_length: 200 } },
      { method: 'POST', path: `/documents/${docBId}/reprocess` },
    ]) {
      const r = await apiRequest(baseUrl, check.path, { method: check.method, token: tokenA, body: check.body });
      assert.equal(r.status, 404, `Expected 404 for ${check.method} ${check.path}, got ${r.status}`);
      assert.deepEqual(r.data, guessed.data, `Foreign ${check.method} ${check.path} response must match non-existent 404`);

      // Same routes unauthenticated must return 401 NO_TOKEN
      const unauth = await apiRequest(baseUrl, check.path, { method: check.method, body: check.body });
      assert.equal(unauth.status, 401);
      assert.equal(unauth.data.errorCode, 'NO_TOKEN');
    }

    // User B document DB record, file on disk, and AI summarize/reprocess remain untouched
    const docBAfter = await Document.findById(docB._id).lean();
    assert.equal(docBAfter.title, 'Beta Secret Report');
    assert.equal(docBAfter.status, 'processed');
    assert.ok(fs.existsSync(fileB));
    assert.equal(aiSummarizeCalls, 0);
    assert.equal(aiReprocessCalls, 0);
  });

  await runCase('2. Chat: sessions, session details, delete, messages, history, and document catalog isolation', async () => {
    const sessBId = sessionB._id.toString();

    // List sessions shows only Alpha's session
    const listA = await apiRequest(baseUrl, '/chat/sessions', { token: tokenA });
    assert.equal(listA.status, 200);
    assert.deepEqual(listA.data.data.map((s) => s._id), [sessionA._id.toString()]);

    // User A accessing/deleting/messaging User B's session -> 404 (prevents enumeration)
    const getB = await apiRequest(baseUrl, `/chat/sessions/${sessBId}`, { token: tokenA });
    assert.equal(getB.status, 404);
    assert.equal(getB.data.success, false);

    const delB = await apiRequest(baseUrl, `/chat/sessions/${sessBId}`, { method: 'DELETE', token: tokenA });
    assert.equal(delB.status, 404);

    const msgB = await apiRequest(baseUrl, `/chat/sessions/${sessBId}/messages`, {
      method: 'POST',
      token: tokenA,
      body: { question: 'Leak Beta history?' },
    });
    assert.equal(msgB.status, 404);

    // Guessed session ID -> 404; unauthenticated -> 401
    const getGuessed = await apiRequest(baseUrl, `/chat/sessions/${guessedId}`, { token: tokenA });
    assert.equal(getGuessed.status, 404);
    const unauthSess = await apiRequest(baseUrl, '/chat/sessions');
    assert.equal(unauthSess.status, 401);

    // Verify User B session and messages remain untouched and AI was not called
    assert.equal(capturedChatRequests.length, 0);
    assert.ok(await ChatSession.findById(sessionB._id));
    assert.equal(await ChatMessage.countDocuments({ session: sessionB._id }), 2);

    // User A sending a message in User A's session with mixed/foreign documentIds MUST drop docB
    const mixedMsg = await apiRequest(baseUrl, `/chat/sessions/${sessionA._id.toString()}/messages`, {
      method: 'POST',
      token: tokenA,
      body: {
        question: 'Tell me about ZEBRA_B',
        documentIds: [docA._id.toString(), docB._id.toString()],
      },
    });
    assert.equal(mixedMsg.status, 200);
    assert.equal(capturedChatRequests.length, 1);
    const sent = capturedChatRequests[0];
    assert.deepEqual(sent.allowed_document_ids, [docA._id.toString()]);
    assert.ok(!sent.allowed_document_ids.includes(docB._id.toString()));
    assert.deepEqual(sent.document_catalog.map((d) => d.document_id), [docA._id.toString()]);

    // User A passing ONLY docB in documentIds sends empty allowed_document_ids & catalog
    const foreignOnlyMsg = await apiRequest(baseUrl, `/chat/sessions/${sessionA._id.toString()}/messages`, {
      method: 'POST',
      token: tokenA,
      body: {
        question: 'Tell me about Beta Secret Report',
        documentIds: [docB._id.toString()],
      },
    });
    assert.equal(foreignOnlyMsg.status, 200);
    assert.equal(capturedChatRequests.length, 2);
    assert.deepEqual(capturedChatRequests[1].allowed_document_ids, []);
    assert.deepEqual(capturedChatRequests[1].document_catalog, []);
  });

  await runCase('3. Search: keyword, semantic, and hybrid modes remain strictly owner-scoped', async () => {
    const unauthSearch = await apiRequest(baseUrl, '/search?q=ZEBRA_B&type=hybrid');
    assert.equal(unauthSearch.status, 401);

    for (const searchType of ['keyword', 'semantic', 'hybrid']) {
      const countBefore = capturedSearchRequests.length;
      const r = await apiRequest(baseUrl, `/search?q=ZEBRA_B&type=${searchType}`, { token: tokenA });
      assert.equal(r.status, 200);
      assert.equal(capturedSearchRequests.length, countBefore + 1);
      const aiReq = capturedSearchRequests[capturedSearchRequests.length - 1];
      assert.equal(aiReq.search_type, searchType);
      assert.deepEqual(aiReq.allowed_document_ids, [docA._id.toString()]);
      assert.ok(!aiReq.allowed_document_ids.includes(docB._id.toString()));
    }
  });

  await runCase('4. Notifications: list, single read/delete, mark-all-read, and bulk deletes preserve User B', async () => {
    const unauthNotif = await apiRequest(baseUrl, '/notifications');
    assert.equal(unauthNotif.status, 401);

    // List only returns User A's notification
    const listA = await apiRequest(baseUrl, '/notifications', { token: tokenA });
    assert.equal(listA.status, 200);
    assert.deepEqual(listA.data.data.notifications.map((n) => n._id), [notifAUnread._id.toString()]);
    assert.equal(listA.data.data.unreadCount, 1);

    // Malformed notification IDs rejected cleanly with 400 VALIDATION_ERROR (never 500 CastError)
    const badReadId = await apiRequest(baseUrl, '/notifications/not-a-valid-id/read', {
      method: 'PATCH',
      token: tokenA,
    });
    assert.equal(badReadId.status, 400);
    assert.equal(badReadId.data.errorCode, 'VALIDATION_ERROR');

    const badDelId = await apiRequest(baseUrl, '/notifications/not-a-valid-id', {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(badDelId.status, 400);
    assert.equal(badDelId.data.errorCode, 'VALIDATION_ERROR');

    // Guessed non-existent ID -> 404 NOTIFICATION_NOT_FOUND
    const readGuessed = await apiRequest(baseUrl, `/notifications/${guessedId}/read`, {
      method: 'PATCH',
      token: tokenA,
    });
    assert.equal(readGuessed.status, 404);
    assert.equal(readGuessed.data.errorCode, 'NOTIFICATION_NOT_FOUND');

    const delGuessed = await apiRequest(baseUrl, `/notifications/${guessedId}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(delGuessed.status, 404);
    assert.equal(delGuessed.data.errorCode, 'NOTIFICATION_NOT_FOUND');

    // Single read & delete on User B notification -> indistinguishable 404 NOTIFICATION_NOT_FOUND
    const readB = await apiRequest(baseUrl, `/notifications/${notifBUnread._id.toString()}/read`, {
      method: 'PATCH',
      token: tokenA,
    });
    assert.equal(readB.status, 404);
    assert.deepEqual(readB.data, readGuessed.data);

    const delB = await apiRequest(baseUrl, `/notifications/${notifBUnread._id.toString()}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(delB.status, 404);
    assert.deepEqual(delB.data, delGuessed.data);

    // Authorized single-notification read on User A's own notification works cleanly
    const readOwn = await apiRequest(baseUrl, `/notifications/${notifAUnread._id.toString()}/read`, {
      method: 'PATCH',
      token: tokenA,
    });
    assert.equal(readOwn.status, 200);
    assert.equal(readOwn.data.data.notification.isRead, true);

    // Re-seed an unread User A notification to also test mark-all-read isolation
    await Notification.create({
      recipient: userAId,
      type: 'document_processed',
      title: 'Alpha Doc Ready 2',
      message: 'Second alpha notification',
      isRead: false,
    });

    // Bulk mark-all-read & delete operations by User A affect only User A
    const markAllA = await apiRequest(baseUrl, '/notifications/read-all', { method: 'PATCH', token: tokenA });
    assert.equal(markAllA.status, 200);
    assert.equal(markAllA.data.data.updatedCount, 1);

    const bUnreadAfterMark = await Notification.findById(notifBUnread._id).lean();
    assert.equal(bUnreadAfterMark.isRead, false, 'User A mark-all-read must not mark User B notifications');

    const delReadA = await apiRequest(baseUrl, '/notifications/read', { method: 'DELETE', token: tokenA });
    assert.equal(delReadA.status, 200);
    assert.ok(await Notification.findById(notifBRead._id), 'User A delete-read must not delete User B read notification');

    const delAllA = await apiRequest(baseUrl, '/notifications/all', { method: 'DELETE', token: tokenA });
    assert.equal(delAllA.status, 200);
    assert.equal(await Notification.countDocuments({ recipient: userBId }), 2, 'User B notifications must stay intact');
  });

  await runCase('5. Feedback: submit, list, update/delete routes, and document reference ownership isolation', async () => {
    const unauthFb = await apiRequest(baseUrl, '/feedback/my');
    assert.equal(unauthFb.status, 401);

    // Non-existent documentId -> 404 DOCUMENT_NOT_FOUND
    const refGuessedDoc = await apiRequest(baseUrl, '/feedback', {
      method: 'POST',
      token: tokenA,
      body: {
        type: 'bug',
        title: 'Guessed doc reference test',
        description: 'Attempting to attach non-existent doc ID',
        documentId: guessedId,
      },
    });
    assert.equal(refGuessedDoc.status, 404);
    assert.equal(refGuessedDoc.data.errorCode, 'DOCUMENT_NOT_FOUND');

    // User A referencing User B's documentId -> indistinguishable 404 DOCUMENT_NOT_FOUND
    const refForeignDoc = await apiRequest(baseUrl, '/feedback', {
      method: 'POST',
      token: tokenA,
      body: {
        type: 'bug',
        title: 'Cross-user doc reference test',
        description: 'Attempting to attach User B doc to User A feedback',
        documentId: docB._id.toString(),
      },
    });
    assert.equal(refForeignDoc.status, 404);
    assert.deepEqual(refForeignDoc.data, refGuessedDoc.data);

    // User A referencing User A's own documentId succeeds (201)
    const refOwnDoc = await apiRequest(baseUrl, '/feedback', {
      method: 'POST',
      token: tokenA,
      body: {
        type: 'bug',
        title: 'Own doc reference test',
        description: 'Referencing own document works normally',
        documentId: docA._id.toString(),
      },
    });
    assert.equal(refOwnDoc.status, 201);
    assert.equal(refOwnDoc.data.data.metadata.documentId, docA._id.toString());

    // GET /feedback/my returns strictly User A's tickets
    const myFbA = await apiRequest(baseUrl, '/feedback/my', { token: tokenA });
    assert.equal(myFbA.status, 200);
    assert.deepEqual(myFbA.data.data.feedback.map((f) => f._id).sort(), [fbA._id.toString(), refOwnDoc.data.data._id].sort());
    assert.ok(!myFbA.data.data.feedback.some((f) => f._id === fbB._id.toString()));

    // Non-admin User A cannot triage User B's ticket via admin route (403 FORBIDDEN_ROLE)
    const adminTriageByA = await apiRequest(baseUrl, `/admin/feedback/${fbB._id.toString()}`, {
      method: 'PATCH',
      token: tokenA,
      body: { status: 'closed', adminNotes: 'Tampered' },
    });
    assert.equal(adminTriageByA.status, 403);
    assert.equal(adminTriageByA.data.errorCode, 'FORBIDDEN_ROLE');

    // No user-scoped PATCH/DELETE /feedback/:id endpoints exist (Express 404)
    const patchUserFb = await apiRequest(baseUrl, `/feedback/${fbB._id.toString()}`, {
      method: 'PATCH',
      token: tokenA,
      body: { title: 'Tampered' },
    });
    assert.equal(patchUserFb.status, 404);

    const delUserFb = await apiRequest(baseUrl, `/feedback/${fbB._id.toString()}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(delUserFb.status, 404);

    const fbBAfter = await Feedback.findById(fbB._id).lean();
    assert.equal(fbBAfter.status, 'open');
    assert.equal(fbBAfter.title, 'Beta Private Bug Report');
  });

  await runCase('6. User profile & account endpoints stay scoped and prevent privilege/email takeover', async () => {
    const unauthProf = await apiRequest(baseUrl, '/users/profile');
    assert.equal(unauthProf.status, 401);

    const profA = await apiRequest(baseUrl, '/users/profile', { token: tokenA });
    assert.equal(profA.status, 200);
    assert.equal(profA.data.data._id, userAId);
    assert.equal(profA.data.data.email, 'alpha.isolation@example.com');
    assert.equal(profA.data.data.passwordHash, undefined);

    // Attempt email collision with User B -> 400 DUPLICATE_KEY_ERROR, User B unchanged
    const takeEmail = await apiRequest(baseUrl, '/users/profile', {
      method: 'PUT',
      token: tokenA,
      body: { email: 'beta.isolation@example.com' },
    });
    assert.equal(takeEmail.status, 400);
    assert.equal(takeEmail.data.errorCode, 'DUPLICATE_KEY_ERROR');

    // Attempt role / isActive mass-assignment via PUT /users/profile -> rejected with 400 VALIDATION_ERROR
    const massAssign = await apiRequest(baseUrl, '/users/profile', {
      method: 'PUT',
      token: tokenA,
      body: { name: 'Alpha Updated', role: 'admin', isActive: false },
    });
    assert.equal(massAssign.status, 400);
    assert.equal(massAssign.data.errorCode, 'VALIDATION_ERROR');
    const alphaInDb = await User.findById(userAId).lean();
    assert.equal(alphaInDb.role, 'user');
    assert.equal(alphaInDb.isActive, true);

    // Valid profile update affects only User A, never User B
    const validUpdateA = await apiRequest(baseUrl, '/users/profile', {
      method: 'PUT',
      token: tokenA,
      body: { name: 'Alpha Updated' },
    });
    assert.equal(validUpdateA.status, 200);
    assert.equal((await User.findById(userAId).lean()).name, 'Alpha Updated');
    assert.equal((await User.findById(userBId).lean()).name, 'User Beta');

    // User A password change requires User A's password (not User B's) and leaves User B password intact
    const wrongCurrentPw = await apiRequest(baseUrl, '/users/password', {
      method: 'PUT',
      token: tokenA,
      body: { currentPassword: 'BetaPass!1', newPassword: 'NewAlphaPass!1' },
    });
    assert.equal(wrongCurrentPw.status, 400);
    assert.equal(wrongCurrentPw.data.errorCode, 'INCORRECT_PASSWORD');

    const okChangePw = await apiRequest(baseUrl, '/users/password', {
      method: 'PUT',
      token: tokenA,
      body: { currentPassword: 'AlphaPass!1', newPassword: 'NewAlphaPass!1' },
    });
    assert.equal(okChangePw.status, 200);

    // User B can still log in with original BetaPass!1
    const loginB = await apiRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'beta.isolation@example.com', password: 'BetaPass!1' },
    });
    assert.equal(loginB.status, 200);
    assert.equal(loginB.data.data.user._id, userBId);
  });

  console.log('======================================================================');
  console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('======================================================================');
  process.exitCode = failed > 0 ? 1 : 0;
} finally {
  if (appServer) {
    await new Promise((resolve) => appServer.close(resolve));
  }
  await new Promise((resolve) => aiStubServer.close(resolve));
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  await mongod.stop();
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
}
