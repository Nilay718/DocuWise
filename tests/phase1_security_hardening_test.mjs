/**
 * Phase 1 Security, Data Correctness & Auth Hardening Regression Suite (Node / MongoDB).
 * Strictly isolated using MongoMemoryServer, temporary UPLOAD_DIR, and synthetic files.
 * Covers Tasks 1, 2, 3 (Node side), and 6.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_phase1_sec_'));
const tempOutsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_phase1_outside_'));

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'phase1_test_access_secret_key_must_be_long_enough_001';
process.env.JWT_REFRESH_SECRET = 'phase1_test_refresh_secret_key_must_be_long_enough_002';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.CORS_ORIGIN = 'http://localhost:5173,http://127.0.0.1:5173';
process.env.AI_SERVICE_URL = 'http://127.0.0.1:59998';
process.env.AI_SERVICE_API_KEY = 'phase1_test_internal_ai_key_001';
process.env.TRUST_PROXY = '1';

const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const mongod = await MongoMemoryServer.create();
const memUri = mongod.getUri();
process.env.MONGODB_URI = memUri;

const app = (await import('../server/src/app.js')).default;
const { validateSecurityConfig, parseTrustProxy } = await import('../server/src/config/index.js');
const { createCorsOptions } = await import('../server/src/config/cors.js');
const aiServiceClient = (await import('../server/src/services/aiServiceClient.js')).default;
const authService = (await import('../server/src/services/authService.js')).default;
const notificationService = (await import('../server/src/services/notificationService.js')).default;
const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const ChatSession = (await import('../server/src/models/ChatSession.js')).default;
const Notification = (await import('../server/src/models/Notification.js')).default;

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

/**
 * Minimal pure-Node stored/deflate ZIP archive builder for deterministic DOCX & Zip-bomb fixtures.
 */
