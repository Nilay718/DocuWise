/**
 * Phase 2 Batch 2 (Steps 3 + 4): BullMQ Queue, Tombstone Coordinator & Standalone Worker Tests.
 * Uses ephemeral MongoMemoryServer, real Mongoose Document/Notification models, real BullMQ UnrecoverableError,
 * and deterministic in-memory Redis/BullMQ queue & worker doubles (no live Redis server required).
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_p2_b2_'));

process.env.NODE_ENV = 'test';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.JWT_SECRET = 'test_jwt_secret_key_p2_batch2_min_32';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_key_p2_batch2_32';
process.env.AI_SERVICE_API_KEY = 'test_internal_key_p2_batch2_min_32';
process.env.REDIS_URL = 'redis://127.0.0.1:6379';
process.env.QUEUE_DRIVER = 'bullmq';
process.env.INGESTION_WORKER_CONCURRENCY = '3';
process.env.INGESTION_JOB_ATTEMPTS = '3';
process.env.INGESTION_BACKOFF_MS = '2500';
process.env.INGESTION_LOCK_DURATION_MS = '180000';

const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;
const { UnrecoverableError } = await import('../server/node_modules/bullmq/dist/cjs/index.js');

const mongod = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongod.getUri();

const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const Notification = (await import('../server/src/models/Notification.js')).default;
const { closeRedisConnections } = await import('../server/src/config/redis.js');

const {
  enqueueDocument,
  getDocumentJobId,
  getDocumentJobStatus,
  markDocumentDeleted,
  isDocumentDeleted,
  markOwnerBlocked,
  isOwnerBlockedRemote,
  cancelDocumentJob,
  cancelOwnerJobs,
  buildDefaultJobOptions,
} = await import('../server/src/queues/documentIngestionQueue.js');

const {
  createIngestionJobProcessor,
  startDocumentIngestionWorker,
} = await import('../server/src/workers/documentIngestionWorker.js');

/** Minimal in-memory Redis store implementing set/get/quit/disconnect for unit isolation */
class MockRedisClient extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.options = opts;
    this.kv = new Map();
    this.status = 'ready';
    this.quitCalls = 0;
  }
  async set(key, value, mode, ttl) {
    this.kv.set(key, { value: String(value), mode, ttl });
    return 'OK';
  }
  async get(key) {
    return this.kv.has(key) ? this.kv.get(key).value : null;
  }
  async quit() {
    this.quitCalls += 1;
    this.status = 'end';
    this.emit('end');
    return 'OK';
  }
  disconnect() {
    this.status = 'end';
    this.emit('end');
  }
}

/** In-memory BullMQ Queue double preserving job states and removal semantics */
class MockBullQueue extends EventEmitter {
  constructor(name, opts) {
    super();
    this.name = name;
    this.opts = opts;
    this.jobs = new Map();
    this.closed = false;
  }
  async getJob(jobId) {
    return this.jobs.get(jobId) || null;
  }
  async add(name, data, opts = {}) {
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
      removed: false,
      getState: async () => job.state,
      remove: async () => {
        job.removed = true;
        this.jobs.delete(id);
      },
    };
    this.jobs.set(id, job);
    return job;
  }
  async close() {
    this.closed = true;
  }
}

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

