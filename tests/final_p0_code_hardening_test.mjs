/**
 * Focused regression tests for DocuWise Final Audit P0 Code Hardening:
 * 1. Search & Chat > 2,000-document scoping via owner_id + strict isolation (no 422 ceiling).
 * 2. Internal Axios proxy bypass for loopback/internal AI URLs while preserving external proxy routing.
 * 3. Explicit ObjectId validation on POST /api/documents/:id/reprocess.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

dotenv.config({ path: path.resolve('server/.env') });
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_final_p0_hardening';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_final_p0_hardening';
process.env.AI_SERVICE_API_KEY = process.env.AI_SERVICE_API_KEY || 'test_internal_final_p0_key';
process.env.QUEUE_DRIVER = 'inline';

const express = (await import('../server/node_modules/express/index.js')).default;
const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const ChatSession = (await import('../server/src/models/ChatSession.js')).default;
const authService = (await import('../server/src/services/authService.js')).default;
const searchService = (await import('../server/src/services/searchService.js')).default;
const chatService = (await import('../server/src/services/chatService.js')).default;
const aiServiceClientModule = await import('../server/src/services/aiServiceClient.js');
const aiServiceClient = aiServiceClientModule.default;
const { shouldBypassProxyForTarget } = aiServiceClientModule;
const routes = (await import('../server/src/routes/index.js')).default;
const { errorMiddleware } = await import('../server/src/middleware/errorMiddleware.js');
const serverAxios = (await import('../server/node_modules/axios/index.js')).default;

let mongoServer;
let httpServer;
let passed = 0;
let failed = 0;

const origSearch = aiServiceClient.search.bind(aiServiceClient);
const origChat = aiServiceClient.chat.bind(aiServiceClient);
const origBaseUrl = aiServiceClient.client.defaults.baseURL;

const runCase = async (name, fn) => {
  try {
    await fn();
    console.log(`  PASSED: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  FAILED: ${name}`);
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

  const userA = await User.create({
    name: 'Large Archive User A',
    email: 'large.a@example.com',
    passwordHash: 'Password123!',
    role: 'user',
    isActive: true,
  });
  const userB = await User.create({
    name: 'Other User B',
    email: 'large.b@example.com',
    passwordHash: 'Password123!',
    role: 'user',
    isActive: true,
  });

  const tokenA = authService.generateTokens(userA._id.toString()).accessToken;

  // Bulk insert 2,060 processed docs for User A (including older target doc #0) + 1 failed doc + 5 docs for User B
  const bulkDocsA = [];
  const baseTime = new Date('2026-01-01T00:00:00.000Z').getTime();
  for (let i = 0; i < 2060; i += 1) {
    const isOldTarget = i === 0;
    bulkDocsA.push({
      owner: userA._id,
      title: isOldTarget ? 'Annual Tax Ledger 2019 Special' : `Archive Record ${i}`,
      originalFilename: isOldTarget ? 'tax_ledger_2019.pdf' : `record_${i}.pdf`,
      storedFilename: `stored_${i}.pdf`,
      filePath: `./uploads/stored_${i}.pdf`,
      fileType: i < 2020 ? 'pdf' : 'txt',
      category: i < 2020 ? 'Financial' : 'Other',
      status: i === 2059 ? 'failed' : 'processed',
      createdAt: new Date(baseTime + i * 60000),
      metadata: {
        keywords: isOldTarget ? ['tax_ledger_2019', 'audit'] : ['archive'],
        summary_snippet: isOldTarget ? 'Special legacy tax ledger from 2019' : `Routine archive entry ${i}`,
      },
    });
  }
  const insertedA = await Document.insertMany(bulkDocsA);
  const oldTargetDoc = insertedA[0];
  const latestDocA = insertedA[2050];
  const failedDocA = insertedA[2059];

  const insertedB = await Document.insertMany(
    Array.from({ length: 5 }, (_, idx) => ({
      owner: userB._id,
      title: `Secret User B Doc ${idx}`,
      originalFilename: `secret_b_${idx}.pdf`,
      storedFilename: `secret_b_${idx}.pdf`,
      filePath: `./uploads/secret_b_${idx}.pdf`,
      fileType: 'pdf',
      category: 'Financial',
      status: 'processed',
    }))
  );
  const docB = insertedB[0];

  // Case 1 (2,001 & 5,000 docs), missing/invalid owner_id fail-closed, failed/deleted exclusion
  await runCase('1. Search & Chat at 2,001 and 5,000 docs: owner isolation, filters, failed/deleted exclusion & fail-closed owner_id', async () => {
    const capturedSearch = [];
    const capturedChat = [];
    const captured = capturedSearch;
    aiServiceClient.search = async (payload) => {
      capturedSearch.push(payload);
      return {
        success: true,
        results: [
          { document_id: latestDocA._id.toString(), chunk_text: 'valid user A chunk', relevance_score: 0.91 },
          { document_id: failedDocA._id.toString(), chunk_text: 'failed doc stale chunk', relevance_score: 0.93 },
          { document_id: '6b34b0000000000000008888', chunk_text: 'deleted doc stale chunk', relevance_score: 0.94 },
          { document_id: docB._id.toString(), chunk_text: 'forbidden user B chunk', relevance_score: 0.99 },
        ],
        total: 4,
        query: payload.query,
        search_type: payload.search_type,
      };
    };

    // A) 2,060 docs (>2,001 threshold) unfiltered search: omits allowed_document_ids, excludes failed, deleted, and User B
    const resAll = await fetch(`${baseUrl}/api/search?q=archive&type=hybrid`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const jsonAll = await resAll.json();
    assert.equal(resAll.status, 200);
    assert.equal(captured[0].owner_id, userA._id.toString());
    assert.equal(captured[0].allowed_document_ids, undefined, 'Unfiltered >2,000 search must prefer owner_id without 2k+ ID array');
    assert.deepEqual(
      jsonAll.data.results.map((r) => r.document_id),
      [latestDocA._id.toString()],
      'Express must strip failed, deleted, and foreign docs when scoping by owner_id'
    );
    assert.equal(jsonAll.data.total, 1);

    // B) Boundary check: exact 2,001 processed docs for User C + Search & Chat at 5,000 docs
    const userC = await User.create({
      name: 'Boundary User C',
      email: 'boundary.c@example.com',
      passwordHash: 'Password123!',
      role: 'user',
      isActive: true,
    });
    const docs2001 = Array.from({ length: 2001 }, (_, idx) => ({
      owner: userC._id,
      title: `C2001 Doc ${idx}`,
      originalFilename: `c2001_${idx}.pdf`,
      storedFilename: `c2001_${idx}.pdf`,
      filePath: `./uploads/c2001_${idx}.pdf`,
      fileType: idx % 2 === 0 ? 'pdf' : 'txt',
      category: idx < 500 ? 'Legal' : 'Other',
      status: 'processed',
    }));
    await Document.insertMany(docs2001);
    const tokenC = authService.generateTokens(userC._id.toString()).accessToken;

    const res2001 = await fetch(`${baseUrl}/api/search?q=boundary`, {
      headers: { Authorization: `Bearer ${tokenC}` },
    });
    assert.equal(res2001.status, 200);
    assert.equal(capturedSearch[capturedSearch.length - 1].owner_id, userC._id.toString());
    assert.equal(capturedSearch[capturedSearch.length - 1].allowed_document_ids, undefined);

    // Expand User A to 5,000 total docs (adding 2,940 more, including a failed doc) and test unfiltered & filtered Search + Chat
    const extraTo5000 = Array.from({ length: 2940 }, (_, idx) => ({
      owner: userA._id,
      title: `Bulk5k Doc ${idx}`,
      originalFilename: `bulk5k_${idx}.pdf`,
      storedFilename: `bulk5k_${idx}.pdf`,
      filePath: `./uploads/bulk5k_${idx}.pdf`,
      fileType: 'pdf',
      category: idx < 100 ? 'Legal' : 'Financial',
      status: 'processed',
    }));
    await Document.insertMany(extraTo5000);

    // Unfiltered search at 5,000 docs -> owner_id only, no 422, excludes failed/deleted/B
    const res5k = await fetch(`${baseUrl}/api/search?q=archive`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const json5k = await res5k.json();
    assert.equal(res5k.status, 200);
    assert.equal(capturedSearch[capturedSearch.length - 1].owner_id, userA._id.toString());
    assert.equal(capturedSearch[capturedSearch.length - 1].allowed_document_ids, undefined);
    assert.deepEqual(json5k.data.results.map((r) => r.document_id), [latestDocA._id.toString()]);

    // Filtered subset at 5,000 docs (Legal -> 100 docs <= 20k) scopes allowed_document_ids cleanly
    const res5kFiltered = await fetch(`${baseUrl}/api/search?q=archive&category=Legal`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(res5kFiltered.status, 200);
    assert.equal(capturedSearch[capturedSearch.length - 1].allowed_document_ids.length, 100);

    // Filtered subset > 2,000 matching Financial docs at 5,000 total
    const resFiltered2kPlus = await fetch(`${baseUrl}/api/search?q=archive&category=Financial`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(resFiltered2kPlus.status, 200);
    assert.ok(capturedSearch[capturedSearch.length - 1].allowed_document_ids.length > 2000);
    assert.ok(!capturedSearch[capturedSearch.length - 1].allowed_document_ids.includes(docB._id.toString()));
    assert.ok(!capturedSearch[capturedSearch.length - 1].allowed_document_ids.includes(failedDocA._id.toString()));

    // Missing/invalid owner_id MUST fail closed cleanly without touching Mongo or AI
    for (const badOwner of [null, undefined, '', 'not-an-objectid']) {
      await assert.rejects(
        () => searchService.search(badOwner, 'user', { q: 'test' }),
        (err) => err.statusCode === 400 && err.errorCode === 'INVALID_OWNER_ID'
      );
      await assert.rejects(
        () => chatService.sendMessage(new mongoose.Types.ObjectId().toString(), badOwner, 'user', 'Hello'),
        (err) => err.statusCode === 400 && err.errorCode === 'INVALID_OWNER_ID'
      );
    }

    // Chat at 5,000 docs keeps bounded catalog, omits >2k allowed_document_ids, and filters citations cleanly
    const sess5k = await ChatSession.create({ user: userA._id, title: '5k Chat' });
    aiServiceClient.chat = async (payload) => {
      capturedChat.push(payload);
      return {
        success: true,
        answer: 'Ok [Source 1].',
        sources: [
          { document_id: latestDocA._id.toString(), document_title: 'Doc', page_number: 1, chunk_text: 'x', relevance_score: 0.9 },
          { document_id: failedDocA._id.toString(), document_title: 'Failed', page_number: 1, chunk_text: 'x', relevance_score: 0.9 },
          { document_id: '6b34b0000000000000008888', document_title: 'Deleted', page_number: 1, chunk_text: 'x', relevance_score: 0.9 },
          { document_id: docB._id.toString(), document_title: 'Foreign', page_number: 1, chunk_text: 'x', relevance_score: 0.9 },
        ],
        has_sufficient_context: true,
        response_time_ms: 8,
      };
    };
    const chat5kRes = await chatService.sendMessage(sess5k._id, userA._id, 'user', 'Question at 5k scale');
    assert.equal(capturedChat[0].owner_id, userA._id.toString());
    assert.equal(capturedChat[0].allowed_document_ids, undefined);
    assert.equal(capturedChat[0].document_catalog.length, 2000);
    assert.deepEqual(chat5kRes.sources.map((s) => s.document_id), [latestDocA._id.toString()]);
  });

  await runCase('2. Chat >2,000 docs omits allowed_document_ids, bounds & prioritizes document_catalog, and scopes sources to owned non-failed docs', async () => {
    const sessionA = await ChatSession.create({ user: userA._id, title: 'Large Archive Chat' });
    const captured = [];
    aiServiceClient.chat = async (payload) => {
      captured.push(payload);
      return {
        success: true,
        answer: 'Found your ledger [Source 1].',
        sources: [
          { document_id: oldTargetDoc._id.toString(), document_title: 'Old Doc', page_number: 1, chunk_text: 'ledger', relevance_score: 0.9 },
          { document_id: docB._id.toString(), document_title: 'B Secret', page_number: 1, chunk_text: 'leak', relevance_score: 0.95 },
          { document_id: failedDocA._id.toString(), document_title: 'Failed', page_number: 1, chunk_text: 'stale', relevance_score: 0.85 },
        ],
        has_sufficient_context: true,
        response_time_ms: 12,
      };
    };

    const res = await fetch(`${baseUrl}/api/chat/sessions/${sessionA._id.toString()}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ question: 'Summarize my tax_ledger_2019 document' }),
    });
    const json = await res.json();
    assert.equal(res.status, 200);
    assert.equal(captured.length, 1);
    assert.equal(captured[0].owner_id, userA._id.toString());
    assert.equal(captured[0].allowed_document_ids, undefined, 'Unfiltered >2,000 chat must rely on owner_id');
    assert.equal(captured[0].document_catalog.length, 2000, 'Catalog must stay bounded <= 2,000');
    assert.ok(
      captured[0].document_catalog.some((item) => item.document_id === oldTargetDoc._id.toString()),
      'Prioritized catalog must keep older query-matching doc despite 2,000 item bound'
    );
    assert.ok(
      !captured[0].document_catalog.some((item) => item.document_id === failedDocA._id.toString() || item.document_id === docB._id.toString()),
      'Failed or foreign documents must stay excluded from catalog'
    );
    assert.deepEqual(
      json.data.sources.map((s) => s.document_id),
      [oldTargetDoc._id.toString()],
      'Returned chat citations must drop foreign and failed docs when using owner_id scoping'
    );
  });

  await runCase('3. Internal Axios bypasses HTTP_PROXY for internal AI URLs while external requests keep proxy behavior', async () => {
    assert.equal(shouldBypassProxyForTarget('http://127.0.0.1:8000/search'), true);
    assert.equal(shouldBypassProxyForTarget('http://localhost:8000/chat'), true);
    assert.equal(shouldBypassProxyForTarget('http://[::1]:8000/health'), true);
    assert.equal(shouldBypassProxyForTarget('http://ai-service:8000/process'), true);
    assert.equal(shouldBypassProxyForTarget('http://10.0.5.12:8000/search'), true);
    assert.equal(shouldBypassProxyForTarget('http://172.16.4.10:8000/search'), true);
    assert.equal(shouldBypassProxyForTarget('http://192.168.1.50:8000/search'), true);
    assert.equal(
      shouldBypassProxyForTarget('http://internal-ai-svc.corp.example:8000/chat', 'http://internal-ai-svc.corp.example:8000'),
      true,
      'Configured AI_SERVICE_URL host must bypass proxy'
    );
    assert.equal(shouldBypassProxyForTarget('https://api.external-vendor.com/v1/email', 'http://127.0.0.1:8000'), false);

    let targetHits = 0;
    let proxyHits = 0;
    const targetServer = http.createServer((req, res) => {
      targetHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'healthy', proxyHits, targetHits }));
    });
    const proxyServer = http.createServer((req, res) => {
      proxyHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ viaProxy: true, url: req.url }));
    });

    await new Promise((r) => targetServer.listen(0, '127.0.0.1', r));
    await new Promise((r) => proxyServer.listen(0, '127.0.0.1', r));

    const prevEnv = {
      HTTP_PROXY: process.env.HTTP_PROXY,
      http_proxy: process.env.http_proxy,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      https_proxy: process.env.https_proxy,
      NO_PROXY: process.env.NO_PROXY,
      no_proxy: process.env.no_proxy,
    };

    try {
      const proxyUrl = `http://127.0.0.1:${proxyServer.address().port}`;
      process.env.HTTP_PROXY = proxyUrl;
      process.env.http_proxy = proxyUrl;
      process.env.HTTPS_PROXY = proxyUrl;
      process.env.https_proxy = proxyUrl;
      delete process.env.NO_PROXY;
      delete process.env.no_proxy;

      aiServiceClient.client.defaults.baseURL = `http://127.0.0.1:${targetServer.address().port}`;
      const healthRes = await aiServiceClient.health();
      assert.equal(healthRes.status, 'healthy');
      assert.equal(targetHits, 1);
      assert.equal(proxyHits, 0, 'Internal loopback aiServiceClient call must bypass HTTP_PROXY');

      // Non-internal external host on plain Axios still uses HTTP_PROXY normally
      const extClient = serverAxios.create();
      const extRes = await extClient.get('http://external-webhook.example.com/hook');
      assert.equal(extRes.data.viaProxy, true);
      assert.equal(proxyHits, 1, 'External HTTP requests must preserve normal HTTP_PROXY behavior');
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      aiServiceClient.client.defaults.baseURL = origBaseUrl;
      await new Promise((r) => targetServer.close(r));
      await new Promise((r) => proxyServer.close(r));
    }
  });

  await runCase('4. POST /api/documents/:id/reprocess validates ObjectId params with 400 VALIDATION_ERROR and allows valid IDs', async () => {
    const badRes = await fetch(`${baseUrl}/api/documents/not-a-valid-objectid/reprocess`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const badJson = await badRes.json();
    assert.equal(badRes.status, 400);
    assert.equal(badJson.errorCode, 'VALIDATION_ERROR');

    const missingRes = await fetch(`${baseUrl}/api/documents/6b34b0000000000000009999/reprocess`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const missingJson = await missingRes.json();
    assert.equal(missingRes.status, 404);
    assert.equal(missingJson.message, 'Document not found');

    const validRes = await fetch(`${baseUrl}/api/documents/${failedDocA._id.toString()}/reprocess`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(validRes.status, 200);
  });
} finally {
  aiServiceClient.search = origSearch;
  aiServiceClient.chat = origChat;
  aiServiceClient.client.defaults.baseURL = origBaseUrl;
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

console.log('='.repeat(70));
console.log(`FINAL AUDIT P0 HARDENING (NODE): ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('='.repeat(70));
if (failed > 0) process.exit(1);
