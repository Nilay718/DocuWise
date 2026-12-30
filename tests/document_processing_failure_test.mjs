/**
 * Isolated integration & reliability tests for Upload, Summarization & Reprocess Failure Recovery (Phase 4, P0-5).
 * Uses an ephemeral MongoMemoryServer, temporary upload directory, and stubbed AI service client.
 * Never connects to live MongoDB or external services, and never modifies workspace files.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

dotenv.config({ path: path.resolve('server/.env') });

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_p05_uploads_'));

process.env.QUEUE_DRIVER = 'inline';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_key_p05_processing';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret_key_p05_processing';
process.env.AI_SERVICE_API_KEY = process.env.AI_SERVICE_API_KEY || 'test_internal_key_p05';

const express = (await import('../server/node_modules/express/index.js')).default;
const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const Notification = (await import('../server/src/models/Notification.js')).default;
const authService = (await import('../server/src/services/authService.js')).default;
const documentService = (await import('../server/src/services/documentService.js')).default;
const aiServiceClient = (await import('../server/src/services/aiServiceClient.js')).default;
const ingestionTracker = (await import('../server/src/utils/ingestionTracker.js')).default;
const routes = (await import('../server/src/routes/index.js')).default;
const { errorMiddleware } = await import('../server/src/middleware/errorMiddleware.js');

const waitForCondition = async (fn, { timeoutMs = 4000, intervalMs = 20 } = {}) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
};

const apiJson = async (baseUrl, endpoint, { method = 'GET', token = null, body = null } = {}) => {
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

const uploadMultipart = async (baseUrl, endpoint, { token, filename, mimeType, bytes }) => {
  const form = new FormData();
  const blob = new Blob([bytes], { type: mimeType });
  form.append('document', blob, filename);
  const res = await fetch(`${baseUrl}/api${endpoint}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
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

const origCreateDocument = documentService.createDocument.bind(documentService);
const origProcessDocument = aiServiceClient.processDocument.bind(aiServiceClient);
const origSummarize = aiServiceClient.summarize.bind(aiServiceClient);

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

  const user = await User.create({
    name: 'Upload Recovery User',
    email: 'upload.recovery@example.com',
    passwordHash: 'TestPass123!',
    role: 'user',
    isActive: true,
  });
  const userIdStr = user._id.toString();
  const token = authService.generateTokens(userIdStr).accessToken;

  await runCase('1. Missing file, unsupported MIME type, and orphan Multer disk cleanup on DB error', async () => {
    const missingRes = await apiJson(baseUrl, '/documents', { method: 'POST', token });
    assert.equal(missingRes.status, 400);

    const badMimeRes = await uploadMultipart(baseUrl, '/documents', {
      token,
      filename: 'payload.exe',
      mimeType: 'application/x-msdownload',
      bytes: Buffer.from('MZ-fake-exe'),
    });
    assert.equal(badMimeRes.status, 400);
    assert.equal(badMimeRes.data.errorCode, 'INVALID_FILE_TYPE');
    assert.equal(fs.readdirSync(tempUploadRoot).length, 0);

    // Simulate MongoDB create failure after Multer already saved upload to disk
    documentService.createDocument = async () => {
      throw new Error('Simulated DB write failure');
    };
    try {
      const dbErrRes = await uploadMultipart(baseUrl, '/documents', {
        token,
        filename: 'orphan_check.txt',
        mimeType: 'text/plain',
        bytes: Buffer.from('Should be cleaned up if createDocument throws'),
      });
      assert.equal(dbErrRes.status, 500);
      assert.equal(fs.readdirSync(tempUploadRoot).length, 0, 'Multer orphan file must be unlinked on DB create failure');
    } finally {
      documentService.createDocument = origCreateDocument;
    }
  });

  await runCase('2. Async AI failure (success=false and thrown exception) sets failed status & notification cleanly', async () => {
    // 2a: AI returns { success: false, error }
    aiServiceClient.processDocument = async () => ({
      success: false,
      error: 'Corrupt document stream',
    });

    const uploadA = await uploadMultipart(baseUrl, '/documents', {
      token,
      filename: 'fail_result.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('Broken document bytes'),
    });
    assert.equal(uploadA.status, 201);
    const docAId = uploadA.data.data._id;

    const failedDocA = await waitForCondition(async () => {
      const d = await Document.findById(docAId).lean();
      return d && d.status === 'failed' ? d : null;
    });
    assert.ok(failedDocA, 'Document must transition to failed when AI returns success=false');
    assert.equal(failedDocA.aiStatus, 'failed');
    assert.equal(failedDocA.processingError, 'Corrupt document stream');

    const notifA = await waitForCondition(() => (
      Notification.findOne({ recipient: user._id, referenceId: docAId, type: 'document_failed' }).lean()
    ));
    assert.ok(notifA, 'document_failed notification must be created');

    // 2b: AI throws HTTP 500 / network error
    aiServiceClient.processDocument = async () => {
      throw new Error('AI worker connection refused');
    };

    const uploadB = await uploadMultipart(baseUrl, '/documents', {
      token,
      filename: 'fail_throw.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('Another broken doc'),
    });
    assert.equal(uploadB.status, 201);
    const docBId = uploadB.data.data._id;

    const failedDocB = await waitForCondition(async () => {
      const d = await Document.findById(docBId).lean();
      return d && d.status === 'failed' ? d : null;
    });
    assert.ok(failedDocB, 'Document must transition to failed when AI throws');
    assert.equal(failedDocB.processingError, 'AI worker connection refused');

    await waitForCondition(() => Promise.resolve(ingestionTracker.getActiveCount(userIdStr) === 0));
  });

  await runCase('3. Reprocess recovers failed and stale crash-interrupted processing documents', async () => {
    const file1 = path.join(tempUploadRoot, 'recover_failed.txt');
    fs.writeFileSync(file1, 'Recoverable document text', 'utf8');
    const failedDoc = await Document.create({
      owner: user._id,
      title: 'Failed Earlier',
      originalFilename: 'recover_failed.txt',
      storedFilename: 'recover_failed.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 25,
      filePath: file1,
      status: 'failed',
      aiStatus: 'failed',
      processingError: 'Old transient error',
    });

    const file2 = path.join(tempUploadRoot, 'stale_processing.txt');
    fs.writeFileSync(file2, 'Crash interrupted document text', 'utf8');
    const staleDoc = await Document.create({
      owner: user._id,
      title: 'Crash Interrupted Doc',
      originalFilename: 'stale_processing.txt',
      storedFilename: 'stale_processing.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 31,
      filePath: file2,
      status: 'processing',
      aiStatus: 'extracting',
    });

    aiServiceClient.processDocument = async (payload) => ({
      success: true,
      document_id: payload.document_id,
      extracted_text: 'Recovered extracted content',
      page_count: 1,
      chunk_count: 1,
      is_ocr: false,
      metadata: {},
      predicted_category: 'Report',
      classification_confidence: 0.91,
    });

    for (const targetDoc of [failedDoc, staleDoc]) {
      const res = await apiJson(baseUrl, `/documents/${targetDoc._id.toString()}/reprocess`, {
        method: 'POST',
        token,
      });
      assert.equal(res.status, 200);

      const updated = await waitForCondition(async () => {
        const d = await Document.findById(targetDoc._id).lean();
        return d && d.status === 'processed' ? d : null;
      });
      assert.ok(updated, `Expected ${targetDoc.title} to recover to processed`);
      assert.equal(updated.aiStatus, 'completed');
      assert.equal(updated.processingError, null);
      assert.equal(updated.extractedText, 'Recovered extracted content');

      const notif = await waitForCondition(() => (
        Notification.findOne({ recipient: user._id, referenceId: targetDoc._id, type: 'document_processed' }).lean()
      ));
      assert.ok(notif, 'document_processed notification expected after recovery');
    }

    await waitForCondition(() => Promise.resolve(ingestionTracker.getActiveCount(userIdStr) === 0));
  });

  await runCase('4. Concurrent duplicate reprocess returns 409 and releases lock after completion', async () => {
    const fileConc = path.join(tempUploadRoot, 'concurrent_reprocess.txt');
    fs.writeFileSync(fileConc, 'Concurrent reprocess guard check', 'utf8');
    const concDoc = await Document.create({
      owner: user._id,
      title: 'Concurrent Guard Doc',
      originalFilename: 'concurrent_reprocess.txt',
      storedFilename: 'concurrent_reprocess.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 32,
      filePath: fileConc,
      status: 'processed',
      aiStatus: 'completed',
      extractedText: 'Initial text',
    });

    let enteredResolve;
    let releaseResolve;
    const enteredPromise = new Promise((r) => { enteredResolve = r; });
    const releasePromise = new Promise((r) => { releaseResolve = r; });
    let processCalls = 0;

    aiServiceClient.processDocument = async (payload) => {
      processCalls += 1;
      if (processCalls === 1) {
        enteredResolve();
        await releasePromise;
      }
      return {
        success: true,
        document_id: payload.document_id,
        extracted_text: `Pass ${processCalls} extracted`,
        page_count: 1,
        chunk_count: 1,
        is_ocr: false,
        metadata: {},
        predicted_category: 'Other',
        classification_confidence: 0.8,
      };
    };

    const first = await apiJson(baseUrl, `/documents/${concDoc._id.toString()}/reprocess`, {
      method: 'POST',
      token,
    });
    assert.equal(first.status, 200);

    await enteredPromise;

    // Duplicate concurrent trigger while worker is actively in-flight MUST return 409
    const duplicate = await apiJson(baseUrl, `/documents/${concDoc._id.toString()}/reprocess`, {
      method: 'POST',
      token,
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.data.success, false);
    assert.equal(duplicate.data.errorCode, 'DOCUMENT_PROCESSING_IN_PROGRESS');
    assert.equal(processCalls, 1);

    releaseResolve();
    const settled = await waitForCondition(async () => {
      if (ingestionTracker.isDocumentActive(concDoc._id.toString())) return false;
      const d = await Document.findById(concDoc._id).lean();
      return d && d.status === 'processed' && d.extractedText === 'Pass 1 extracted' ? d : null;
    });
    assert.ok(settled, 'First reprocess run must settle and release lock');

    // After lock releases, another sequential reprocess works normally
    const followUp = await apiJson(baseUrl, `/documents/${concDoc._id.toString()}/reprocess`, {
      method: 'POST',
      token,
    });
    assert.equal(followUp.status, 200);
    const settled2 = await waitForCondition(async () => {
      if (ingestionTracker.isDocumentActive(concDoc._id.toString())) return false;
      const d = await Document.findById(concDoc._id).lean();
      return d && d.extractedText === 'Pass 2 extracted' ? d : null;
    });
    assert.ok(settled2);
    assert.equal(processCalls, 2);
  });

  await runCase('5. Summarize guards unprocessed docs with 400 and handles AI 503 failure without mutating doc', async () => {
    const fileSum = path.join(tempUploadRoot, 'summarize_guard.txt');
    fs.writeFileSync(fileSum, 'Summarize test bytes', 'utf8');

    const unprocDoc = await Document.create({
      owner: user._id,
      title: 'Unprocessed Doc',
      originalFilename: 'summarize_guard.txt',
      storedFilename: 'summarize_guard.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 20,
      filePath: fileSum,
      status: 'failed',
      aiStatus: 'failed',
      extractedText: '',
    });

    let summarizeCalls = 0;
    aiServiceClient.summarize = async () => {
      summarizeCalls += 1;
      const err = new Error('AI summary unavailable');
      err.response = { status: 503 };
      throw err;
    };

    const res400 = await apiJson(baseUrl, `/documents/${unprocDoc._id.toString()}/summarize`, {
      method: 'POST',
      token,
      body: { max_length: 200 },
    });
    assert.equal(res400.status, 400);
    assert.equal(summarizeCalls, 0);

    const readyDoc = await Document.create({
      owner: user._id,
      title: 'Ready For Summary',
      originalFilename: 'summarize_guard.txt',
      storedFilename: 'summarize_guard.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 20,
      filePath: fileSum,
      status: 'processed',
      aiStatus: 'completed',
      extractedText: 'Quarterly revenue grew by 12 percent.',
    });

    const resErr = await apiJson(baseUrl, `/documents/${readyDoc._id.toString()}/summarize`, {
      method: 'POST',
      token,
      body: { max_length: 200 },
    });
    assert.ok(resErr.status >= 500 && resErr.status < 600);
    assert.equal(summarizeCalls, 1);

    const readyAfter = await Document.findById(readyDoc._id).lean();
    assert.equal(readyAfter.status, 'processed');
    assert.equal(readyAfter.extractedText, 'Quarterly revenue grew by 12 percent.');
  });
} finally {
  documentService.createDocument = origCreateDocument;
  aiServiceClient.processDocument = origProcessDocument;
  aiServiceClient.summarize = origSummarize;

  await waitForCondition(() => Promise.resolve(ingestionTracker._activeDocuments.size === 0), { timeoutMs: 2000 });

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
}

console.log(`\nDocument Processing Failure Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
