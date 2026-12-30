/**
 * Phase 3 Batch 3: BullMQ Blue/Green Re-Indexing Migration & Document Version Tracking Tests.
 * Uses MongoMemoryServer, temporary disk files, and an isolated mock BullMQ Queue/Worker
 * simulating transient retries, interrupted migration recovery, failure isolation, and alias switching.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_phase3_b3_'));

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'phase3_b3_access_secret_key_must_be_long_enough_001';
process.env.JWT_REFRESH_SECRET = 'phase3_b3_refresh_secret_key_must_be_long_enough_002';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.AI_SERVICE_URL = 'http://127.0.0.1:59994';
process.env.AI_SERVICE_API_KEY = 'phase3_b3_internal_key';

const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;
const { UnrecoverableError } = await import('../server/node_modules/bullmq/dist/cjs/index.js');

const mongod = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongod.getUri();

const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const IndexMigrationRun = (await import('../server/src/models/IndexMigrationRun.js')).default;
const documentService = (await import('../server/src/services/documentService.js')).default;
const { executeDocumentIngestion } = await import('../server/src/services/documentIngestionProcessor.js');
const { runBlueGreenReindexMigration } = await import('../server/src/queues/reindexingQueue.js');

class InMemoryRedisConn {
  async quit() { return 'OK'; }
}

const createInMemoryBullMocks = () => {
  const jobs = new Map();
  const handlers = { completed: [], failed: [] };

  class MockQueue {
    constructor(name, opts = {}) {
      this.name = name;
      this.defaultJobOptions = opts.defaultJobOptions || {};
    }
    async getJob(id) {
      return jobs.get(id) || null;
    }
    async add(name, data, opts = {}) {
      const id = opts.jobId || `job-${jobs.size + 1}`;
      const job = {
        id,
        name,
        data,
        opts: { ...this.defaultJobOptions, ...opts },
        attemptsMade: 0,
        _state: 'waiting',
        _progress: null,
        async getState() { return this._state; },
        async updateProgress(p) { this._progress = p; },
        async remove() { jobs.delete(id); },
      };
      jobs.set(id, job);
      return job;
    }
    async close() {}
  }

  class MockWorker {
    constructor(name, processor, opts = {}) {
      this.name = name;
      this.processor = processor;
      this.opts = opts;
      this._closed = false;
    }
    on(event, fn) {
      if (!handlers[event]) handlers[event] = [];
      handlers[event].push(fn);
    }
    async waitUntilReady() {
      // Drain all waiting jobs synchronously/sequentially with retry handling on microtask tick
      setImmediate(async () => {
        for (const job of Array.from(jobs.values())) {
          if (this._closed || job._state !== 'waiting') continue;
          const maxAttempts = job.opts.attempts || 3;
          while (job.attemptsMade < maxAttempts && !this._closed) {
            try {
              job._state = 'active';
              const res = await this.processor(job);
              job.attemptsMade += 1;
              job._state = 'completed';
              for (const fn of handlers.completed) await fn(job, res);
              break;
            } catch (err) {
              job.attemptsMade += 1;
              if (err instanceof UnrecoverableError || job.attemptsMade >= maxAttempts) {
                job._state = 'failed';
                for (const fn of handlers.failed) await fn(job, err);
                break;
              }
              job._state = 'delayed';
              for (const fn of handlers.failed) await fn(job, err);
            }
          }
        }
      });
    }
    async close() {
      this._closed = true;
    }
  }

  return { MockQueue, MockWorker, jobs };
};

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

  console.log('\n======================================================================');
  console.log('PHASE 3 BATCH 3: BLUE/GREEN MIGRATION & VERSION TRACKING TESTS (NODE)');
  console.log('======================================================================');

  await runCase('1. Normal ingestion records embeddingModel, dimensions, indexVersion, and indexedCollection', async () => {
    const owner = await User.create({
      name: 'Version Tracker',
      email: 'version_tracker@example.com',
      passwordHash: 'hashed',
      role: 'user',
    });
    const fpath = path.join(tempUploadRoot, 'ver.pdf');
    fs.writeFileSync(fpath, Buffer.from('%PDF-1.4\n%%EOF'));

    const doc = await Document.create({
      owner: owner._id,
      title: 'Versioned PDF',
      originalFilename: 'ver.pdf',
      storedFilename: 'ver.pdf',
      filePath: fpath,
      fileType: 'pdf',
      mimeType: 'application/pdf',
      status: 'uploaded',
      aiStatus: 'pending',
    });

    const outcome = await executeDocumentIngestion(
      { documentId: doc._id.toString(), ownerId: owner._id.toString() },
      {
        documentService,
        notificationService: { async createNotification() {} },
        isOwnerBlocked: () => false,
        aiServiceClient: {
          async processDocument() {
            return {
              success: true,
              extracted_text: 'tracked',
              page_count: 1,
              chunk_count: 2,
              embedding_model: 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
              embedding_dimensions: 384,
              index_version: 'paraphrase_multilingual_minilm_l12_v2_384',
              indexed_collection: 'docuwise_chunks__paraphrase_multilingual_minilm_l12_v2_384',
              metadata: {},
            };
          },
        },
      }
    );

    assert.equal(outcome.status, 'processed');
    const saved = await Document.findById(doc._id);
    assert.equal(saved.embeddingModel, 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2');
    assert.equal(saved.embeddingDimensions, 384);
    assert.equal(saved.indexVersion, 'paraphrase_multilingual_minilm_l12_v2_384');
    assert.equal(saved.indexedCollection, 'docuwise_chunks__paraphrase_multilingual_minilm_l12_v2_384');
    await Document.deleteOne({ _id: doc._id });
  });

  await runCase('2. Failed migration aborts alias switch cleanly, preserves old active collection, and resumes recovery', async () => {
    const owner = await User.create({
      name: 'Migrator BlueGreen',
      email: 'bg_migrator@example.com',
      passwordHash: 'hashed',
      role: 'user',
    });

    const f1 = path.join(tempUploadRoot, 'doc1.pdf');
    const f2 = path.join(tempUploadRoot, 'doc2.pdf');
    const f3 = path.join(tempUploadRoot, 'doc3.pdf');
    fs.writeFileSync(f1, Buffer.from('%PDF-1.4\n1\n%%EOF'));
    fs.writeFileSync(f2, Buffer.from('%PDF-1.4\n2\n%%EOF'));
    fs.writeFileSync(f3, Buffer.from('%PDF-1.4\n3\n%%EOF'));

    const d1 = await Document.create({
      owner: owner._id, title: 'D1', originalFilename: 'doc1.pdf', storedFilename: 'doc1.pdf',
      filePath: f1, fileType: 'pdf', status: 'processed', aiStatus: 'completed',
      embeddingModel: 'BAAI/bge-small-en-v1.5', indexVersion: 'bge_small_en_v1_5_384', chunkCount: 2,
    });
    const d2 = await Document.create({
      owner: owner._id, title: 'D2', originalFilename: 'doc2.pdf', storedFilename: 'doc2.pdf',
      filePath: f2, fileType: 'pdf', status: 'processed', aiStatus: 'completed',
      embeddingModel: 'BAAI/bge-small-en-v1.5', indexVersion: 'bge_small_en_v1_5_384', chunkCount: 3,
    });
    const d3 = await Document.create({
      owner: owner._id, title: 'D3', originalFilename: 'doc3.pdf', storedFilename: 'doc3.pdf',
      filePath: f3, fileType: 'pdf', status: 'processed', aiStatus: 'completed',
      embeddingModel: 'BAAI/bge-small-en-v1.5', indexVersion: 'bge_small_en_v1_5_384', chunkCount: 2,
    });

    const greenCol = 'docuwise_chunks__paraphrase_multilingual_minilm_l12_v2_384';
    const targetVer = 'paraphrase_multilingual_minilm_l12_v2_384';
    let activeCollection = 'docuwise_chunks__bge_small_en_v1_5_384';
    const greenPointsByDoc = new Map();
    const processedDocIds = [];
    let d2Attempts = 0;
    let failD3Permanently = true;
    let switchCallCount = 0;

    const fakeAiClient = {
      async getCollectionStatus() {
        return {
          active_alias: 'docuwise_chunks',
          active_collection: activeCollection,
          configured_model: 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
          configured_dimensions: 384,
          configured_index_version: targetVer,
          target_versioned_collection: greenCol,
        };
      },
      async prepareCollection(target) {
        assert.equal(target, greenCol);
        return { success: true, target_collection: greenCol };
      },
      async processDocument(payload) {
        assert.equal(payload.target_collection, greenCol);
        assert.equal(payload.skip_bm25_update, true);
        processedDocIds.push(payload.document_id);

        // Transient 503 on doc2 attempt #1 -> must retry and succeed on attempt #2
        if (payload.document_id === d2._id.toString()) {
          d2Attempts += 1;
          if (d2Attempts === 1) {
            const e = new Error('Transient Qdrant timeout');
            e.response = { status: 503, data: { error: 'Transient 503' } };
            throw e;
          }
        }
        // Persistent failure on doc3 in Run 1 -> must NOT switch alias
        if (payload.document_id === d3._id.toString() && failD3Permanently) {
          const e = new Error('Corrupt transient upstream outage');
          e.response = { status: 422, data: { error: 'Unprocessable file during run 1' } };
          throw e;
        }

        const chunkMap = {
          [d1._id.toString()]: 2,
          [d2._id.toString()]: 3,
          [d3._id.toString()]: 2,
        };
        const chunkCount = chunkMap[payload.document_id] || 1;
        greenPointsByDoc.set(payload.document_id, chunkCount);
        return {
          success: true,
          extracted_text: 'ok',
          page_count: 1,
          chunk_count: chunkCount,
          embedding_model: 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
          embedding_dimensions: 384,
          index_version: targetVer,
          indexed_collection: greenCol,
          metadata: {},
        };
      },
      async verifyCollection(colName) {
        const total = Array.from(greenPointsByDoc.values()).reduce((a, b) => a + b, 0);
        return { success: true, collection: colName, info: { status: 'green', points_count: total } };
      },
      async switchCollectionAlias({ targetCollection }) {
        switchCallCount += 1;
        activeCollection = targetCollection;
        return { switched: true, active_collection: activeCollection };
      },
    };

    // Dry run reports exact pending count without mutating activeCollection
    const dryRes = await runBlueGreenReindexMigration({
      dryRun: true,
      DocumentModel: Document,
      MigrationRunModel: IndexMigrationRun,
      aiClient: fakeAiClient,
    });
    assert.equal(dryRes.pendingCount, 3);
    assert.equal(dryRes.aliasSwitched, false);

    // Run 1: d1 succeeds, d2 retries and succeeds, d3 fails -> alias MUST NOT switch and live statuses stay 'processed'
    const mockBull1 = createInMemoryBullMocks();
    const progressEvents = [];
    const run1 = await runBlueGreenReindexMigration({
      QueueClass: mockBull1.MockQueue,
      WorkerClass: mockBull1.MockWorker,
      queueConnection: new InMemoryRedisConn(),
      workerConnection: new InMemoryRedisConn(),
      DocumentModel: Document,
      MigrationRunModel: IndexMigrationRun,
      aiClient: fakeAiClient,
      attempts: 3,
      backoffMs: 50,
      onProgress: (ev) => progressEvents.push(ev),
    });

    assert.equal(run1.status, 'failed');
    assert.equal(run1.aliasSwitched, false);
    assert.equal(switchCallCount, 0);
    assert.equal(activeCollection, 'docuwise_chunks__bge_small_en_v1_5_384');
    assert.equal(run1.succeededCount, 2);
    assert.equal(run1.failedCount, 1);
    assert.equal(run1.failures.length, 1);
    assert.equal(String(run1.failures[0].documentId), d3._id.toString());
    assert.ok(progressEvents.some((e) => e.event === 'retry_scheduled'));

    // Critical check: d3's live Document.status stayed 'processed' so existing search/RAG never hid it!
    assert.equal((await Document.findById(d3._id)).status, 'processed');
    assert.equal((await Document.findById(d1._id)).indexVersion, targetVer);
    assert.equal((await Document.findById(d2._id)).indexVersion, targetVer);

    // Run 2 (Resume after fixing d3): d1 and d2 MUST NOT be re-processed! Only d3 runs, then alias switches!
    failD3Permanently = false;
    processedDocIds.length = 0;
    const mockBull2 = createInMemoryBullMocks();
    const run2 = await runBlueGreenReindexMigration({
      QueueClass: mockBull2.MockQueue,
      WorkerClass: mockBull2.MockWorker,
      queueConnection: new InMemoryRedisConn(),
      workerConnection: new InMemoryRedisConn(),
      DocumentModel: Document,
      MigrationRunModel: IndexMigrationRun,
      aiClient: fakeAiClient,
      resume: true,
      retryFailed: true,
    });

    assert.deepEqual(processedDocIds, [d3._id.toString()]);
    assert.equal(run2.status, 'completed');
    assert.equal(run2.aliasSwitched, true);
    assert.equal(switchCallCount, 1);
    assert.equal(activeCollection, greenCol);
    assert.equal(run2.verifiedPoints, 7);
  });

  console.log('======================================================================');
  console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('======================================================================');
  if (failed > 0) process.exitCode = 1;
} finally {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (mongod) {
    await mongod.stop();
  }
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
}
