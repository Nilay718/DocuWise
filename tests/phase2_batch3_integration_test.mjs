/**
 * Phase 2 Batch 3 (Steps 5 + 6): End-to-End Express API + BullMQ Queue + Worker + Deletion Coordination Tests.
 * Uses ephemeral MongoMemoryServer, real Express routes, real documentIngestionProcessor & worker processor,
 * and deterministic Redis/BullMQ queue & AI service test doubles (no live Redis required).
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_p2_b3_'));

process.env.NODE_ENV = 'test';
process.env.QUEUE_DRIVER = 'bullmq';
process.env.REDIS_URL = 'redis://127.0.0.1:6379';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.JWT_SECRET = 'test_jwt_secret_key_p2_batch3_min_32';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_key_p2_batch3_32';
process.env.AI_SERVICE_API_KEY = 'test_internal_key_p2_batch3_min_32';

const express = (await import('../server/node_modules/express/index.js')).default;
const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const mongod = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongod.getUri();

const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const Notification = (await import('../server/src/models/Notification.js')).default;
const authService = (await import('../server/src/services/authService.js')).default;
const aiServiceClient = (await import('../server/src/services/aiServiceClient.js')).default;
const adminService = (await import('../server/src/services/adminService.js')).default;
const {
  setIngestionQueueTestHooks,
  getDocumentJobId,
  isDocumentDeleted,
  isOwnerBlockedRemote,
} = await import('../server/src/queues/documentIngestionQueue.js');
const { createIngestionJobProcessor } = await import('../server/src/workers/documentIngestionWorker.js');
const routes = (await import('../server/src/routes/index.js')).default;
const { errorMiddleware } = await import('../server/src/middleware/errorMiddleware.js');

class MockRedisClient extends EventEmitter {
  constructor() {
    super();
    this.kv = new Map();
    this.failOps = false;
  }
  async set(key, value) {
    if (this.failOps) throw new Error('ECONNREFUSED 127.0.0.1:6379');
    this.kv.set(key, String(value));
    return 'OK';
  }
  async get(key) {
    if (this.failOps) throw new Error('ECONNREFUSED 127.0.0.1:6379');
    return this.kv.has(key) ? this.kv.get(key) : null;
  }
}

class MockBullQueue extends EventEmitter {
  constructor() {
    super();
    this.jobs = new Map();
    this.failOps = false;
    this.hangOps = false;
  }
  async getJob(jobId) {
    if (this.failOps) throw new Error('ECONNREFUSED 127.0.0.1:6379');
    if (this.hangOps) await new Promise(() => {});
    return this.jobs.get(jobId) || null;
  }
  async add(name, data, opts = {}) {
    if (this.failOps) throw new Error('ECONNREFUSED 127.0.0.1:6379');
    if (this.hangOps) await new Promise(() => {});
    const id = opts.jobId || `job-${this.jobs.size + 1}`;
    if (this.jobs.has(id)) {
      return this.jobs.get(id);
    }
    const job = {
      id,
      name,
      data,
      opts,
      state: 'waiting',
      attemptsMade: 0,
      failedReason: null,
      getState: async () => job.state,
      remove: async () => {
        this.jobs.delete(id);
      },
    };
    this.jobs.set(id, job);
    return job;
  }
}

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
  form.append('document', new Blob([bytes], { type: mimeType }), filename);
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

const origProcessAi = aiServiceClient.processDocument.bind(aiServiceClient);
const origDeleteAi = aiServiceClient.deleteDocument.bind(aiServiceClient);
const origCleanupUserAi = aiServiceClient.cleanupUserData.bind(aiServiceClient);

let httpServer;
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

try {
  await mongoose.connect(process.env.MONGODB_URI);
  assert.notEqual(mongoose.connection.name, 'docuwise');

  const mockRedis = new MockRedisClient();
  const mockQueue = new MockBullQueue();
  setIngestionQueueTestHooks({ queue: mockQueue, redisClient: mockRedis });

  const workerProcessor = createIngestionJobProcessor({
    isDocumentDeleted: (id) => isDocumentDeleted(id, { redisClient: mockRedis }),
    isOwnerBlockedRemote: (id) => isOwnerBlockedRemote(id, { redisClient: mockRedis }),
  });

  const runWorkerJob = async (job) => {
    job.state = 'active';
    try {
      const result = await workerProcessor(job);
      job.state = 'completed';
      return result;
    } catch (err) {
      job.state = 'failed';
      job.failedReason = err.message;
      throw err;
    }
  };

  const app = express();
  app.use(express.json());
  app.use('/api', routes);
  app.use(errorMiddleware);

  await new Promise((resolve) => {
    httpServer = app.listen(0, '127.0.0.1', resolve);
  });
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  const owner = await User.create({
    name: 'Phase2 Producer User',
    email: 'p2.producer@example.com',
    passwordHash: 'TestPass!123',
    role: 'user',
    isActive: true,
  });
  const admin = await User.create({
    name: 'Phase2 Admin User',
    email: 'p2.admin@example.com',
    passwordHash: 'AdminPass!123',
    role: 'admin',
    isActive: true,
  });

  const userToken = authService.generateTokens(owner._id.toString(), 'user').accessToken;
  const adminToken = authService.generateTokens(admin._id.toString(), 'admin').accessToken;

  console.log('======================================================================');
  console.log('PHASE 2 BATCH 3: EXPRESS + QUEUE + WORKER + DELETION INTEGRATION');
  console.log('======================================================================');

  let doc1Id = null;

  await runCase('1. Upload -> enqueue -> standalone worker processing -> completed status & notification', async () => {
    let aiCalls = 0;
    aiServiceClient.processDocument = async (reqPayload) => {
      aiCalls += 1;
      return {
        success: true,
        document_id: reqPayload.document_id,
        extracted_text: 'Queued ingestion extracted body',
        page_count: 1,
        chunk_count: 2,
        is_ocr: false,
        metadata: { author: 'DocuWise QA' },
        predicted_category: 'Report',
        classification_confidence: 0.94,
      };
    };

    const uploadRes = await uploadMultipart(baseUrl, '/documents', {
      token: userToken,
      filename: 'queued_upload.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('Hello BullMQ upload pipeline'),
    });

    assert.equal(uploadRes.status, 201);
    assert.equal(uploadRes.data.success, true);
    assert.equal(uploadRes.data.data.status, 'uploaded');
    doc1Id = uploadRes.data.data._id;

    // Wait 50ms to confirm API process did NOT run inline processing on its own
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(aiCalls, 0, 'Express API must enqueue only and never process inline in bullmq mode');

    const queuedJob = mockQueue.jobs.get(getDocumentJobId(doc1Id));
    assert.ok(queuedJob, 'Deterministic BullMQ job must exist in queue after upload');
    assert.equal(queuedJob.name, 'ingest-document');
    assert.equal(queuedJob.state, 'waiting');

    // Run separate worker processor
    const workerOut = await runWorkerJob(queuedJob);
    assert.equal(workerOut.status, 'processed');
    assert.equal(aiCalls, 1);

    const statusRes = await apiJson(baseUrl, `/documents/${doc1Id}/status`, { token: userToken });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.data.status, 'processed');
    assert.equal(statusRes.data.data.aiStatus, 'completed');

    const readyNotif = await Notification.findOne({
      recipient: owner._id,
      referenceId: doc1Id,
      type: 'document_processed',
    }).lean();
    assert.ok(readyNotif);
  });

  await runCase('2. Reprocess replaces terminal job; duplicate reprocess while active returns 409 without clobbering', async () => {
    const repRes = await apiJson(baseUrl, `/documents/${doc1Id}/reprocess`, {
      method: 'POST',
      token: userToken,
    });
    assert.equal(repRes.status, 200);
    assert.equal(repRes.data.data.status, 'uploaded');

    const job = mockQueue.jobs.get(getDocumentJobId(doc1Id));
    assert.ok(job);
    assert.equal(job.name, 'reprocess-document');
    assert.equal(job.state, 'waiting');

    // Simulate worker actively processing job -> duplicate reprocess across API instances rejects with 409
    job.state = 'active';
    await Document.findByIdAndUpdate(doc1Id, { status: 'processing', aiStatus: 'extracting' });

    const dupRes = await apiJson(baseUrl, `/documents/${doc1Id}/reprocess`, {
      method: 'POST',
      token: userToken,
    });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.data.errorCode, 'DOCUMENT_PROCESSING_IN_PROGRESS');
    assert.equal((await Document.findById(doc1Id).lean()).status, 'processing');

    // Finish active job cleanly
    await runWorkerJob(job);
    assert.equal((await Document.findById(doc1Id).lean()).status, 'processed');
  });

  await runCase('3. Redis unavailability during upload and reprocess fails cleanly with 503 and marks failed', async () => {
    mockQueue.failOps = true;
    try {
      const uploadFail = await uploadMultipart(baseUrl, '/documents', {
        token: userToken,
        filename: 'redis_down_upload.txt',
        mimeType: 'text/plain',
        bytes: Buffer.from('Upload while Redis down'),
      });
      assert.equal(uploadFail.status, 503);
      assert.equal(uploadFail.data.errorCode, 'QUEUE_UNAVAILABLE');

      const docs = await Document.find({ owner: owner._id, originalFilename: 'redis_down_upload.txt' }).lean();
      assert.equal(docs.length, 1);
      assert.equal(docs[0].status, 'failed', 'Uploaded doc must NOT stay silently stuck in uploaded when enqueue fails');
      assert.equal(docs[0].aiStatus, 'failed');
      assert.ok(docs[0].processingError.includes('temporarily unavailable'));

      const reprocessFail = await apiJson(baseUrl, `/documents/${docs[0]._id.toString()}/reprocess`, {
        method: 'POST',
        token: userToken,
      });
      assert.equal(reprocessFail.status, 503);
      assert.equal(reprocessFail.data.errorCode, 'QUEUE_UNAVAILABLE');
      assert.equal((await Document.findById(docs[0]._id).lean()).status, 'failed');
    } finally {
      mockQueue.failOps = false;
    }
  });

  await runCase('4. Delete while waiting removes job cleanly; delete while active triggers compensating AI cleanup', async () => {
    const deletedAiIds = [];
    aiServiceClient.deleteDocument = async (id) => {
      deletedAiIds.push(id);
      return { success: true };
    };

    // 4a: Delete while job is waiting in queue
    const waitingUpload = await uploadMultipart(baseUrl, '/documents', {
      token: userToken,
      filename: 'delete_waiting.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('Delete before worker starts'),
    });
    assert.equal(waitingUpload.status, 201);
    const waitingDocId = waitingUpload.data.data._id;
    const waitingFilePath = waitingUpload.data.data.filePath;
    assert.ok(mockQueue.jobs.has(getDocumentJobId(waitingDocId)));

    const delWaitingRes = await apiJson(baseUrl, `/documents/${waitingDocId}`, {
      method: 'DELETE',
      token: userToken,
    });
    assert.equal(delWaitingRes.status, 200);
    assert.equal(mockQueue.jobs.has(getDocumentJobId(waitingDocId)), false, 'Waiting BullMQ job must be removed');
    assert.equal(await isDocumentDeleted(waitingDocId, { redisClient: mockRedis }), true);
    assert.equal(await Document.findById(waitingDocId), null);
    assert.equal(fs.existsSync(waitingFilePath), false);
    assert.ok(deletedAiIds.includes(waitingDocId));

    // 4b: Delete while worker is actively inside AI processDocument
    const activeUpload = await uploadMultipart(baseUrl, '/documents', {
      token: userToken,
      filename: 'delete_active.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('Delete during active AI processing'),
    });
    assert.equal(activeUpload.status, 201);
    const activeDocId = activeUpload.data.data._id;
    const activeFilePath = activeUpload.data.data.filePath;
    const activeJob = mockQueue.jobs.get(getDocumentJobId(activeDocId));

    let aiEnteredResolve;
    let releaseAiResolve;
    const aiEntered = new Promise((r) => { aiEnteredResolve = r; });
    const releaseAi = new Promise((r) => { releaseAiResolve = r; });

    aiServiceClient.processDocument = async (reqPayload) => {
      aiEnteredResolve();
      await releaseAi;
      return { success: true, document_id: reqPayload.document_id, extracted_text: 'late result' };
    };

    const workerPromise = runWorkerJob(activeJob);
    await aiEntered;

    // Trigger DELETE while active job is running; release AI 40ms later so cancelDocumentJob wait finishes cleanly
    setTimeout(() => releaseAiResolve(), 40);
    const delActiveRes = await apiJson(baseUrl, `/documents/${activeDocId}`, {
      method: 'DELETE',
      token: userToken,
    });
    const workerRes = await workerPromise;

    assert.equal(delActiveRes.status, 200);
    assert.equal(workerRes.status, 'skipped');
    assert.equal(workerRes.reason, 'cancelled_after_ai');
    assert.equal(await Document.findById(activeDocId), null, 'Deleted document must not be recreated or updated');
    assert.equal(fs.existsSync(activeFilePath), false);
    assert.ok(
      deletedAiIds.filter((id) => id === activeDocId).length >= 2,
      'Compensating worker cleanup and deleteDocument must purge AI vectors'
    );
  });

  await runCase('5. Admin user deletion blocks owner via Redis, drains/cancels queue jobs, and deletes cleanly', async () => {
    const victim = await User.create({
      name: 'Victim User',
      email: 'p2.victim@example.com',
      passwordHash: 'VictimPass!123',
      role: 'user',
      isActive: true,
    });
    const victimToken = authService.generateTokens(victim._id.toString(), 'user').accessToken;
    const victimIdStr = victim._id.toString();

    aiServiceClient.processDocument = async (reqPayload) => ({
      success: true,
      document_id: reqPayload.document_id,
      extracted_text: 'ok',
    });
    aiServiceClient.cleanupUserData = async () => ({
      success: true,
      qdrant_deleted: true,
      remaining_qdrant_points: 0,
      bm25_removed_documents: 1,
    });

    // Victim uploads 2 docs: docQ stays waiting, docA runs actively
    const upQ = await uploadMultipart(baseUrl, '/documents', {
      token: victimToken,
      filename: 'victim_waiting.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('Queued victim file'),
    });
    const upA = await uploadMultipart(baseUrl, '/documents', {
      token: victimToken,
      filename: 'victim_active.txt',
      mimeType: 'text/plain',
      bytes: Buffer.from('Active victim file'),
    });
    assert.equal(upQ.status, 201);
    assert.equal(upA.status, 201);
    const docQId = upQ.data.data._id;
    const docAId = upA.data.data._id;
    const activeVictimJob = mockQueue.jobs.get(getDocumentJobId(docAId));

    let enteredVictimAi;
    let releaseVictimAi;
    const enteredPromise = new Promise((r) => { enteredVictimAi = r; });
    const releasePromise = new Promise((r) => { releaseVictimAi = r; });
    aiServiceClient.processDocument = async (reqPayload) => {
      enteredVictimAi();
      await releasePromise;
      return { success: true, document_id: reqPayload.document_id, extracted_text: 'stale' };
    };

    const activeWorkerRun = runWorkerJob(activeVictimJob);
    await enteredPromise;

    // 5a: If active worker hangs beyond timeout, admin delete returns 503 INGESTION_IN_PROGRESS & preserves user
    await assert.rejects(
      () => adminService.deleteUser(victimIdStr, admin, { ingestionWaitTimeoutMs: 40 }),
      (err) => err.statusCode === 503 && err.errorCode === 'INGESTION_IN_PROGRESS'
    );
    assert.ok(await User.findById(victimIdStr), 'Victim record must be preserved when active queue job times out');
    assert.equal(await isOwnerBlockedRemote(victimIdStr, { redisClient: mockRedis }), true);
    assert.equal(mockQueue.jobs.has(getDocumentJobId(docQId)), false, 'Waiting job should already be cancelled');

    // 5b: Release active worker cleanly and retry admin user deletion via HTTP API -> completes 200
    setTimeout(() => releaseVictimAi(), 40);
    const adminDelRes = await apiJson(baseUrl, `/admin/users/${victimIdStr}`, {
      method: 'DELETE',
      token: adminToken,
    });
    const victimWorkerRes = await activeWorkerRun;

    assert.equal(adminDelRes.status, 200);
    assert.equal(victimWorkerRes.status, 'skipped');
    assert.equal(await User.findById(victimIdStr), null);
    assert.equal(await Document.countDocuments({ owner: victimIdStr }), 0);
  });

  console.log('======================================================================');
  console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('======================================================================');
  process.exitCode = failed > 0 ? 1 : 0;
} finally {
  aiServiceClient.processDocument = origProcessAi;
  aiServiceClient.deleteDocument = origDeleteAi;
  aiServiceClient.cleanupUserData = origCleanupUserAi;
  setIngestionQueueTestHooks(null);

  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  await mongod.stop();
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
}
