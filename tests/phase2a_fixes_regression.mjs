import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../server/.env') });

// Configure deterministic test settings before importing app/config
const SHARED_AI_SECRET = 'phase2a_internal_test_secret_value';
process.env.AI_SERVICE_API_KEY = SHARED_AI_SECRET;
process.env.AI_RATE_LIMIT_MAX = '4';
process.env.AI_RATE_LIMIT_WINDOW_MS = '60000';

// Start lightweight mock AI service verifying X-Internal-API-Key
const receivedAiAuthHeaders = [];
const mockAiServer = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const rawBody = Buffer.concat(chunks).toString('utf-8');
  const body = rawBody ? JSON.parse(rawBody) : {};

  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', version: '1.0.0', services: { llm: 'configured:gemini' } }));
    return;
  }

  const headerKey = req.headers['x-internal-api-key'];
  receivedAiAuthHeaders.push({ url: req.url, authorized: headerKey === SHARED_AI_SECRET });
  if (headerKey !== SHARED_AI_SECRET) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ detail: 'Unauthorized internal service request' }));
    return;
  }

  if (req.url === '/process') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      document_id: body.document_id,
      extracted_text: 'Mock extracted text for reprocessing notification test.',
      page_count: 1,
      is_ocr: false,
      metadata: { detected_language: 'en' },
      predicted_category: 'Technical',
      classification_confidence: 0.92,
      chunk_count: 1,
      processing_time_ms: 15
    }));
    return;
  }

  if (req.url === '/chat') {
    const docId = (body.allowed_document_ids && body.allowed_document_ids[0]) || '';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      answer: 'According to Source 1, the document title enrichment works.',
      sources: docId ? [{
        document_id: docId,
        document_title: 'Document',
        page_number: 1,
        chunk_text: 'Sample cited chunk text',
        relevance_score: 0.91,
        ocr_quality_warning: false
      }] : [],
      has_sufficient_context: true,
      response_time_ms: 12
    }));
    return;
  }

  if (req.url === '/search') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, results: [], total: 0, query: body.query || '' }));
    return;
  }

  if (req.url?.startsWith('/process/') && req.method === 'DELETE') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
    return;
  }

  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => mockAiServer.listen(0, '127.0.0.1', resolve));
const mockAiPort = mockAiServer.address().port;
process.env.AI_SERVICE_URL = `http://127.0.0.1:${mockAiPort}`;

const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;
const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const app = (await import('../server/src/app.js')).default;
const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const Notification = (await import('../server/src/models/Notification.js')).default;
const ChatSession = (await import('../server/src/models/ChatSession.js')).default;
const ChatMessage = (await import('../server/src/models/ChatMessage.js')).default;

let passed = 0;
let failed = 0;

function assert(cond, name, details = '') {
  if (cond) {
    console.log(`  PASSED: ${name}`);
    passed++;
  } else {
    console.error(`  FAILED: ${name}`, details || '');
    failed++;
  }
}

let mongod;
let backendServer;
const createdUserIds = [];
const createdDocIds = [];
const createdSessionIds = [];

