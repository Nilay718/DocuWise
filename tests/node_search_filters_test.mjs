/**
 * Isolated integration tests for Backend Search Validation, fileType, date range, and short-circuiting (Phase 4, P1-1).
 * Uses MongoMemoryServer and mocked aiServiceClient; never touches live MongoDB.
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

dotenv.config({ path: path.resolve('server/.env') });

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_p11_search';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret_p11_search';
process.env.AI_SERVICE_API_KEY = process.env.AI_SERVICE_API_KEY || 'test_internal_key_p11';

const express = (await import('../server/node_modules/express/index.js')).default;
const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const authService = (await import('../server/src/services/authService.js')).default;
const aiServiceClient = (await import('../server/src/services/aiServiceClient.js')).default;
const routes = (await import('../server/src/routes/index.js')).default;
const { errorMiddleware } = await import('../server/src/middleware/errorMiddleware.js');

const apiGet = async (baseUrl, queryString, token) => {
  const res = await fetch(`${baseUrl}/api/search${queryString}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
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
const origAiSearch = aiServiceClient.search.bind(aiServiceClient);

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
    name: 'Search Filter Tester',
    email: 'search.filters@example.com',
    passwordHash: 'TestPass123!',
    role: 'user',
    isActive: true,
  });
  const token = authService.generateTokens(user._id.toString()).accessToken;

  const docPdfEarly = await Document.create({
    owner: user._id,
    title: 'Early November PDF',
    originalFilename: 'early.pdf',
    storedFilename: 'early.pdf',
    fileType: 'pdf',
    mimeType: 'application/pdf',
    filePath: './uploads/early.pdf',
    status: 'processed',
    createdAt: new Date('2026-11-01T10:00:00.000Z'),
  });
  const docDocxMid = await Document.create({
    owner: user._id,
    title: 'Mid November DOCX',
    originalFilename: 'mid.docx',
    storedFilename: 'mid.docx',
    fileType: 'docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    filePath: './uploads/mid.docx',
    status: 'processed',
    createdAt: new Date('2026-11-15T12:00:00.000Z'),
  });
  const docJpg = await Document.create({
    owner: user._id,
    title: 'Receipt JPG',
    originalFilename: 'receipt.jpg',
    storedFilename: 'receipt.jpg',
    fileType: 'jpg',
    mimeType: 'image/jpeg',
    filePath: './uploads/receipt.jpg',
    status: 'processed',
    createdAt: new Date('2026-12-01T09:00:00.000Z'),
  });
  const docJpeg = await Document.create({
    owner: user._id,
    title: 'Receipt JPEG',
    originalFilename: 'receipt.jpeg',
    storedFilename: 'receipt.jpeg',
    fileType: 'jpeg',
    mimeType: 'image/jpeg',
    filePath: './uploads/receipt.jpeg',
    status: 'processed',
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
  });
  const docPng = await Document.create({
    owner: user._id,
    title: 'Diagram PNG',
    originalFilename: 'diagram.png',
    storedFilename: 'diagram.png',
    fileType: 'png',
    mimeType: 'image/png',
    filePath: './uploads/diagram.png',
    status: 'processed',
    createdAt: new Date('2026-12-01T11:00:00.000Z'),
  });

  await runCase('1. searchQuerySchema rejects missing/blank q, invalid type, invalid dates, bad bounds, and unknown query params', async () => {
    let aiCalls = 0;
    aiServiceClient.search = async () => {
      aiCalls += 1;
      return { success: true, results: [], total: 0 };
    };

    for (const qs of [
      '',
      '?q=%20%20%20',
      '?q=test&type=vector_only',
      '?q=test&dateFrom=not-a-valid-date',
      '?q=test&page=0',
      '?q=test&limit=101',
      '?q=test&unexpectedField=1',
    ]) {
      const res = await apiGet(baseUrl, qs, token);
      assert.equal(res.status, 400, `Expected 400 for ${qs}, got ${res.status}`);
      assert.equal(res.data.errorCode, 'VALIDATION_ERROR');
    }

    assert.equal(aiCalls, 0, 'Validation failures must never invoke AI search');
  });

  await runCase('2. fileType=image/images and comma-separated fileType filters scope allowed_document_ids accurately', async () => {
    const captured = [];
    aiServiceClient.search = async (payload) => {
      captured.push(payload);
      return {
        success: true,
        results: payload.allowed_document_ids.map((id) => ({ document_id: id, chunk_text: 'hit', relevance_score: 0.9 })),
        total: payload.allowed_document_ids.length,
        query: payload.query,
        search_type: payload.search_type,
      };
    };

    const resImg = await apiGet(baseUrl, '?q=receipt&fileType=image', token);
    assert.equal(resImg.status, 200);
    assert.deepEqual(
      captured[0].allowed_document_ids.slice().sort(),
      [docJpg._id.toString(), docJpeg._id.toString(), docPng._id.toString()].sort()
    );

    const resMulti = await apiGet(baseUrl, '?q=report&fileType=pdf,docx', token);
    assert.equal(resMulti.status, 200);
    assert.deepEqual(
      captured[1].allowed_document_ids.slice().sort(),
      [docPdfEarly._id.toString(), docDocxMid._id.toString()].sort()
    );
  });

  await runCase('3. dateFrom/dateTo filters scope documents, short-circuit 0-match queries without calling AI, and enrich results safely', async () => {
    const captured = [];
    aiServiceClient.search = async (payload) => {
      captured.push(payload);
      return {
        success: true,
        results: [
          { document_id: docDocxMid._id.toString(), chunk_text: 'matched mid', relevance_score: 0.88 },
          { document_id: 'unknown_orphan_id', chunk_text: 'stale ref', relevance_score: 0.2, file_type: 'txt' },
        ],
        total: 2,
        query: payload.query,
        search_type: payload.search_type,
      };
    };

    const resDate = await apiGet(
      baseUrl,
      '?q=november&dateFrom=2026-11-10T00:00:00.000Z&dateTo=2026-11-30T23:59:59.000Z',
      token
    );
    assert.equal(resDate.status, 200);
    assert.equal(captured.length, 1);
    assert.deepEqual(captured[0].allowed_document_ids, [docDocxMid._id.toString()]);
    assert.equal(resDate.data.data.results[0].document_title, 'Mid November DOCX');
    assert.equal(resDate.data.data.results[0].file_type, 'docx');
    assert.equal(resDate.data.data.results[1].document_title, 'Unknown Document');

    // Category with zero owned matching documents short-circuits without calling AI service
    const resZero = await apiGet(baseUrl, '?q=november&category=NoSuchCategory', token);
    assert.equal(resZero.status, 200);
    assert.deepEqual(resZero.data.data, { results: [], total: 0, query: 'november' });
    assert.equal(captured.length, 1, 'Zero-doc filter match must short-circuit without calling AI service');
  });
} finally {
  aiServiceClient.search = origAiSearch;
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (mongoServer) {
    await mongoServer.stop();
  }
}

console.log(`\nNode Search Filters Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