function buildZipBuffer(entries) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const useDeflate = Boolean(entry.deflate);
    const compData = useDeflate ? zlib.deflateRawSync(rawData) : rawData;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(rawData);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compData.length, 18);
    local.writeUInt32LE(rawData.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compData.length, 20);
    cd.writeUInt32LE(rawData.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    localParts.push(local, compData);
    centralParts.push(cd);
    offset += local.length + compData.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function buildValidDocxBuffer(text = 'Valid DOCX body') {
  return buildZipBuffer([
    { name: '[Content_Types].xml', data: '<Types></Types>' },
    { name: 'word/document.xml', data: `<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>` },
  ]);
}

async function uploadMultipart(baseUrl, { token, filename, mimeType, bytes }) {
  const form = new FormData();
  form.append('document', new Blob([bytes], { type: mimeType }), filename);
  const res = await fetch(`${baseUrl}/api/documents`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: res.status, data };
}

const origProcessDoc = aiServiceClient.processDocument.bind(aiServiceClient);
const origDeleteDoc = aiServiceClient.deleteDocument.bind(aiServiceClient);
aiServiceClient.processDocument = async () => ({
  success: true,
  extracted_text: 'Stub extracted',
  page_count: 1,
  chunk_count: 1,
  predicted_category: 'Other',
  classification_confidence: 0.9,
  metadata: {},
});
aiServiceClient.deleteDocument = async () => ({ success: true });

let httpServer = null;

try {
  await mongoose.connect(memUri);
  await Promise.all([
    User.syncIndexes(),
    Document.syncIndexes(),
    ChatSession.syncIndexes(),
    Notification.syncIndexes(),
  ]);

  // Verified below using real GET /api/documents with a transient simulated DB failure in production mode

  httpServer = http.createServer(app);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  const owner = await User.create({
    name: 'Phase1 Owner',
    email: 'phase1.owner@example.com',
    passwordHash: 'Phase1Pass!1',
    role: 'user',
    isActive: true,
  });
  const ownerToken = authService.generateTokens(owner._id.toString(), 'user').accessToken;

  console.log('======================================================================');
  console.log('DOCUWISE PHASE 1 SECURITY & API HARDENING REGRESSION SUITE');
  console.log('======================================================================');

  await runCase('Task 1: Document list rejects NoSQL operator queries, malformed sort/category, and escapes regex literally', async () => {
    await Document.create([
      {
        owner: owner._id,
        title: 'Regex Target foo.*(bar)+[1]?^$',
        originalFilename: 'literal.txt',
        storedFilename: 'literal.txt',
        fileType: 'txt',
        mimeType: 'text/plain',
        fileSize: 120,
        filePath: path.join(tempUploadRoot, 'literal.txt'),
        status: 'processed',
        category: 'Report',
      },
      {
        owner: owner._id,
        title: 'Alpha Unrelated fooXYZbar',
        originalFilename: 'unrelated.pdf',
        storedFilename: 'unrelated.pdf',
        fileType: 'pdf',
        mimeType: 'application/pdf',
        fileSize: 999,
        filePath: path.join(tempUploadRoot, 'unrelated.pdf'),
        status: 'failed',
        category: 'Invoice',
      },
    ]);

    // Reject ?status[$ne]=failed operator object injection
    const opStatus = await fetch(`${baseUrl}/api/documents?status[$ne]=failed`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(opStatus.status, 400);

    // Reject ?category[$gt]=, bad sort, bad sortBy, bad fileType, excess limit, unknown keys
    for (const badQs of [
      'category[$gt]=',
      'sort=passwordHash',
      'sortBy=owner',
      'fileType=exe',
      'limit=500',
      'unexpectedKey=1',
    ]) {
      const badRes = await fetch(`${baseUrl}/api/documents?${badQs}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(badRes.status, 400, `Expected 400 for query "${badQs}", got ${badRes.status}`);
    }

    // Regex metacharacters matched literally (must match doc 1 only, not doc 2 "fooXYZbar")
    const literalQuery = encodeURIComponent('foo.*(bar)+[1]?^$');
    const litRes = await fetch(`${baseUrl}/api/documents?search=${literalQuery}`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(litRes.status, 200);
    const litJson = await litRes.json();
    assert.equal(litJson.meta.total, 1);
    assert.equal(litJson.data[0].title, 'Regex Target foo.*(bar)+[1]?^$');

    // Valid sort, category, status, fileType, and pagination preserved
    const validRes = await fetch(`${baseUrl}/api/documents?status=failed&category=Invoice&fileType=pdf&sort=-fileSize&page=1&limit=5`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(validRes.status, 200);
    const validJson = await validRes.json();
    assert.equal(validJson.meta.total, 1);
    assert.equal(validJson.data[0].category, 'Invoice');
  });

  await runCase('Task 2: Strict CORS validation rejects wildcards/missing prod config and blocks unapproved origins', async () => {
    const validProdEnv = {
      NODE_ENV: 'production',
      CORS_ORIGIN: 'https://app.docuwise.io',
      AI_SERVICE_API_KEY: 'a'.repeat(32),
      JWT_SECRET: 'b'.repeat(32),
      JWT_REFRESH_SECRET: 'c'.repeat(32),
    };
    assert.doesNotThrow(() => validateSecurityConfig(validProdEnv));

    assert.throws(() => validateSecurityConfig({ ...validProdEnv, CORS_ORIGIN: '*' }), /wildcard/i);
    assert.throws(() => validateSecurityConfig({ ...validProdEnv, CORS_ORIGIN: '' }), /explicitly configured/i);
    assert.throws(() => validateSecurityConfig({ ...validProdEnv, CORS_ORIGIN: 'not-a-url' }), /invalid origin/i);
    assert.throws(() => validateSecurityConfig({ ...validProdEnv, AI_SERVICE_API_KEY: '   ' }), /AI_SERVICE_API_KEY/i);
    assert.throws(() => validateSecurityConfig({ ...validProdEnv, AI_SERVICE_API_KEY: 'replace-with-strong-internal-ai-api-key' }), /placeholder/i);
    assert.throws(() => validateSecurityConfig({ ...validProdEnv, JWT_SECRET: 'replace-with-32-plus-char-random-jwt-secret-value' }), /placeholder/i);
    assert.throws(() => validateSecurityConfig({ ...validProdEnv, JWT_REFRESH_SECRET: 'your-refresh-secret-change-this-in-production' }), /placeholder/i);
    assert.throws(() => validateSecurityConfig({ ...validProdEnv, JWT_REFRESH_SECRET: validProdEnv.JWT_SECRET }), /distinct/i);
    assert.doesNotThrow(() => validateSecurityConfig({ ...validProdEnv, NODE_ENV: 'development', JWT_SECRET: 'replace-with-dev-secret', CORS_ORIGIN: '*' }));

    // Wildcard runtime options never grant credentials
    const wildcardOpts = createCorsOptions('*');
    await new Promise((resolve) => {
      wildcardOpts.origin('https://evil.example.com', (err) => {
        assert.ok(err && err.statusCode === 403);
        resolve();
      });
    });

    // Live Express CORS test: approved origin succeeds, unapproved origin rejected (403, no ACAO header)
    const okCors = await fetch(`${baseUrl}/api/documents`, {
      headers: { Origin: 'http://localhost:5173', Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(okCors.status, 200);
    assert.equal(okCors.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    assert.equal(okCors.headers.get('access-control-allow-credentials'), 'true');

    const badCors = await fetch(`${baseUrl}/api/documents`, {
      headers: { Origin: 'https://evil-attacker.example', Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(badCors.status, 403);
    assert.equal(badCors.headers.get('access-control-allow-origin'), null);
  });

  await runCase('Task 3: Magic-byte validation, DOCX archive bomb guards, legitimate 5 formats, and download/view containment', async () => {
    const validSamples = [
      { filename: 'sample.pdf', mimeType: 'application/pdf', bytes: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF') },
      { filename: 'sample.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: buildValidDocxBuffer() },
      { filename: 'sample.txt', mimeType: 'text/plain', bytes: Buffer.from('Plain text UTF-8 invoice content.') },
      { filename: 'sample.jpg', mimeType: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]) },
      { filename: 'sample.png', mimeType: 'image/png', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]) },
    ];

    const uploadedIds = [];
    for (const s of validSamples) {
      const up = await uploadMultipart(baseUrl, { token: ownerToken, ...s });
      assert.equal(up.status, 201, `${s.filename} failed: ${JSON.stringify(up.data)}`);
      uploadedIds.push(up.data.data._id);
    }

    // Legitimate view & download succeed with nosniff and Content-Disposition
    const viewRes = await fetch(`${baseUrl}/api/documents/${uploadedIds[0]}/view`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(viewRes.status, 200);
    assert.equal(viewRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(viewRes.headers.get('content-disposition')?.includes('inline;'));

    const dlRes = await fetch(`${baseUrl}/api/documents/${uploadedIds[1]}/download`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(dlRes.status, 200);
    assert.ok(dlRes.headers.get('content-disposition')?.includes('attachment;'));

    const filesBeforeInvalid = fs.readdirSync(tempUploadRoot).length;
    const docsBeforeInvalid = await Document.countDocuments({ owner: owner._id });

    // Spoofed MIME / extension & wrong signatures must be rejected with zero disk/DB persistence
    const invalidSamples = [
      { filename: 'evil.html', mimeType: 'application/pdf', bytes: Buffer.from('%PDF-1.4\nfake') },
      { filename: 'spoof.png', mimeType: 'image/png', bytes: Buffer.from('%PDF-1.4\nnot-a-png') },
      { filename: 'spoof.pdf', mimeType: 'application/pdf', bytes: Buffer.from('<html>not pdf</html>') },
      { filename: 'spoof.jpg', mimeType: 'image/jpeg', bytes: Buffer.from('PNG-fake-bytes') },
      { filename: 'exe.txt', mimeType: 'text/plain', bytes: Buffer.from([0x4d, 0x5a, 0x00, 0x01, 0x02]) },
      { filename: 'notzip.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: Buffer.from('plain text masquerading as docx') },
      // Malicious DOCX containing ../ traversal entry
      {
        filename: 'traversal.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        bytes: buildZipBuffer([
          { name: '[Content_Types].xml', data: '<Types/>' },
          { name: 'word/document.xml', data: '<w:document/>' },
          { name: '../../evil.sh', data: 'echo pwned' },
        ]),
      },
      // High-ratio ZIP bomb DOCX (>100:1 uncompressed/compressed above 1MB)
      {
        filename: 'bomb.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        bytes: buildZipBuffer([
          { name: '[Content_Types].xml', data: '<Types/>' },
          { name: 'word/document.xml', data: Buffer.alloc(2 * 1024 * 1024, 0x41), deflate: true },
        ]),
      },
    ];

    for (const bad of invalidSamples) {
      const badUp = await uploadMultipart(baseUrl, { token: ownerToken, ...bad });
      assert.equal(badUp.status, 400, `Expected 400 for ${bad.filename}, got ${badUp.status}: ${JSON.stringify(badUp.data)}`);
    }
    assert.equal(fs.readdirSync(tempUploadRoot).length, filesBeforeInvalid, 'Rejected uploads must leave zero files in UPLOAD_DIR');
    assert.equal(await Document.countDocuments({ owner: owner._id }), docsBeforeInvalid, 'Rejected uploads must not create DB records');

    // Outside UPLOAD_DIR file cannot be read via /download or /view
    const outsideSecret = path.join(tempOutsideRoot, 'secret.txt');
    fs.writeFileSync(outsideSecret, 'TOP SECRET OUTSIDE FILE');
    const escapedDoc = await Document.create({
      owner: owner._id,
      title: 'Escaped File',
      originalFilename: 'secret.txt',
      storedFilename: 'secret.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      filePath: outsideSecret,
      status: 'processed',
    });

    const dlEscape = await fetch(`${baseUrl}/api/documents/${escapedDoc._id}/download`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(dlEscape.status, 403);
    assert.equal((await dlEscape.json()).errorCode, 'INVALID_FILE_PATH');

    const viewEscape = await fetch(`${baseUrl}/api/documents/${escapedDoc._id}/view`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(viewEscape.status, 403);

    // Let background setImmediate finish cleanly before cleanup
    await new Promise((r) => setTimeout(r, 100));
  });

  await runCase('Task 6: Production 500 error sanitization, 404 JSON routing, fail-closed AI key, trust proxy & Notification partial-unique index', async () => {
    assert.equal(parseTrustProxy('1'), 1);
    assert.equal(parseTrustProxy('false'), false);
    assert.throws(() => parseTrustProxy('true'), /unsafe/i);

    // Unmatched route returns JSON 404
    const notFoundRes = await fetch(`${baseUrl}/api/non-existent-endpoint`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(notFoundRes.status, 404);
    const nfJson = await notFoundRes.json();
    assert.equal(nfJson.errorCode, 'ROUTE_NOT_FOUND');

    // Invalid ID on route -> predictable 400
    const badIdRes = await fetch(`${baseUrl}/api/documents/not-an-objectid`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(badIdRes.status, 400);

    // Production 500 must NOT leak internal DB URL or stack trace
    const origNodeEnv = process.env.NODE_ENV;
    const origDocFind = Document.find;
    process.env.NODE_ENV = 'production';
    Document.find = () => {
      throw new Error('DB connection string mongodb://secret:pass@internal-host/prod failed');
    };
    try {
      const boomRes = await fetch(`${baseUrl}/api/documents`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(boomRes.status, 500);
      const boomText = await boomRes.text();
      assert.equal(boomText.includes('mongodb://'), false, 'Production 500 leaked internal message!');
      assert.equal(boomText.includes('secret:pass'), false);
      assert.equal(JSON.parse(boomText).message, 'Internal server error');
    } finally {
      Document.find = origDocFind;
      process.env.NODE_ENV = origNodeEnv;
    }

    // Missing AI internal key fails closed in production
    const origNodeEnvKey = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const origHdr = aiServiceClient.client.defaults.headers['X-Internal-API-Key'];
      const origEnvKey = process.env.AI_SERVICE_API_KEY;
      delete aiServiceClient.client.defaults.headers['X-Internal-API-Key'];
      process.env.AI_SERVICE_API_KEY = '';
      await assert.rejects(
        () => aiServiceClient.search({ query: 'test' }),
        (err) => err.statusCode === 503 && err.errorCode === 'AI_SERVICE_MISCONFIGURED'
      );
      aiServiceClient.client.defaults.headers['X-Internal-API-Key'] = origHdr;
      process.env.AI_SERVICE_API_KEY = origEnvKey;
    } finally {
      process.env.NODE_ENV = origNodeEnvKey;
    }

    // Multiple notifications with eventKey: null do not collide, while duplicate string eventKey enforces uniqueness/dedup
    const nNull1 = await notificationService.createNotification({
      recipient: owner._id,
      type: 'general',
      title: 'Null key 1',
      message: 'First general message',
      eventKey: null,
    });
    const nNull2 = await notificationService.createNotification({
      recipient: owner._id,
      type: 'general',
      title: 'Null key 2',
      message: 'Second general message',
      eventKey: null,
    });
    assert.notEqual(nNull1._id.toString(), nNull2._id.toString());

    await notificationService.createNotification({
      recipient: owner._id,
      type: 'document_processed',
      title: 'Ready 1',
      message: 'Doc ready',
      eventKey: 'unique_phase1_key_1',
    });
    await assert.rejects(
      () => Notification.create({
        recipient: owner._id,
        type: 'document_processed',
        title: 'Dup direct write',
        message: 'Should fail unique partial index',
        eventKey: 'unique_phase1_key_1',
      }),
      (err) => err.code === 11000
    );

    const docIndexes = await Document.collection.indexes();
    const chatIndexes = await ChatSession.collection.indexes();
    assert.ok(docIndexes.some((idx) => idx.key.owner === 1 && idx.key.createdAt === -1));
    assert.ok(chatIndexes.some((idx) => idx.key.user === 1 && idx.key.updatedAt === -1));
  });

  console.log('======================================================================');
  console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('======================================================================');
  process.exitCode = failed > 0 ? 1 : 0;
} finally {
  aiServiceClient.processDocument = origProcessDoc;
  aiServiceClient.deleteDocument = origDeleteDoc;
  if (httpServer) await new Promise((resolve) => httpServer.close(resolve));
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  await mongod.stop();
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
  fs.rmSync(tempOutsideRoot, { recursive: true, force: true });
}
