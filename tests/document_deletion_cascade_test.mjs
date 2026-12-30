/**
 * Isolated integration & reliability tests for Single-Document Deletion & Cascade Consistency (Phase 4, P0-4).
 * Uses an ephemeral MongoMemoryServer, temporary upload directories, and mocked AI client/HTTP stub.
 * Never connects to live MongoDB or external services, and never modifies workspace files.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

dotenv.config({ path: path.resolve('server/.env') });

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_p04_uploads_'));
const outsideTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_p04_outside_'));

process.env.QUEUE_DRIVER = 'inline';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_key_p04_doc_delete';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret_key_p04_doc_delete';
process.env.AI_SERVICE_API_KEY = process.env.AI_SERVICE_API_KEY || 'test_internal_key_p04';

const express = (await import('../server/node_modules/express/index.js')).default;
const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const ChatSession = (await import('../server/src/models/ChatSession.js')).default;
const ChatMessage = (await import('../server/src/models/ChatMessage.js')).default;
const authService = (await import('../server/src/services/authService.js')).default;
const documentService = (await import('../server/src/services/documentService.js')).default;
const aiServiceClient = (await import('../server/src/services/aiServiceClient.js')).default;
const routes = (await import('../server/src/routes/index.js')).default;
const { errorMiddleware } = await import('../server/src/middleware/errorMiddleware.js');

const createTempFile = (dir, filename, content = 'sample file bytes') => {
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
};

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

const origDeleteDocumentAi = aiServiceClient.deleteDocument.bind(aiServiceClient);
const origChatAi = aiServiceClient.chat.bind(aiServiceClient);
const origServiceDelete = documentService.deleteDocument.bind(documentService);
const origAxiosBaseUrl = aiServiceClient.client.defaults.baseURL;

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

  // Use zero-delay retry options when controller delegates to documentService unless caller overrides
  let deleteDelayOverride = 5;
  documentService.deleteDocument = (documentId, userId, role, options = {}) => (
    origServiceDelete(documentId, userId, role, {
      retryBaseDelayMs: deleteDelayOverride,
      fileRetryBaseDelayMs: 5,
      ...options,
    })
  );

  const userA = await User.create({
    name: 'Delete Tester Alpha',
    email: 'delete.alpha@example.com',
    passwordHash: 'TestPass123!',
    role: 'user',
    isActive: true,
  });
  const userB = await User.create({
    name: 'Delete Tester Beta',
    email: 'delete.beta@example.com',
    passwordHash: 'TestPass123!',
    role: 'user',
    isActive: true,
  });

  const tokenA = authService.generateTokens(userA._id.toString()).accessToken;
  const tokenB = authService.generateTokens(userB._id.toString()).accessToken;

  await runCase('1. Successful single-doc delete cleans AI index, disk file, and MongoDB while isolating siblings', async () => {
    const fileA1 = createTempFile(tempUploadRoot, 'alpha_1.txt', 'Alpha primary file');
    const fileA2 = createTempFile(tempUploadRoot, 'alpha_2.txt', 'Alpha sibling file');
    const fileB1 = createTempFile(tempUploadRoot, 'beta_1.txt', 'Beta protected file');

    const docA1 = await Document.create({
      owner: userA._id,
      title: 'Alpha One',
      originalFilename: 'alpha_1.txt',
      storedFilename: 'alpha_1.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 18,
      filePath: fileA1,
      status: 'processed',
      aiStatus: 'completed',
    });
    const docA2 = await Document.create({
      owner: userA._id,
      title: 'Alpha Two',
      originalFilename: 'alpha_2.txt',
      storedFilename: 'alpha_2.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 18,
      filePath: fileA2,
      status: 'processed',
      aiStatus: 'completed',
    });
    const docB1 = await Document.create({
      owner: userB._id,
      title: 'Beta One',
      originalFilename: 'beta_1.txt',
      storedFilename: 'beta_1.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 19,
      filePath: fileB1,
      status: 'processed',
      aiStatus: 'completed',
    });

    const aiCalls = [];
    aiServiceClient.deleteDocument = async (docId) => {
      aiCalls.push(docId);
      return { success: true, document_id: docId };
    };

    const res = await apiRequest(baseUrl, `/documents/${docA1._id.toString()}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.success, true);

    assert.deepEqual(aiCalls, [docA1._id.toString()]);
    assert.equal(await Document.findById(docA1._id), null);
    assert.equal(fs.existsSync(fileA1), false);

    // Sibling and other-user docs + files remain untouched
    assert.ok(await Document.findById(docA2._id));
    assert.equal(fs.existsSync(fileA2), true);
    assert.ok(await Document.findById(docB1._id));
    assert.equal(fs.existsSync(fileB1), true);
  });

  await runCase('2. Missing file on disk (ENOENT) still completes AI + MongoDB cleanup cleanly', async () => {
    const missingPath = path.join(tempUploadRoot, 'already_removed.txt');
    const docMissingFile = await Document.create({
      owner: userA._id,
      title: 'Missing File Doc',
      originalFilename: 'already_removed.txt',
      storedFilename: 'already_removed.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 10,
      filePath: missingPath,
      status: 'processed',
      aiStatus: 'completed',
    });

    aiServiceClient.deleteDocument = async (docId) => ({ success: true, document_id: docId });

    const res = await apiRequest(baseUrl, `/documents/${docMissingFile._id.toString()}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(res.status, 200);
    assert.equal(await Document.findById(docMissingFile._id), null);
  });

  await runCase('3. Transient AI 503 failure retries and completes deletion once AI recovers', async () => {
    const fileRetry = createTempFile(tempUploadRoot, 'retry_doc.txt', 'Retry bytes');
    const docRetry = await Document.create({
      owner: userA._id,
      title: 'Retry Success Doc',
      originalFilename: 'retry_doc.txt',
      storedFilename: 'retry_doc.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 11,
      filePath: fileRetry,
      status: 'processed',
      aiStatus: 'completed',
    });

    let attempts = 0;
    aiServiceClient.deleteDocument = async (docId) => {
      attempts += 1;
      if (attempts < 3) {
        const err = new Error('Service temporarily unavailable');
        err.response = { status: 503, data: { error: 'Temporary 503' } };
        throw err;
      }
      return { success: true, document_id: docId };
    };

    const res = await apiRequest(baseUrl, `/documents/${docRetry._id.toString()}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(res.status, 200);
    assert.equal(attempts, 3);
    assert.equal(await Document.findById(docRetry._id), null);
    assert.equal(fs.existsSync(fileRetry), false);
  });

  await runCase('4. Persistent AI failure aborts deletion with 502 AI_CLEANUP_FAILED and preserves DB + disk file', async () => {
    const filePersist = createTempFile(tempUploadRoot, 'preserve_on_ai_fail.txt', 'Preserve me');
    const docPersist = await Document.create({
      owner: userA._id,
      title: 'Preserve On AI Fail',
      originalFilename: 'preserve_on_ai_fail.txt',
      storedFilename: 'preserve_on_ai_fail.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 11,
      filePath: filePersist,
      status: 'processed',
      aiStatus: 'completed',
    });

    let attempts = 0;
    aiServiceClient.deleteDocument = async () => {
      attempts += 1;
      const err = new Error('AI index down');
      err.response = { status: 500, data: { error: 'Unable to delete document index right now.' } };
      throw err;
    };

    const res = await apiRequest(baseUrl, `/documents/${docPersist._id.toString()}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(res.status, 502);
    assert.equal(res.data.success, false);
    assert.equal(res.data.errorCode, 'AI_CLEANUP_FAILED');
    assert.equal(attempts, 3);

    // Crucially: MongoDB record and uploaded file MUST still exist for retry (zero orphan state)
    assert.ok(await Document.findById(docPersist._id));
    assert.equal(fs.existsSync(filePersist), true);

    // Also verify real aiServiceClient.deleteDocument throws instead of swallowing 500 or {success:false}
    const aiStub = http.createServer((req, resStub) => {
      resStub.writeHead(500, { 'Content-Type': 'application/json' });
      resStub.end(JSON.stringify({ success: false, error: 'Stubbed AI failure' }));
    });
    await new Promise((resolve) => aiStub.listen(0, '127.0.0.1', resolve));
    try {
      aiServiceClient.client.defaults.baseURL = `http://127.0.0.1:${aiStub.address().port}`;
      aiServiceClient.deleteDocument = origDeleteDocumentAi;
      await assert.rejects(() => aiServiceClient.deleteDocument(docPersist._id.toString()));
    } finally {
      aiServiceClient.client.defaults.baseURL = origAxiosBaseUrl;
      await new Promise((resolve) => aiStub.close(resolve));
    }
  });

  await runCase('5. File path outside UPLOAD_DIR aborts with 500 FILE_CLEANUP_FAILED and does not unlink outside file', async () => {
    const outsideFile = createTempFile(outsideTempDir, 'do_not_unlink.txt', 'Protected outside file');
    const docTraversal = await Document.create({
      owner: userA._id,
      title: 'Traversal Guard Doc',
      originalFilename: 'do_not_unlink.txt',
      storedFilename: 'do_not_unlink.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 22,
      filePath: outsideFile,
      status: 'processed',
      aiStatus: 'completed',
    });

    aiServiceClient.deleteDocument = async (docId) => ({ success: true, document_id: docId });

    const res = await apiRequest(baseUrl, `/documents/${docTraversal._id.toString()}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(res.status, 500);
    assert.equal(res.data.success, false);
    assert.equal(res.data.errorCode, 'FILE_CLEANUP_FAILED');
    assert.ok(await Document.findById(docTraversal._id));
    assert.equal(fs.existsSync(outsideFile), true);
  });

  await runCase('6. Deleted doc is excluded from subsequent chat catalog/allowed_document_ids and returns 404 while preserving session history', async () => {
    const fileChat = createTempFile(tempUploadRoot, 'chat_deleted_doc.txt', 'Chat document body');
    const docForChat = await Document.create({
      owner: userB._id,
      title: 'Ephemeral Chat Doc',
      originalFilename: 'chat_deleted_doc.txt',
      storedFilename: 'chat_deleted_doc.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 18,
      filePath: fileChat,
      status: 'processed',
      aiStatus: 'completed',
    });

    const session = await ChatSession.create({
      user: userB._id,
      title: 'Prior Citation Session',
      messageCount: 2,
      lastMessageAt: new Date(),
    });
    const sameTimestamp = new Date('2026-12-03T10:00:00.000Z');
    await ChatMessage.create({
      session: session._id,
      role: 'user',
      content: 'Summarize Ephemeral Chat Doc',
      createdAt: sameTimestamp,
      updatedAt: sameTimestamp,
    });
    await ChatMessage.create({
      session: session._id,
      role: 'assistant',
      content: 'It contains important budget notes.',
      sources: [{ document_id: docForChat._id.toString(), document_title: 'Ephemeral Chat Doc', page_number: 1, chunk_index: 0 }],
      createdAt: sameTimestamp,
      updatedAt: sameTimestamp,
    });

    aiServiceClient.deleteDocument = async (docId) => ({ success: true, document_id: docId });
    const delRes = await apiRequest(baseUrl, `/documents/${docForChat._id.toString()}`, {
      method: 'DELETE',
      token: tokenB,
    });
    assert.equal(delRes.status, 200);

    // Deleted document detail endpoint now returns 404
    const getDeleted = await apiRequest(baseUrl, `/documents/${docForChat._id.toString()}`, { token: tokenB });
    assert.equal(getDeleted.status, 404);

    // Historical chat session + citation snapshot remain intact
    const getSess = await apiRequest(baseUrl, `/chat/sessions/${session._id.toString()}`, { token: tokenB });
    assert.equal(getSess.status, 200);
    assert.equal(getSess.data.data.messages.length, 2);
    assert.equal(getSess.data.data.messages[0].role, 'user');
    assert.equal(getSess.data.data.messages[1].role, 'assistant');
    assert.equal(getSess.data.data.messages[1].sources[0].document_id, docForChat._id.toString());

    // Subsequent chat turn MUST NOT include deleted doc ID in allowed_document_ids or catalog
    const capturedPayloads = [];
    aiServiceClient.chat = async (payload) => {
      capturedPayloads.push(payload);
      return {
        answer: 'Only surviving docs are queried.',
        sources: [],
        confidence: 'medium',
        insufficient_evidence: false,
      };
    };

    const chatRes = await apiRequest(baseUrl, `/chat/sessions/${session._id.toString()}/messages`, {
      method: 'POST',
      token: tokenB,
      body: { question: 'What documents do I have now?' },
    });
    assert.equal(chatRes.status, 200);
    assert.equal(capturedPayloads.length, 1);
    assert.ok(!capturedPayloads[0].allowed_document_ids.includes(docForChat._id.toString()));
    assert.ok(
      !(capturedPayloads[0].document_catalog || []).some((d) => d.document_id === docForChat._id.toString())
    );
  });
} finally {
  aiServiceClient.deleteDocument = origDeleteDocumentAi;
  aiServiceClient.chat = origChatAi;
  aiServiceClient.client.defaults.baseURL = origAxiosBaseUrl;
  documentService.deleteDocument = origServiceDelete;

  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (mongoServer) {
    await mongoServer.stop();
  }
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
  fs.rmSync(outsideTempDir, { recursive: true, force: true });
}

console.log(`\nSingle-Document Deletion Cascade Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
