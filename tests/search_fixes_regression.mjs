import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../server/.env') });

const SHARED_AI_SECRET = 'search_regression_internal_secret';
process.env.AI_SERVICE_API_KEY = SHARED_AI_SECRET;

const capturedAiSearchRequests = [];
const mockAiServer = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf-8')) : {};

  if (req.url === '/search') {
    capturedAiSearchRequests.push(body);
    const results = (body.allowed_document_ids || []).map((docId, idx) => ({
      document_id: docId,
      document_title: 'AI Title',
      chunk_text: `Matched passage ${idx + 1} for ${body.query}`,
      page_number: 1,
      relevance_score: body.search_type === 'keyword' ? 4.2 : 0.78,
      file_type: 'pdf',
      ocr_quality_warning: false
    }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      results,
      total: results.length,
      query: body.query,
      search_type: body.search_type,
      search_time_ms: 5
    }));
    return;
  }

  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => mockAiServer.listen(0, '127.0.0.1', resolve));
process.env.AI_SERVICE_URL = `http://127.0.0.1:${mockAiServer.address().port}`;

const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;
const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const app = (await import('../server/src/app.js')).default;
const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;

let passed = 0;
let failed = 0;
function assert(cond, name, details = '') {
  if (cond) {
    console.log(`  PASSED: ${name}`);
    passed++;
  } else {
    console.error(`  FAILED: ${name}`, details);
    failed++;
  }
}

let mongod;
let server;

try {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api`;

  // Register two users
  const regA = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Search User A', email: `sa_${Date.now()}@test.com`, password: 'Password123!' })
  });
  const dataA = await regA.json();
  const tokenA = dataA.data.accessToken;
  const userAId = dataA.data.user._id;

  const regB = await fetch(`${baseUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Search User B', email: `sb_${Date.now()}@test.com`, password: 'Password123!' })
  });
  const dataB = await regB.json();
  const userBId = dataB.data.user._id;

  // Create documents testing category vs predictedCategory and ownership
  const docManualCat = await Document.create({
    owner: userAId,
    originalFilename: 'manual.pdf',
    storedFilename: 'manual.pdf',
    filePath: './uploads/manual.pdf',
    fileType: 'pdf',
    title: 'Manual Category Doc',
    category: 'Legal',
    status: 'processed'
  });

  const docPredictedCat = await Document.create({
    owner: userAId,
    originalFilename: 'auto.pdf',
    storedFilename: 'auto.pdf',
    filePath: './uploads/auto.pdf',
    fileType: 'pdf',
    title: 'Auto Predicted Category Doc',
    predictedCategory: 'Legal',
    status: 'processed'
  });

  const docOtherUser = await Document.create({
    owner: userBId,
    originalFilename: 'other.pdf',
    storedFilename: 'other.pdf',
    filePath: './uploads/other.pdf',
    fileType: 'pdf',
    title: 'Other User Legal Doc',
    category: 'Legal',
    predictedCategory: 'Legal',
    status: 'processed'
  });

  // 1. Category filtering matches BOTH category and predictedCategory, while preserving ownership
  const catRes = await fetch(`${baseUrl}/search?q=contract&type=hybrid&category=Legal`, {
    headers: { Authorization: `Bearer ${tokenA}` }
  });
  const catJson = await catRes.json();
  const catIds = (catJson.data?.results || []).map((r) => r.document_id).sort();
  const expectedIds = [docManualCat._id.toString(), docPredictedCat._id.toString()].sort();
  assert(
    catRes.status === 200 && JSON.stringify(catIds) === JSON.stringify(expectedIds),
    'Category filter matches both category & predictedCategory and blocks other users',
    { got: catIds, expected: expectedIds, otherUserId: docOtherUser._id.toString() }
  );

  // 2. Pagination-aware top_k forwarding (page=3, limit=15 => top_k >= 45)
  capturedAiSearchRequests.length = 0;
  const pageRes = await fetch(`${baseUrl}/search?q=contract&type=keyword&page=3&limit=15`, {
    headers: { Authorization: `Bearer ${tokenA}` }
  });
  const pageJson = await pageRes.json();
  const lastAiReq = capturedAiSearchRequests[capturedAiSearchRequests.length - 1] || {};
  assert(
    pageRes.status === 200 && lastAiReq.top_k >= 45 && lastAiReq.page === 3 && lastAiReq.limit === 15,
    'Pagination forwards dynamic top_k >= page * limit instead of hardcoded 20',
    lastAiReq
  );
  assert(
    pageJson.data?.search_type === 'keyword',
    'Backend preserves search_type in response for accurate UI score labeling',
    pageJson.data
  );
} finally {
  if (server) await new Promise((r) => server.close(r));
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
  mockAiServer.close();
}

console.log('='.repeat(70));
console.log(`BACKEND SEARCH FIXES TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('='.repeat(70));
if (failed > 0) process.exit(1);
