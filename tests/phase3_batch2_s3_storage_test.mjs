/**
 * Phase 3 Batch 2: S3-Compatible Cloud Document Storage Regression Suite (Node / MongoDB).
 * Runs strictly isolated using MongoMemoryServer, temporary disk UPLOAD_DIR, and an in-memory mock S3 client.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_phase3_b2_uploads_'));

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'phase3_b2_access_secret_key_must_be_long_enough_001';
process.env.JWT_REFRESH_SECRET = 'phase3_b2_refresh_secret_key_must_be_long_enough_002';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.CORS_ORIGIN = 'http://localhost:5173';
process.env.AI_SERVICE_URL = 'http://127.0.0.1:59997';
process.env.AI_SERVICE_API_KEY = 'phase3_b2_internal_ai_key_001';

const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;
const jwt = (await import('../server/node_modules/jsonwebtoken/index.js')).default;

const mongod = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongod.getUri();

const app = (await import('../server/src/app.js')).default;
const config = (await import('../server/src/config/index.js')).default;
const { buildServerConfig, validateStorageConfig } = await import('../server/src/config/index.js');
const { StorageService } = await import('../server/src/services/storageService.js');
const defaultStorageService = (await import('../server/src/services/storageService.js')).default;
const documentService = (await import('../server/src/services/documentService.js')).default;
const { executeDocumentIngestion } = await import('../server/src/services/documentIngestionProcessor.js');
const { AdminService } = await import('../server/src/services/adminService.js');
const aiServiceClient = (await import('../server/src/services/aiServiceClient.js')).default;
const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const { migrateLocalDocumentsToS3 } = await import('../scripts/migrate-local-to-s3.js');

const createMockS3Client = () => {
  const objects = new Map();
  let failDeleteForKey = null;
  let failPutForKey = null;
  const stats = { puts: 0, gets: 0, heads: 0, deletes: 0 };

  const streamToBuffer = async (body) => {
    if (Buffer.isBuffer(body)) return body;
    if (typeof body === 'string') return Buffer.from(body);
    const chunks = [];
    for await (const chunk of body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  };

  return {
    objects,
    stats,
    setFailDeleteForKey(key) { failDeleteForKey = key; },
    setFailPutForKey(key) { failPutForKey = key; },
    async send(command) {
      const name = command?.constructor?.name;
      const input = command?.input || {};
      const key = `${input.Bucket}/${input.Key}`;
      if (name === 'PutObjectCommand') {
        stats.puts += 1;
        if (failPutForKey === input.Key) {
          const err = new Error('Simulated S3 put failure');
          err.name = 'InternalError';
          err.$metadata = { httpStatusCode: 500 };
          throw err;
        }
        const buf = await streamToBuffer(input.Body);
        const etag = `"${crypto.createHash('md5').update(buf).digest('hex')}"`;
        objects.set(key, {
          body: buf,
          contentType: input.ContentType || 'application/octet-stream',
          contentLength: buf.length,
          etag,
          metadata: input.Metadata || {},
        });
        return { ETag: etag };
      }
      if (name === 'HeadObjectCommand') {
        stats.heads += 1;
        const entry = objects.get(key);
        if (!entry) {
          const err = new Error('NotFound');
          err.name = 'NotFound';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return {
          ContentLength: entry.contentLength,
          ContentType: entry.contentType,
          ETag: entry.etag,
          Metadata: entry.metadata || {},
        };
      }
      if (name === 'GetObjectCommand') {
        stats.gets += 1;
        const entry = objects.get(key);
        if (!entry) {
          const err = new Error('NoSuchKey');
          err.name = 'NoSuchKey';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return {
          Body: Readable.from(entry.body),
          ContentLength: entry.contentLength,
          ContentType: entry.contentType,
        };
      }
      if (name === 'DeleteObjectCommand') {
        stats.deletes += 1;
        if (failDeleteForKey === input.Key) {
          const err = new Error('AccessDenied to delete object');
          err.name = 'AccessDenied';
          err.$metadata = { httpStatusCode: 403 };
          throw err;
        }
        objects.delete(key);
        return {};
      }
      throw new Error(`Unsupported mock S3 command: ${name}`);
    },
  };
};

let server;
let baseUrl;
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

const signAccessToken = (user) => jwt.sign(
  { id: user._id.toString(), role: user.role },
  process.env.JWT_SECRET,
  { expiresIn: '15m', algorithm: 'HS256' }
);

const buildMultipartRequest = ({ boundary, fieldName, filename, mimeType, buffer }) => {
  const head = Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n`
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return Buffer.concat([head, buffer, tail]);
};

const validPdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');

try {
  await mongoose.connect(process.env.MONGODB_URI);

  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  console.log('\n======================================================================');
  console.log('PHASE 3 BATCH 2: S3-COMPATIBLE OBJECT STORAGE TESTS (NODE)');
  console.log('======================================================================');

  await runCase('1. Storage configuration validation for local, AWS S3, R2, and MinIO', async () => {
    const localCfg = validateStorageConfig({});
    assert.equal(localCfg.STORAGE_DRIVER, 'local');

    assert.throws(() => validateStorageConfig({ STORAGE_DRIVER: 's3', S3_BUCKET: '' }), /S3_BUCKET/);
    assert.throws(() => validateStorageConfig({ STORAGE_DRIVER: 's3', S3_BUCKET: 'b', S3_ENDPOINT: 'ftp://bad' }), /S3_ENDPOINT/);
    assert.throws(() => validateStorageConfig({ STORAGE_DRIVER: 's3', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'only-key' }), /S3_SECRET_ACCESS_KEY/);
    assert.throws(() => validateStorageConfig({ STORAGE_DRIVER: 's3', S3_BUCKET: 'b', S3_ENDPOINT: 'https://acct.r2.cloudflarestorage.com' }), /S3_ACCESS_KEY_ID/);

    const r2Cfg = buildServerConfig({
      NODE_ENV: 'production',
      MONGODB_URI: process.env.MONGODB_URI,
      JWT_SECRET: 'prod_access_secret_key_must_be_32_chars_0001',
      JWT_REFRESH_SECRET: 'prod_refresh_secret_key_must_be_32_chars_002',
      AI_SERVICE_API_KEY: 'prod_internal_key',
      CORS_ORIGIN: 'https://app.docuwise.example',
      QUEUE_DRIVER: 'bullmq',
      REDIS_URL: 'redis://127.0.0.1:6379',
      STORAGE_DRIVER: 's3',
      S3_BUCKET: 'docuwise-prod',
      S3_REGION: 'auto',
      S3_ENDPOINT: 'http://minio.internal:9000',
      S3_ACCESS_KEY_ID: 'minioadmin',
      S3_SECRET_ACCESS_KEY: 'miniosecret',
      S3_FORCE_PATH_STYLE: 'true',
      S3_KEY_PREFIX: 'tenant-docs',
    });
    assert.equal(r2Cfg.storage.driver, 's3');
    assert.equal(r2Cfg.storage.s3.bucket, 'docuwise-prod');
    assert.equal(r2Cfg.storage.s3.forcePathStyle, true);
    assert.equal(r2Cfg.storage.s3.keyPrefix, 'tenant-docs');
  });

  await runCase('2. Invalid uploads are rejected before S3 persistence and leave zero staged temp files', async () => {
    const user = await User.create({
      name: 'Upload Tester',
      email: 'upload_s3_sec@example.com',
      passwordHash: 'hashed_pw',
      role: 'user',
    });
    const token = signAccessToken(user);
    const mockS3 = createMockS3Client();

    const origConfig = defaultStorageService._storageConfig;
    const origClient = defaultStorageService._s3ClientOverride;
    const origQueueDriver = config.ingestion.queueDriver;
    defaultStorageService._storageConfig = {
      driver: 's3',
      s3: { bucket: 'test-bucket', region: 'auto', keyPrefix: 'documents', forcePathStyle: false },
    };
    defaultStorageService._s3ClientOverride = mockS3;

    try {
      const boundary = '----DocuWiseSecBoundary1';
      const body = buildMultipartRequest({
        boundary,
        fieldName: 'document',
        filename: 'fake.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('<html>not a pdf</html>'),
      });
      const res = await fetch(`${baseUrl}/api/documents`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body,
      });
      assert.equal(res.status, 400);
      assert.equal(mockS3.stats.puts, 0);
      assert.equal(fs.readdirSync(tempUploadRoot).length, 0);
    } finally {
      defaultStorageService._storageConfig = origConfig;
      defaultStorageService._s3ClientOverride = origClient;
      config.ingestion.queueDriver = origQueueDriver;
    }
  });

  await runCase('3. Valid S3 upload cleans temp file, streams preview/download, and rolls back on DB save error', async () => {
    const user = await User.create({
      name: 'Cloud User',
      email: 'cloud_s3_user@example.com',
      passwordHash: 'hashed_pw',
      role: 'user',
    });
    const token = signAccessToken(user);
    const mockS3 = createMockS3Client();

    const origConfig = defaultStorageService._storageConfig;
    const origClient = defaultStorageService._s3ClientOverride;
    const origQueueDriver = config.ingestion.queueDriver;
    const origProcessDoc = aiServiceClient.processDocument;
    config.ingestion.queueDriver = 'inline';
    aiServiceClient.processDocument = async () => ({
      success: true,
      extracted_text: 'cloud text',
      page_count: 1,
      chunk_count: 1,
      metadata: {},
    });
    defaultStorageService._storageConfig = {
      driver: 's3',
      s3: { bucket: 'cloud-bucket', region: 'auto', keyPrefix: 'documents', forcePathStyle: true },
    };
    defaultStorageService._s3ClientOverride = mockS3;

    try {
      const boundary = '----DocuWiseUploadBoundary2';
      const body = buildMultipartRequest({
        boundary,
        fieldName: 'document',
        filename: 'cloud_sample.pdf',
        mimeType: 'application/pdf',
        buffer: validPdfBytes,
      });
      const uploadRes = await fetch(`${baseUrl}/api/documents`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body,
      });
      assert.equal(uploadRes.status, 201);
      const uploadedJson = await uploadRes.json();
      const docId = uploadedJson.data._id;

      // Local temp file cleaned up immediately after S3 persistence
      assert.equal(fs.readdirSync(tempUploadRoot).length, 0);
      assert.equal(uploadedJson.data.storageProvider, 's3');
      assert.equal(uploadedJson.data.storageBucket, 'cloud-bucket');
      assert.match(uploadedJson.data.storageKey, new RegExp(`^documents/${user._id}/.*\\.pdf$`));
      assert.equal(uploadedJson.data.filePath, null);
      assert.equal(mockS3.objects.has(`cloud-bucket/${uploadedJson.data.storageKey}`), true);

      // Preview & Download stream from S3 cleanly
      const viewRes = await fetch(`${baseUrl}/api/documents/${docId}/view`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(viewRes.status, 200);
      assert.match(viewRes.headers.get('content-disposition'), /^inline;/);
      assert.equal(viewRes.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await viewRes.arrayBuffer()), validPdfBytes);

      const dlRes = await fetch(`${baseUrl}/api/documents/${docId}/download`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(dlRes.status, 200);
      assert.match(dlRes.headers.get('content-disposition'), /^attachment;/);
      assert.deepEqual(Buffer.from(await dlRes.arrayBuffer()), validPdfBytes);

      // Roll back orphan S3 object if Document.create fails after S3 upload (use distinct bytes so duplicate pre-check passes)
      const origCreate = documentService.createDocument;
      documentService.createDocument = async () => {
        throw new Error('Simulated DB insert failure');
      };
      const putsBeforeRollbackTest = mockS3.stats.puts;
      const deletesBeforeRollbackTest = mockS3.stats.deletes;
      const rollbackBody = buildMultipartRequest({
        boundary,
        fieldName: 'document',
        filename: 'cloud_rollback.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.concat([validPdfBytes, Buffer.from('\n%rollback-unique\n')]),
      });
      try {
        const failRes = await fetch(`${baseUrl}/api/documents`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
          },
          body: rollbackBody,
        });
        assert.equal(failRes.status, 500);
        assert.equal(mockS3.stats.puts, putsBeforeRollbackTest + 1);
        assert.equal(mockS3.stats.deletes, deletesBeforeRollbackTest + 1);
        assert.equal(fs.readdirSync(tempUploadRoot).length, 0);
      } finally {
        documentService.createDocument = origCreate;
      }

      // Allow inline setImmediate cleanup to settle cleanly
      await new Promise((r) => setTimeout(r, 40));
    } finally {
      defaultStorageService._storageConfig = origConfig;
      defaultStorageService._s3ClientOverride = origClient;
      config.ingestion.queueDriver = origQueueDriver;
      aiServiceClient.processDocument = origProcessDoc;
    }
  });

  await runCase('4. Backward-compatible legacy local docs work alongside S3 ingestion/reprocessing', async () => {
    const user = await User.create({
      name: 'Hybrid User',
      email: 'hybrid_local_s3@example.com',
      passwordHash: 'hashed_pw',
      role: 'user',
    });
    const token = signAccessToken(user);

    const legacyFilename = 'legacy-local-doc.pdf';
    const legacyPath = path.join(tempUploadRoot, legacyFilename);
    fs.writeFileSync(legacyPath, validPdfBytes);

    // Explicitly insert a legacy document missing storageProvider field
    const legacyDoc = await Document.collection.insertOne({
      owner: user._id,
      title: 'Legacy Doc',
      originalFilename: 'legacy.pdf',
      storedFilename: legacyFilename,
      filePath: legacyPath,
      mimeType: 'application/pdf',
      fileType: 'pdf',
      fileSize: validPdfBytes.length,
      status: 'processed',
      aiStatus: 'completed',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const dlRes = await fetch(`${baseUrl}/api/documents/${legacyDoc.insertedId}/download`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(dlRes.status, 200);
    assert.deepEqual(Buffer.from(await dlRes.arrayBuffer()), validPdfBytes);

    const s3Doc = await Document.create({
      owner: user._id,
      title: 'S3 Doc',
      originalFilename: 'remote.pdf',
      storedFilename: 'remote-1.pdf',
      storageProvider: 's3',
      storageKey: `documents/${user._id}/remote-1.pdf`,
      storageBucket: 'cloud-bucket',
      filePath: null,
      mimeType: 'application/pdf',
      fileType: 'pdf',
      fileSize: 100,
      status: 'uploaded',
      aiStatus: 'pending',
    });

    const sentPayloads = [];
    const mockAi = {
      async processDocument(payload) {
        sentPayloads.push(payload);
        return { success: true, extracted_text: 'ok', page_count: 1, chunk_count: 1, metadata: {} };
      },
    };
    const mockNotif = { async createNotification() {} };

    await executeDocumentIngestion(
      { documentId: legacyDoc.insertedId.toString(), ownerId: user._id.toString(), isReprocess: true },
      { documentService, aiServiceClient: mockAi, notificationService: mockNotif, isOwnerBlocked: () => false }
    );
    await executeDocumentIngestion(
      { documentId: s3Doc._id.toString(), ownerId: user._id.toString(), isReprocess: true },
      { documentService, aiServiceClient: mockAi, notificationService: mockNotif, isOwnerBlocked: () => false }
    );

    assert.equal(sentPayloads.length, 2);
    assert.equal(sentPayloads[0].storage_provider, 'local');
    assert.equal(sentPayloads[0].file_path, path.resolve(legacyPath));
    assert.equal(sentPayloads[1].storage_provider, 's3');
    assert.equal(sentPayloads[1].storage_key, `documents/${user._id}/remote-1.pdf`);
    assert.equal(sentPayloads[1].storage_bucket, 'cloud-bucket');
    assert.equal('file_path' in sentPayloads[1], false);

    fs.unlinkSync(legacyPath);
  });

  await runCase('5. Failed S3 deletion aborts before deleting MongoDB document and recovers cleanly on retry', async () => {
    const user = await User.create({
      name: 'Delete Guard User',
      email: 'delete_guard_s3@example.com',
      passwordHash: 'hashed_pw',
      role: 'user',
    });
    const mockS3 = createMockS3Client();
    const s3Service = new StorageService({
      storageConfig: { driver: 's3', s3: { bucket: 'del-bucket', region: 'auto' } },
      s3Client: mockS3,
    });

    const key = `documents/${user._id}/protected.pdf`;
    mockS3.objects.set(`del-bucket/${key}`, {
      body: validPdfBytes,
      contentType: 'application/pdf',
      contentLength: validPdfBytes.length,
    });

    const doc = await Document.create({
      owner: user._id,
      title: 'Protected Delete Doc',
      originalFilename: 'protected.pdf',
      storedFilename: 'protected.pdf',
      storageProvider: 's3',
      storageKey: key,
      storageBucket: 'del-bucket',
      filePath: null,
      mimeType: 'application/pdf',
      fileType: 'pdf',
      fileSize: validPdfBytes.length,
    });

    mockS3.setFailDeleteForKey(key);
    const aiMock = {
      async deleteDocument() { return { success: true }; },
      async cleanupUserData() { return { success: true, qdrant_deleted: true, bm25_removed_documents: 1 }; },
    };

    await assert.rejects(
      () => documentService.deleteDocument(doc._id, user._id, 'user', {
        aiClient: aiMock,
        storageService: s3Service,
        cancelDocumentJob: async () => ({ cancelled: true, active: false }),
        retryBaseDelayMs: 5,
        fileRetryBaseDelayMs: 5,
      }),
      (err) => err.errorCode === 'FILE_CLEANUP_FAILED'
    );

    // MongoDB document must still exist!
    const stillExists = await Document.findById(doc._id);
    assert.ok(stillExists, 'MongoDB document must remain when S3 deletion fails');
    assert.equal(mockS3.objects.has(`del-bucket/${key}`), true);

    // Clear fault and verify retry deletes both S3 object and MongoDB doc
    mockS3.setFailDeleteForKey(null);
    await documentService.deleteDocument(doc._id, user._id, 'user', {
      aiClient: aiMock,
      storageService: s3Service,
      cancelDocumentJob: async () => ({ cancelled: true, active: false }),
      retryBaseDelayMs: 5,
      fileRetryBaseDelayMs: 5,
    });
    assert.equal(await Document.findById(doc._id), null);
    assert.equal(mockS3.objects.has(`del-bucket/${key}`), false);

    // Admin cascade user deletion also preserves user & failed S3 doc until S3 delete succeeds
    const adminTarget = await User.create({
      name: 'Admin Delete Target',
      email: 'admin_del_s3@example.com',
      passwordHash: 'hashed_pw',
      role: 'user',
    });
    const key2 = `documents/${adminTarget._id}/user_s3.pdf`;
    mockS3.objects.set(`del-bucket/${key2}`, {
      body: validPdfBytes,
      contentType: 'application/pdf',
      contentLength: validPdfBytes.length,
    });
    const userDoc2 = await Document.create({
      owner: adminTarget._id,
      title: 'Admin S3 Doc',
      originalFilename: 'user_s3.pdf',
      storedFilename: 'user_s3.pdf',
      storageProvider: 's3',
      storageKey: key2,
      storageBucket: 'del-bucket',
      filePath: null,
      mimeType: 'application/pdf',
      fileType: 'pdf',
      fileSize: validPdfBytes.length,
    });

    const adminSvc = new AdminService();
    mockS3.setFailDeleteForKey(key2);
    await assert.rejects(
      () => adminSvc.deleteUser(adminTarget._id.toString(), null, {
        aiClient: aiMock,
        storageService: s3Service,
        markOwnerBlocked: async () => {},
        cancelOwnerJobs: async () => ({ pendingActiveIds: [] }),
        retryBaseDelayMs: 5,
      }),
      (err) => err.errorCode === 'FILE_CLEANUP_FAILED'
    );
    assert.ok(await User.findById(adminTarget._id));
    assert.ok(await Document.findById(userDoc2._id));

    mockS3.setFailDeleteForKey(null);
    const adminDelRes = await adminSvc.deleteUser(adminTarget._id.toString(), null, {
      aiClient: aiMock,
      storageService: s3Service,
      markOwnerBlocked: async () => {},
      cancelOwnerJobs: async () => ({ pendingActiveIds: [] }),
      retryBaseDelayMs: 5,
    });
    assert.equal(adminDelRes.deleted, true);
    assert.equal(adminDelRes.summary.filesDeleted, 1);
    assert.equal(await User.findById(adminTarget._id), null);
    assert.equal(mockS3.objects.has(`del-bucket/${key2}`), false);
  });

  await runCase('6. Idempotent local-to-S3 migration script supports dry-run, failure recovery, and safe retry', async () => {
    const owner = await User.create({
      name: 'Migrator',
      email: 'migrator_s3@example.com',
      passwordHash: 'hashed_pw',
      role: 'user',
    });
    const ownerStr = owner._id.toString();

    const fileA = path.join(tempUploadRoot, 'mig-a.pdf');
    const fileB = path.join(tempUploadRoot, 'mig-b.pdf');
    const fileMissing = path.join(tempUploadRoot, 'mig-missing.pdf');
    fs.writeFileSync(fileA, validPdfBytes);
    fs.writeFileSync(fileB, validPdfBytes);

    const docA = await Document.create({
      owner: owner._id,
      title: 'Mig A',
      originalFilename: 'a.pdf',
      storedFilename: 'mig-a.pdf',
      filePath: fileA,
      mimeType: 'application/pdf',
      fileType: 'pdf',
      fileSize: validPdfBytes.length,
    });
    const docB = await Document.create({
      owner: owner._id,
      title: 'Mig B',
      originalFilename: 'b.pdf',
      storedFilename: 'mig-b.pdf',
      filePath: fileB,
      mimeType: 'application/pdf',
      fileType: 'pdf',
      fileSize: validPdfBytes.length,
    });
    const docC = await Document.create({
      owner: owner._id,
      title: 'Mig Missing',
      originalFilename: 'missing.pdf',
      storedFilename: 'mig-missing.pdf',
      filePath: fileMissing,
      mimeType: 'application/pdf',
      fileType: 'pdf',
      fileSize: validPdfBytes.length,
    });

    const mockS3 = createMockS3Client();
    const s3Service = new StorageService({
      storageConfig: { driver: 's3', s3: { bucket: 'mig-bucket', region: 'auto', keyPrefix: 'documents' } },
      s3Client: mockS3,
    });

    // Dry run must not mutate MongoDB or S3 or local disk
    const drySummary = await migrateLocalDocumentsToS3({
      dryRun: true,
      ownerId: ownerStr,
      uploadDir: tempUploadRoot,
      storageService: s3Service,
    });
    assert.equal(drySummary.scanned, 3);
    assert.equal(drySummary.skippedDryRun, 2);
    assert.equal(drySummary.failed, 1);
    assert.equal(mockS3.stats.puts, 0);
    assert.equal((await Document.findById(docA._id)).storageProvider, 'local');

    // Simulate interrupted run where docB object (with matching sha256) already landed in S3,
    // while docA has a same-length corrupted object in S3 (must be detected via checksum & re-uploaded),
    // and docMissing fails.
    const keyA = `documents/${ownerStr}/mig-a.pdf`;
    const corruptSameLength = Buffer.from(validPdfBytes.toString().replace('trailer', 'xxxxxxx'));
    assert.equal(corruptSameLength.length, validPdfBytes.length);
    mockS3.objects.set(`mig-bucket/${keyA}`, {
      body: corruptSameLength,
      contentType: 'application/pdf',
      contentLength: corruptSameLength.length,
      etag: `"${crypto.createHash('md5').update(corruptSameLength).digest('hex')}"`,
      metadata: { sha256: crypto.createHash('sha256').update(corruptSameLength).digest('hex') },
    });

    const keyB = `documents/${ownerStr}/mig-b.pdf`;
    mockS3.objects.set(`mig-bucket/${keyB}`, {
      body: validPdfBytes,
      contentType: 'application/pdf',
      contentLength: validPdfBytes.length,
      etag: `"${crypto.createHash('md5').update(validPdfBytes).digest('hex')}"`,
      metadata: { sha256: crypto.createHash('sha256').update(validPdfBytes).digest('hex') },
    });
    const putsBefore = mockS3.stats.puts;

    const firstRun = await migrateLocalDocumentsToS3({
      dryRun: false,
      deleteLocal: false,
      ownerId: ownerStr,
      uploadDir: tempUploadRoot,
      storageService: s3Service,
    });
    assert.equal(firstRun.migrated, 2);
    assert.equal(firstRun.adoptedExistingS3, 1);
    assert.equal(firstRun.failed, 1);
    // docA was re-uploaded due to checksum mismatch despite matching byte length; docB was adopted!
    assert.equal(mockS3.stats.puts, putsBefore + 1);
    assert.deepEqual(mockS3.objects.get(`mig-bucket/${keyA}`).body, validPdfBytes);
    assert.equal(fs.existsSync(fileA), true);

    const freshA = await Document.findById(docA._id);
    const freshB = await Document.findById(docB._id);
    assert.equal(freshA.storageProvider, 's3');
    assert.equal(freshA.storageBucket, 'mig-bucket');
    assert.equal(freshA.filePath, null);
    assert.equal(freshB.storageProvider, 's3');
    assert.equal(freshB.storageKey, keyB);

    // Fix missing file and retry -> only docC runs, previous docs already marked s3 and skipped, --delete-local deletes fileMissing
    fs.writeFileSync(fileMissing, validPdfBytes);
    const retryRun = await migrateLocalDocumentsToS3({
      dryRun: false,
      deleteLocal: true,
      ownerId: ownerStr,
      uploadDir: tempUploadRoot,
      storageService: s3Service,
    });
    assert.equal(retryRun.scanned, 1);
    assert.equal(retryRun.migrated, 1);
    assert.equal(retryRun.failed, 0);
    assert.equal(retryRun.localFilesDeleted, 1);
    assert.equal(fs.existsSync(fileMissing), false);

    // Second retry is completely idempotent no-op
    const idempotentRun = await migrateLocalDocumentsToS3({
      dryRun: false,
      ownerId: ownerStr,
      uploadDir: tempUploadRoot,
      storageService: s3Service,
    });
    assert.equal(idempotentRun.scanned, 0);
    assert.equal(idempotentRun.migrated, 0);

    fs.unlinkSync(fileA);
    fs.unlinkSync(fileB);
  });

  console.log('======================================================================');
  console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('======================================================================');
  if (failed > 0) process.exitCode = 1;
} finally {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (mongod) {
    await mongod.stop();
  }
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
}