try {
  await mongoose.connect(process.env.MONGODB_URI);
  assert.notEqual(mongoose.connection.name, 'docuwise');

  const owner = await User.create({
    name: 'Worker Queue Owner',
    email: 'worker.owner@example.com',
    passwordHash: 'TestPass!123',
    role: 'user',
    isActive: true,
  });

  const samplePath = path.join(tempUploadRoot, 'worker_sample.txt');
  fs.writeFileSync(samplePath, 'BullMQ ingestion worker test file', 'utf8');

  console.log('======================================================================');
  console.log('PHASE 2 BATCH 2 (STEPS 3 + 4): QUEUE & STANDALONE WORKER TESTS');
  console.log('======================================================================');

  await runCase('1. enqueueDocument creates normalized job with deterministic ID and retry defaults', async () => {
    const mockRedis = new MockRedisClient();
    const mockQueue = new MockBullQueue('docuwise-document-ingestion', {});
    const docId = new mongoose.Types.ObjectId();

    const defaultOpts = buildDefaultJobOptions();
    assert.equal(defaultOpts.attempts, 3);
    assert.deepEqual(defaultOpts.backoff, { type: 'exponential', delay: 2500 });

    const res = await enqueueDocument(
      {
        documentId: docId,
        ownerId: owner._id,
        recipientId: owner._id,
        userId: owner._id,
        role: 'user',
        fallbackTitle: 'Queue Test Doc',
        isReprocess: false,
      },
      { queue: mockQueue, redisClient: mockRedis }
    );

    assert.equal(res.queued, true);
    assert.equal(res.jobId, `ingest-${docId.toString()}`);
    assert.equal(res.jobName, 'ingest-document');
    assert.equal(typeof res.payload.documentId, 'string');
    assert.equal(typeof res.payload.ownerId, 'string');
    assert.equal(res.job.opts.attempts, 3);
    assert.deepEqual(res.job.opts.backoff, { type: 'exponential', delay: 2500 });

    const lookup = await getDocumentJobStatus(docId, { queue: mockQueue });
    assert.equal(lookup.exists, true);
    assert.equal(lookup.state, 'waiting');
  });

  await runCase('2. Duplicate active-job prevention rejects waiting/active/delayed jobs with 409', async () => {
    const mockRedis = new MockRedisClient();
    const mockQueue = new MockBullQueue('docuwise-document-ingestion', {});
    const docId = new mongoose.Types.ObjectId().toString();

    await enqueueDocument(
      { documentId: docId, ownerId: owner._id, fallbackTitle: 'Dup Doc' },
      { queue: mockQueue, redisClient: mockRedis }
    );

    for (const activeState of ['waiting', 'active', 'delayed']) {
      mockQueue.jobs.get(getDocumentJobId(docId)).state = activeState;
      await assert.rejects(
        () => enqueueDocument(
          { documentId: docId, ownerId: owner._id, fallbackTitle: 'Dup Doc', isReprocess: true, reprocessRunId: 10 },
          { queue: mockQueue, redisClient: mockRedis }
        ),
        (err) => err.statusCode === 409 && err.errorCode === 'DOCUMENT_PROCESSING_IN_PROGRESS'
      );
    }
    assert.equal(mockQueue.jobs.size, 1);
  });

  await runCase('3. Terminal jobs (completed/failed) are safely removed and replaced on reprocess', async () => {
    const mockRedis = new MockRedisClient();
    const mockQueue = new MockBullQueue('docuwise-document-ingestion', {});
    const docId = new mongoose.Types.ObjectId().toString();
    const jobId = getDocumentJobId(docId);

    const first = await enqueueDocument(
      { documentId: docId, ownerId: owner._id, fallbackTitle: 'Replace Me' },
      { queue: mockQueue, redisClient: mockRedis }
    );
    first.job.state = 'failed';

    const second = await enqueueDocument(
      { documentId: docId, ownerId: owner._id, fallbackTitle: 'Replace Me', isReprocess: true, reprocessRunId: 42 },
      { queue: mockQueue, redisClient: mockRedis }
    );

    assert.equal(first.job.removed, true, 'Prior failed job must be removed before re-adding');
    assert.equal(second.queued, true);
    assert.equal(second.jobId, jobId);
    assert.equal(second.jobName, 'reprocess-document');
    assert.equal(second.payload.isReprocess, true);
    assert.equal(second.payload.reprocessRunId, 42);
    assert.equal(mockQueue.jobs.get(jobId).state, 'waiting');
  });

  await runCase('4. Retryable transient errors keep status processing until final exhaustion; terminal errors throw UnrecoverableError immediately', async () => {
    const mockRedis = new MockRedisClient();

    // 4a: Transient HTTP 503 across attempts 1..3
    const transientDoc = await Document.create({
      owner: owner._id,
      title: 'Transient Retry Doc',
      originalFilename: 'worker_sample.txt',
      storedFilename: 'worker_sample.txt',
      filePath: samplePath,
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 33,
      status: 'uploaded',
      aiStatus: 'pending',
    });

    const processor503 = createIngestionJobProcessor({
      isDocumentDeleted: (id) => isDocumentDeleted(id, { redisClient: mockRedis }),
      isOwnerBlockedRemote: (id) => isOwnerBlockedRemote(id, { redisClient: mockRedis }),
      aiServiceClient: {
        async processDocument() {
          const err = new Error('Gateway timeout');
          err.response = { status: 504, data: { error: 'AI upstream timeout' } };
          throw err;
        },
        async deleteDocument() {
          return { success: true };
        },
      },
    });

    // Attempt 1 (attemptsMade: 0, attempts: 3) -> retryable error, NOT UnrecoverableError, doc remains 'processing'
    await assert.rejects(
      () => processor503({
        id: getDocumentJobId(transientDoc._id),
        data: { documentId: transientDoc._id.toString(), ownerIdStr: owner._id.toString(), fallbackTitle: 'Transient Retry Doc' },
        attemptsMade: 0,
        opts: { attempts: 3 },
      }),
      (err) => err.name !== 'UnrecoverableError' && err.retryable === true
    );
    assert.equal((await Document.findById(transientDoc._id).lean()).status, 'processing');
    assert.equal(await Notification.countDocuments({ referenceId: transientDoc._id, type: 'document_failed' }), 0);

    // Final Attempt 3 (attemptsMade: 2, attempts: 3) -> marks doc 'failed' & sends notification
    await assert.rejects(
      () => processor503({
        id: getDocumentJobId(transientDoc._id),
        data: { documentId: transientDoc._id.toString(), ownerIdStr: owner._id.toString(), fallbackTitle: 'Transient Retry Doc' },
        attemptsMade: 2,
        opts: { attempts: 3 },
      }),
      (err) => err.retryable === true
    );
    const exhaustedDoc = await Document.findById(transientDoc._id).lean();
    assert.equal(exhaustedDoc.status, 'failed');
    assert.equal(exhaustedDoc.aiStatus, 'failed');
    assert.equal(exhaustedDoc.processingError, 'AI upstream timeout');
    assert.equal(await Notification.countDocuments({ referenceId: transientDoc._id, type: 'document_failed' }), 1);

    // 4b: Terminal HTTP 400 invalid file signature -> marks failed on attempt 1 AND throws UnrecoverableError
    const badDoc = await Document.create({
      owner: owner._id,
      title: 'Invalid File Doc',
      originalFilename: 'worker_sample.txt',
      storedFilename: 'worker_sample.txt',
      filePath: samplePath,
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 33,
      status: 'uploaded',
      aiStatus: 'pending',
    });

    const processor400 = createIngestionJobProcessor({
      isDocumentDeleted: (id) => isDocumentDeleted(id, { redisClient: mockRedis }),
      isOwnerBlockedRemote: (id) => isOwnerBlockedRemote(id, { redisClient: mockRedis }),
      aiServiceClient: {
        async processDocument() {
          const err = new Error('Bad upload');
          err.response = { status: 400, data: { error: 'Invalid or unsupported file content' } };
          throw err;
        },
        async deleteDocument() {
          return { success: true };
        },
      },
    });

    await assert.rejects(
      () => processor400({
        id: getDocumentJobId(badDoc._id),
        data: { documentId: badDoc._id.toString(), ownerIdStr: owner._id.toString(), fallbackTitle: 'Invalid File Doc' },
        attemptsMade: 0,
        opts: { attempts: 4 },
      }),
      (err) => err instanceof UnrecoverableError && err.statusCode === 400
    );

    const terminalFailedDoc = await Document.findById(badDoc._id).lean();
    assert.equal(terminalFailedDoc.status, 'failed');
    assert.equal(terminalFailedDoc.processingError, 'Invalid or unsupported file content');
  });

  await runCase('5. Deleted doc & blocked owner tombstones prevent enqueue/execution and clean up mid-flight vectors', async () => {
    const mockRedis = new MockRedisClient();
    const mockQueue = new MockBullQueue('docuwise-document-ingestion', {});

    const docQueued = await Document.create({
      owner: owner._id,
      title: 'Cancelled Queued Doc',
      originalFilename: 'worker_sample.txt',
      storedFilename: 'worker_sample.txt',
      filePath: samplePath,
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 33,
      status: 'uploaded',
      aiStatus: 'pending',
    });

    await enqueueDocument(
      { documentId: docQueued._id.toString(), ownerId: owner._id, fallbackTitle: docQueued.title },
      { queue: mockQueue, redisClient: mockRedis }
    );

    const cancelRes = await cancelDocumentJob(docQueued._id.toString(), { queue: mockQueue, redisClient: mockRedis });
    assert.equal(cancelRes.cancelled, true);
    assert.equal(cancelRes.removed, true);
    assert.equal(mockQueue.jobs.size, 0);

    // Enqueue rejected once deleted tombstone is active
    const blockedEnqueue = await enqueueDocument(
      { documentId: docQueued._id.toString(), ownerId: owner._id, fallbackTitle: docQueued.title },
      { queue: mockQueue, redisClient: mockRedis }
    );
    assert.equal(blockedEnqueue.queued, false);
    assert.equal(blockedEnqueue.reason, 'document_deleted');

    // Worker skips tombstoned doc without marking failed or calling AI
    let aiCalls = 0;
    let deleteAiCalls = [];
    const tombstoneProcessor = createIngestionJobProcessor({
      isDocumentDeleted: (id) => isDocumentDeleted(id, { redisClient: mockRedis }),
      isOwnerBlockedRemote: (id) => isOwnerBlockedRemote(id, { redisClient: mockRedis }),
      aiServiceClient: {
        async processDocument() {
          aiCalls += 1;
          return { success: true };
        },
        async deleteDocument(id) {
          deleteAiCalls.push(id);
          return { success: true };
        },
      },
    });

    const preSkip = await tombstoneProcessor({
      id: getDocumentJobId(docQueued._id),
      data: { documentId: docQueued._id.toString(), ownerIdStr: owner._id.toString(), fallbackTitle: docQueued.title },
      attemptsMade: 0,
      opts: { attempts: 3 },
    });
    assert.equal(preSkip.status, 'skipped');
    assert.equal(preSkip.reason, 'document_deleted');
    assert.equal(aiCalls, 0);
    assert.equal((await Document.findById(docQueued._id).lean()).status, 'uploaded');

    // Mid-flight deletion after AI runs triggers compensating deleteDocument call & keeps doc untouched
    const midFlightDoc = await Document.create({
      owner: owner._id,
      title: 'Midflight Delete Doc',
      originalFilename: 'worker_sample.txt',
      storedFilename: 'worker_sample.txt',
      filePath: samplePath,
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 33,
      status: 'uploaded',
      aiStatus: 'pending',
    });

    const midFlightProcessor = createIngestionJobProcessor({
      isDocumentDeleted: (id) => isDocumentDeleted(id, { redisClient: mockRedis }),
      isOwnerBlockedRemote: (id) => isOwnerBlockedRemote(id, { redisClient: mockRedis }),
      aiServiceClient: {
        async processDocument() {
          await markDocumentDeleted(midFlightDoc._id.toString(), { redisClient: mockRedis });
          return { success: true, extracted_text: 'Ignore stale output' };
        },
        async deleteDocument(id) {
          deleteAiCalls.push(id);
          return { success: true };
        },
      },
    });

    const midOutcome = await midFlightProcessor({
      id: getDocumentJobId(midFlightDoc._id),
      data: { documentId: midFlightDoc._id.toString(), ownerIdStr: owner._id.toString(), fallbackTitle: midFlightDoc.title },
      attemptsMade: 0,
      opts: { attempts: 3 },
    });
    assert.equal(midOutcome.status, 'skipped');
    assert.equal(midOutcome.reason, 'cancelled_after_ai');
    assert.deepEqual(deleteAiCalls, [midFlightDoc._id.toString()]);
    assert.equal((await Document.findById(midFlightDoc._id).lean()).status, 'processing');

    // Owner block cancels owned docs & rejects new enqueues for that owner
    const blockedOwnerId = new mongoose.Types.ObjectId().toString();
    const docOwned = new mongoose.Types.ObjectId().toString();
    await enqueueDocument(
      { documentId: docOwned, ownerId: blockedOwnerId, fallbackTitle: 'Owned Doc' },
      { queue: mockQueue, redisClient: mockRedis }
    );
    const ownerCancelRes = await cancelOwnerJobs(blockedOwnerId, [docOwned], { queue: mockQueue, redisClient: mockRedis });
    assert.equal(ownerCancelRes.blocked, true);
    assert.equal(ownerCancelRes.cancelledCount, 1);
    await markOwnerBlocked(blockedOwnerId, { redisClient: mockRedis });
    assert.equal(await isOwnerBlockedRemote(blockedOwnerId, { redisClient: mockRedis }), true);
    const ownerSkip = await tombstoneProcessor({
      id: 'ingest-other',
      data: { documentId: new mongoose.Types.ObjectId().toString(), ownerIdStr: blockedOwnerId, fallbackTitle: 'Blocked Owner' },
      attemptsMade: 0,
      opts: { attempts: 3 },
    });
    assert.equal(ownerSkip.status, 'skipped');
    assert.equal(ownerSkip.reason, 'owner_blocked');
  });

  await runCase('6. Worker startup failure handling, configuration wiring, graceful shutdown, and Redis cleanup', async () => {
    // Reject startup when QUEUE_DRIVER is not bullmq
    await assert.rejects(
      () => startDocumentIngestionWorker({ queueDriver: 'inline', installSignalHandlers: false }),
      /QUEUE_DRIVER/
    );

    let closedCount = 0;
    let capturedOpts = null;

    class MockWorker extends EventEmitter {
      constructor(queueName, processor, opts) {
        super();
        capturedOpts = { queueName, hasProcessor: typeof processor === 'function', opts };
      }
      async waitUntilReady() {
        return true;
      }
      async close() {
        closedCount += 1;
      }
    }

    const mockWorkerConn = new MockRedisClient();
    const { worker, shutdown } = await startDocumentIngestionWorker({
      WorkerClass: MockWorker,
      connection: mockWorkerConn,
      installSignalHandlers: true,
    });

    assert.ok(worker);
    assert.equal(capturedOpts.queueName, 'docuwise-document-ingestion');
    assert.equal(capturedOpts.hasProcessor, true);
    assert.equal(capturedOpts.opts.concurrency, 3);
    assert.equal(capturedOpts.opts.lockDuration, 180000);
    assert.equal(capturedOpts.opts.connection, mockWorkerConn);

    // Emit harmless error event -> should be handled via attached error listener without throwing
    worker.emit('error', new Error('Simulated transient Redis disconnect'));

    // Idempotent shutdown drains worker cleanly and cleans Redis connections
    await Promise.all([shutdown({ signal: 'SIGTERM' }), shutdown({ signal: 'SIGTERM' })]);
    assert.equal(closedCount, 1, 'shutdown() must close worker exactly once idempotently');
    await closeRedisConnections();

    // Failing waitUntilReady cleans up cleanly
    let failedClosed = false;
    class FailingWorker extends EventEmitter {
      async waitUntilReady() {
        await new Promise(() => {});
      }
      async close() {
        failedClosed = true;
      }
    }
    await assert.rejects(
      () => startDocumentIngestionWorker({
        WorkerClass: FailingWorker,
        connection: new MockRedisClient(),
        startupTimeoutMs: 30,
        installSignalHandlers: false,
      }),
      /timed out/
    );
    assert.equal(failedClosed, true, 'Failed startup must close partial worker cleanly');
  });

  console.log('======================================================================');
  console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('======================================================================');
  process.exitCode = failed > 0 ? 1 : 0;
} finally {
  await closeRedisConnections();
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  await mongod.stop();
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
}
