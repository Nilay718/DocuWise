/**
 * Phase 2 Step 2: Reusable documentIngestionProcessor unit & integration tests.
 * Uses ephemeral MongoMemoryServer and dependency injection / stubbed AI client.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_p2_step2_'));

process.env.NODE_ENV = 'test';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.JWT_SECRET = 'test_jwt_secret_key_p2_step2_min_32_chars';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_key_p2_step2_min_32';
process.env.AI_SERVICE_API_KEY = 'test_internal_key_p2_step2_min_32';

const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/docuwise_placeholder';
const mongod = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongod.getUri();

const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const Notification = (await import('../server/src/models/Notification.js')).default;
const {
  executeDocumentIngestion,
  IngestionProcessingError,
  classifyIngestionError,
} = await import('../server/src/services/documentIngestionProcessor.js');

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
    name: 'Processor Test Owner',
    email: 'processor.owner@example.com',
    passwordHash: 'TestPass!123',
    role: 'user',
    isActive: true,
  });
  const otherUser = await User.create({
    name: 'Other User',
    email: 'other.user@example.com',
    passwordHash: 'TestPass!123',
    role: 'user',
    isActive: true,
  });

  const samplePath = path.join(tempUploadRoot, 'sample.txt');
  fs.writeFileSync(samplePath, 'Quarterly compliance notes', 'utf8');

  console.log('======================================================================');
  console.log('PHASE 2 STEP 2: DOCUMENT INGESTION PROCESSOR TESTS');
  console.log('======================================================================');

  await runCase('1. Successful processing updates MongoDB statuses, metadata, and creates deduplicated notification', async () => {
    const doc = await Document.create({
      owner: owner._id,
      title: 'Compliance Report',
      originalFilename: 'sample.txt',
      storedFilename: 'sample.txt',
      filePath: samplePath,
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 26,
      status: 'uploaded',
      aiStatus: 'pending',
    });

    const observedDuringAi = [];
    const res = await executeDocumentIngestion(
      {
        documentId: doc._id.toString(),
        ownerIdStr: owner._id.toString(),
        recipientId: owner._id,
        userId: owner._id,
        role: 'user',
        fallbackTitle: doc.title,
        isReprocess: false,
      },
      {
        aiServiceClient: {
          async processDocument(reqPayload) {
            const current = await Document.findById(doc._id).lean();
            observedDuringAi.push({ status: current.status, aiStatus: current.aiStatus, reqPayload });
            return {
              success: true,
              extracted_text: 'Normalized compliance text',
              page_count: 2,
              chunk_count: 3,
              is_ocr: true,
              metadata: { ocr_confidence: 92.5 },
              predicted_category: 'Legal',
              classification_confidence: 0.88,
            };
          },
        },
      }
    );

    assert.equal(res.status, 'processed');
    assert.equal(observedDuringAi.length, 1);
    assert.equal(observedDuringAi[0].status, 'processing');
    assert.equal(observedDuringAi[0].aiStatus, 'extracting');
    assert.equal(observedDuringAi[0].reqPayload.owner_id, owner._id.toString());

    const updated = await Document.findById(doc._id).lean();
    assert.equal(updated.status, 'processed');
    assert.equal(updated.aiStatus, 'completed');
    assert.equal(updated.extractedText, 'Normalized compliance text');
    assert.equal(updated.pageCount, 2);
    assert.equal(updated.chunkCount, 3);
    assert.equal(updated.isOcrProcessed, true);
    assert.equal(updated.predictedCategory, 'Legal');
    assert.equal(updated.classificationConfidence, 0.88);
    assert.equal(updated.processingError, null);
    assert.ok(updated.processedAt instanceof Date);

    const notifs = await Notification.find({
      recipient: owner._id,
      referenceId: doc._id,
      type: 'document_processed',
    }).lean();
    assert.equal(notifs.length, 1);
    assert.equal(notifs[0].title, 'Document Ready');
    assert.equal(notifs[0].eventKey, `doc_processed_${doc._id.toString()}`);
  });

  await runCase('2. Missing document or owner mismatch skips cleanly without AI call or failure notifications', async () => {
    const missingId = new mongoose.Types.ObjectId().toString();
    let aiCalled = 0;

    const missingRes = await executeDocumentIngestion(
      {
        documentId: missingId,
        ownerIdStr: owner._id.toString(),
        recipientId: owner._id,
        userId: owner._id,
        fallbackTitle: 'Deleted Doc',
      },
      {
        aiServiceClient: {
          async processDocument() {
            aiCalled += 1;
            return { success: true };
          },
        },
      }
    );
    assert.equal(missingRes.status, 'skipped');
    assert.equal(aiCalled, 0);

    const ownerDoc = await Document.create({
      owner: owner._id,
      title: 'Owner Only Doc',
      originalFilename: 'sample.txt',
      storedFilename: 'sample.txt',
      filePath: samplePath,
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 26,
      status: 'uploaded',
      aiStatus: 'pending',
    });

    const mismatchRes = await executeDocumentIngestion(
      {
        documentId: ownerDoc._id.toString(),
        ownerIdStr: otherUser._id.toString(),
        recipientId: otherUser._id,
        userId: otherUser._id,
        fallbackTitle: 'Unauthorized Attempt',
      },
      {
        aiServiceClient: {
          async processDocument() {
            aiCalled += 1;
            return { success: true };
          },
        },
      }
    );
    assert.equal(mismatchRes.status, 'skipped');
    assert.equal(aiCalled, 0);
    assert.equal((await Document.findById(ownerDoc._id).lean()).status, 'uploaded');
    assert.equal(await Notification.countDocuments({ referenceId: missingId }), 0);
  });

  await runCase('3. Distinguishes retryable vs terminal AI errors and respects deferred vs final failure updates', async () => {
    const transientErr = Object.assign(new Error('Service temporarily unavailable'), {
      response: { status: 503, data: { error: 'AI worker overloaded' } },
    });
    const terminalHttpErr = Object.assign(new Error('Bad file'), {
      response: { status: 400, data: { error: 'Invalid or unsupported file content' } },
    });
    assert.equal(classifyIngestionError(transientErr).retryable, true);
    assert.equal(classifyIngestionError(terminalHttpErr).retryable, false);

    const doc = await Document.create({
      owner: owner._id,
      title: 'Retry Classification Doc',
      originalFilename: 'sample.txt',
      storedFilename: 'sample.txt',
      filePath: samplePath,
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 26,
      status: 'uploaded',
      aiStatus: 'pending',
    });

    // Attempt 1 (deferred failure finalization for retryable 503): propagates retryable error but keeps 'processing'
    await assert.rejects(
      () => executeDocumentIngestion(
        {
          documentId: doc._id.toString(),
          ownerIdStr: owner._id.toString(),
          recipientId: owner._id,
          userId: owner._id,
          fallbackTitle: doc.title,
        },
        {
          aiServiceClient: {
            async processDocument() {
              throw transientErr;
            },
          },
          shouldFinalizeFailure: (err) => !err.retryable,
        }
      ),
      (err) => err instanceof IngestionProcessingError && err.retryable === true && err.statusCode === 503
    );

    assert.equal((await Document.findById(doc._id).lean()).status, 'processing');
    assert.equal(await Notification.countDocuments({ referenceId: doc._id, type: 'document_failed' }), 0);

    // Terminal failure / final attempt: sets status='failed', processingError, and creates notification
    await assert.rejects(
      () => executeDocumentIngestion(
        {
          documentId: doc._id.toString(),
          ownerIdStr: owner._id.toString(),
          recipientId: owner._id,
          userId: owner._id,
          fallbackTitle: doc.title,
          isReprocess: true,
          reprocessRunId: 777,
        },
        {
          aiServiceClient: {
            async processDocument() {
              return { success: false, error: 'Spoofed file signature rejected' };
            },
          },
        }
      ),
      (err) => err instanceof IngestionProcessingError && err.retryable === false
    );

    const failedDoc = await Document.findById(doc._id).lean();
    assert.equal(failedDoc.status, 'failed');
    assert.equal(failedDoc.aiStatus, 'failed');
    assert.equal(failedDoc.processingError, 'Spoofed file signature rejected');

    const failNotif = await Notification.findOne({
      recipient: owner._id,
      referenceId: doc._id,
      type: 'document_failed',
      eventKey: `doc_reprocess_failed_${doc._id.toString()}_777`,
    }).lean();
    assert.ok(failNotif);
    assert.equal(failNotif.title, 'Reprocessing Failed');
  });

  await runCase('4. Mid-flight owner block or document deletion aborts safely without overwriting status', async () => {
    const doc = await Document.create({
      owner: owner._id,
      title: 'Mid-flight Cancel Doc',
      originalFilename: 'sample.txt',
      storedFilename: 'sample.txt',
      filePath: samplePath,
      fileType: 'txt',
      mimeType: 'text/plain',
      fileSize: 26,
      status: 'uploaded',
      aiStatus: 'pending',
    });

    let deletedMidFlight = false;
    const cancelRes = await executeDocumentIngestion(
      {
        documentId: doc._id.toString(),
        ownerIdStr: owner._id.toString(),
        recipientId: owner._id,
        userId: owner._id,
        fallbackTitle: doc.title,
      },
      {
        isDocumentDeleted: () => deletedMidFlight,
        aiServiceClient: {
          async processDocument() {
            deletedMidFlight = true;
            return { success: true, extracted_text: 'Should be ignored' };
          },
        },
      }
    );

    assert.equal(cancelRes.status, 'skipped');
    assert.equal((await Document.findById(doc._id).lean()).status, 'processing');
    assert.equal(await Notification.countDocuments({ referenceId: doc._id }), 0);
  });

  console.log('======================================================================');
  console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('======================================================================');
  process.exitCode = failed > 0 ? 1 : 0;
} finally {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  await mongod.stop();
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
}