try {
  console.log('='.repeat(70));
  console.log('RUNNING PHASE 2A BACKEND REGRESSION TESTS');
  console.log('='.repeat(70));

  const targetUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/docuwise';
  try {
    await mongoose.connect(targetUri, { serverSelectionTimeoutMS: 3000 });
    console.log('Connected to MongoDB for Phase 2A tests');
  } catch {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    console.log('Connected to MongoMemoryServer for Phase 2A tests');
  }

  backendServer = http.createServer(app);
  await new Promise((resolve) => backendServer.listen(0, '127.0.0.1', resolve));
  const API_BASE = `http://127.0.0.1:${backendServer.address().port}/api`;

  const ts = Date.now();
  // Setup User A, User B, Admin
  const reg = async (name, email) => {
    const r = await fetch(`${API_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, password: 'Password123!' })
    });
    const d = (await r.json()).data;
    if (d?.user?._id) createdUserIds.push(d.user._id);
    return d;
  };

  const userA = await reg('User A', `usera_p2a_${ts}@test.com`);
  const userB = await reg('User B', `userb_p2a_${ts}@test.com`);
  const admin = await reg('Admin', `admin_p2a_${ts}@test.com`);
  await User.updateOne({ _id: admin.user._id }, { role: 'admin' });

  const tokenA = userA.accessToken;
  const tokenB = userB.accessToken;
  const adminToken = admin.accessToken;

  // Baseline admin stats before creating jpeg test fixture? Check existing jpeg count first
  const baselineRes = await fetch(`${API_BASE}/admin/stats`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  const baselineJpegCount = (await baselineRes.json()).data?.byFileType?.jpeg || 0;

  // Create JPEG, JPG, PNG, PDF documents for User A and one for User B
  const tempFile = path.resolve(__dirname, 'temp_p2a_reprocess.txt');
  fs.writeFileSync(tempFile, 'Reprocess content check');

  const docA = await Document.create({
    owner: userA.user._id,
    title: 'Quarterly Finance Report',
    originalFilename: 'q3_finance.jpeg',
    storedFilename: 'temp_p2a_reprocess.txt',
    filePath: tempFile,
    fileType: 'jpeg',
    mimeType: 'image/jpeg',
    fileSize: 23,
    status: 'processed',
    aiStatus: 'completed',
    extractedText: 'Sample finance text'
  });

  const docPng = await Document.create({
    owner: userA.user._id,
    title: 'Diagram PNG',
    originalFilename: 'diagram.png',
    storedFilename: 'diagram.png',
    filePath: tempFile,
    fileType: 'png',
    mimeType: 'image/png',
    fileSize: 100,
    status: 'processed'
  });

  const docB = await Document.create({
    owner: userB.user._id,
    title: 'User B Private Secret',
    originalFilename: 'secret_b.pdf',
    storedFilename: 'secret_b.pdf',
    filePath: tempFile,
    fileType: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 100,
    status: 'processed'
  });
  createdDocIds.push(docA._id, docPng._id, docB._id);

  // 1. JPEG filter & Admin stats
  let res = await fetch(`${API_BASE}/documents?fileType=jpg,jpeg,png`, {
    headers: { Authorization: `Bearer ${tokenA}` }
  });
  let body = await res.json();
  const listIds = (body.data || []).map((d) => d._id);
  assert(listIds.includes(docA._id.toString()) && listIds.includes(docPng._id.toString()), 'JPEG and PNG returned when filtering images');

  res = await fetch(`${API_BASE}/admin/stats`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  body = await res.json();
  assert(body.data?.byFileType?.jpeg === baselineJpegCount + 1, 'Admin stats tracks jpeg count accurately', body.data?.byFileType);

  // 2. Chat citation title enrichment + ownership isolation
  res = await fetch(`${API_BASE}/chat/sessions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Title Enrichment Session' })
  });
  const sessionId = (await res.json()).data?._id;
  if (sessionId) createdSessionIds.push(sessionId);

  res = await fetch(`${API_BASE}/chat/sessions/${sessionId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'Summarize this', documentIds: [docA._id.toString(), docB._id.toString()] })
  });
  body = await res.json();
  const sources = body.data?.sources || [];
  assert(res.status === 200 && sources.length === 1, 'Chat message returns enriched sources scoped to owned docs');
  assert(sources[0].document_title === 'Quarterly Finance Report', 'Chat citation enriched with real MongoDB document title', sources[0]);

  // 3. Reprocessing notifications
  res = await fetch(`${API_BASE}/documents/${docA._id}/reprocess`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenA}` }
  });
  assert(res.status === 200, 'Reprocess endpoint triggers successfully');

  // Wait briefly for setImmediate async reprocess + notification creation
  let reprocessNotif = null;
  for (let i = 0; i < 20; i++) {
    reprocessNotif = await Notification.findOne({
      recipient: userA.user._id,
      referenceId: docA._id,
      type: 'document_processed'
    });
    if (reprocessNotif) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(Boolean(reprocessNotif && reprocessNotif.title === 'Document Reprocessed'), 'Reprocessing generates persistent document_processed notification');

  // 4. Express -> FastAPI internal authentication
  assert(receivedAiAuthHeaders.length > 0 && receivedAiAuthHeaders.every((h) => h.authorized === true), 'Express sends valid X-Internal-API-Key to AI service', receivedAiAuthHeaders);

  const unauthAiRes = await fetch(`http://127.0.0.1:${mockAiPort}/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'hello' })
  });
  assert(unauthAiRes.status === 401, 'Direct AI service call without X-Internal-API-Key rejected with 401');

  // 5. Joi validation on document, search, chat routes
  const badIdRes = await fetch(`${API_BASE}/documents/not-an-object-id`, {
    headers: { Authorization: `Bearer ${tokenA}` }
  });
  assert(badIdRes.status === 400, 'Invalid ObjectId param rejected with 400');

  const badDocUpdate = await fetch(`${API_BASE}/documents/${docA._id}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ unknownField: 'bad' })
  });
  assert(badDocUpdate.status === 400, 'PUT /documents/:id rejects unknown fields with 400');

  const badSearchEmpty = await fetch(`${API_BASE}/search?q=`, {
    headers: { Authorization: `Bearer ${tokenA}` }
  });
  assert(badSearchEmpty.status === 400, 'GET /search rejects empty query q with 400');

  const badSearchType = await fetch(`${API_BASE}/search?q=test&type=invalid_mode`, {
    headers: { Authorization: `Bearer ${tokenA}` }
  });
  assert(badSearchType.status === 400, 'GET /search rejects invalid type enum with 400');

  const badChatEmpty = await fetch(`${API_BASE}/chat/sessions/${sessionId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: '   ' })
  });
  assert(badChatEmpty.status === 400, 'POST /chat/sessions/:id/messages rejects blank question with 400');

  const badChatDocIds = await fetch(`${API_BASE}/chat/sessions/${sessionId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'Valid?', documentIds: ['invalid-id'] })
  });
  assert(badChatDocIds.status === 400, 'POST /chat/sessions/:id/messages rejects malformed documentIds with 400');

  // 6. AI Rate Limiter enforcement & JSON 429 format (AI_RATE_LIMIT_MAX=4)
  // Note: 1 reprocess + 1 chat message already used 2/4; trigger 2 more searches then 5th should 429
  let hit429 = false;
  let rateBody = null;
  for (let i = 0; i < 6; i++) {
    const r = await fetch(`${API_BASE}/search?q=ratelimit_${i}`, {
      headers: { Authorization: `Bearer ${tokenA}`, 'x-test-rate-limit': 'true' }
    });
    if (r.status === 429) {
      hit429 = true;
      rateBody = await r.json();
      break;
    }
  }
  assert(hit429 && rateBody?.success === false && rateBody?.errorCode === 'RATE_LIMIT_EXCEEDED', 'aiLimiter enforces 429 JSON error on AI endpoints', rateBody);

  if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
  if (createdSessionIds.length) {
    await ChatMessage.deleteMany({ session: { $in: createdSessionIds } });
    await ChatSession.deleteMany({ _id: { $in: createdSessionIds } });
  }
  if (createdUserIds.length) {
    await Notification.deleteMany({ recipient: { $in: createdUserIds } });
    await User.deleteMany({ _id: { $in: createdUserIds } });
  }
  if (createdDocIds.length) {
    await Document.deleteMany({ _id: { $in: createdDocIds } });
  }
} finally {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
  if (backendServer) await new Promise((r) => backendServer.close(r));
  await new Promise((r) => mockAiServer.close(r));
}

console.log('='.repeat(70));
console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('='.repeat(70));
if (failed > 0) process.exit(1);
