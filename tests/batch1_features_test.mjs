/**
 * Batch 1 Core Intelligence & Usability Features Regression Suite
 * Covers:
 * 1. Scoped AI Chat (documentIds persistence, PATCH scope update, strict owner/workspace enforcement, unscoped fallback)
 * 2. Persisted Document Summaries & Key Takeaways (GET cache, POST cache hit, force regenerate, 503 cache preservation, reprocess invalidation, auth/workspace guards)
 * 3. Chat Session Rename (PATCH /chat/sessions/:id validation, persistence, owner/workspace isolation)
 * 4. Frontend Markdown Export, Filename Slugification & Clipboard Fallback (chatExport.js)
 * 5. Clickable Clarification Chips, URL Scope Params & Vite SSR Smoke (ChatPage.jsx, DocumentDetailPage.jsx, DocumentsPage.jsx)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_batch1_test_'));
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'batch1_test_access_secret_key_0001';
process.env.JWT_REFRESH_SECRET = 'batch1_test_refresh_secret_key_0002';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.AI_SERVICE_API_KEY = 'batch1_test_internal_ai_key';
process.env.QUEUE_DRIVER = 'inline';

const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const mongod = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongod.getUri();

let summarizeCalls = 0;
let summarizeMode = 'ok';
let summarizeVersion = 1;
const capturedChatPayloads = [];

const aiStubServer = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const ch of req) chunks.push(ch);
  const raw = Buffer.concat(chunks).toString('utf8');
  const body = raw ? JSON.parse(raw) : {};

  if (req.url === '/chat/summarize') {
    summarizeCalls += 1;
    if (summarizeMode === 'fail503') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, summary: '', key_points: [], error: 'Upstream LLM busy' }));
      return;
    }
    const ver = summarizeVersion;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      summary: `Persisted summary v${ver} for ${body.title || body.document_id}`,
      key_points: [`Point A v${ver}`, `Point B v${ver}`],
      model: 'gemini-2.0-flash',
      provider: 'gemini',
    }));
    return;
  }

  if (req.url === '/chat') {
    capturedChatPayloads.push(body);
    const firstAllowed = Array.isArray(body.allowed_document_ids) ? body.allowed_document_ids[0] : null;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      answer: `Scoped answer using ${body.allowed_document_ids?.length || 0} document(s) [Source 1].`,
      sources: firstAllowed
        ? [{
            document_id: firstAllowed,
            document_title: 'Stub Scoped Doc',
            page_number: 1,
            chunk_text: 'Verified snippet inside scoped doc.',
            relevance_score: 0.91,
          }]
        : [],
      has_sufficient_context: Boolean(firstAllowed),
      needs_clarification: false,
      clarification_candidates: [],
      pending_clarification: null,
      response_time_ms: 12,
    }));
    return;
  }

  if (req.url === '/process') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      extracted_text: 'Updated text after document reprocessing.',
      page_count: 1,
      chunk_count: 1,
      is_ocr: false,
      metadata: { extracted_title: 'Reprocessed Title', word_count: 5 },
      predicted_category: 'Technical',
      classification_confidence: 0.9,
      embedding_model: 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
      embedding_dimensions: 384,
      index_version: 'paraphrase_multilingual_minilm_l12_v2_384',
      indexed_collection: 'docuwise_chunks__paraphrase_multilingual_minilm_l12_v2_384',
    }));
    return;
  }

  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => aiStubServer.listen(0, '127.0.0.1', resolve));
process.env.AI_SERVICE_URL = `http://127.0.0.1:${aiStubServer.address().port}`;

const express = (await import('../server/node_modules/express/index.js')).default;
const routes = (await import('../server/src/routes/index.js')).default;
const { errorMiddleware } = await import('../server/src/middleware/errorMiddleware.js');
const { executeDocumentIngestion } = await import('../server/src/services/documentIngestionProcessor.js');
const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const ChatSession = (await import('../server/src/models/ChatSession.js')).default;
const ChatMessage = (await import('../server/src/models/ChatMessage.js')).default;

let appServer;
let baseUrl;
let vite;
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

const api = async (pathname, { method = 'GET', token = null, body = null, headers = {} } = {}) => {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (body !== null) reqHeaders['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}/api${pathname}`, {
    method,
    headers: reqHeaders,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
};

try {
  await mongoose.connect(process.env.MONGODB_URI);
  const app = express();
  app.use(express.json());
  app.use('/api', routes);
  app.use(errorMiddleware);

  await new Promise((resolve) => {
    appServer = app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${appServer.address().port}`;
      resolve();
    });
  });

  // Register User A & User B with isolated personal workspaces
  const regA = await api('/auth/register', {
    method: 'POST',
    body: { name: 'User Alpha', email: 'alpha.b1@example.com', password: 'Password123!' },
  });
  const regB = await api('/auth/register', {
    method: 'POST',
    body: { name: 'User Beta', email: 'beta.b1@example.com', password: 'Password123!' },
  });
  assert.equal(regA.status, 201);
  assert.equal(regB.status, 201);
  const tokenA = regA.data.data.accessToken;
  const tokenB = regB.data.data.accessToken;
  const userAId = regA.data.data.user.id || regA.data.data.user._id;
  const userBId = regB.data.data.user.id || regB.data.data.user._id;

  const wsA = (await api('/workspaces/current', { token: tokenA })).data.data.workspace._id;
  const wsB = (await api('/workspaces/current', { token: tokenB })).data.data.workspace._id;

  const fileA1 = path.join(tempUploadRoot, 'alpha1.txt');
  const fileA2 = path.join(tempUploadRoot, 'alpha2.txt');
  const fileB1 = path.join(tempUploadRoot, 'beta1.txt');
  fs.writeFileSync(fileA1, 'Alpha first document text');
  fs.writeFileSync(fileA2, 'Alpha second document text');
  fs.writeFileSync(fileB1, 'Beta secret document text');

  const docA1 = await Document.create({
    owner: userAId,
    workspace: wsA,
    title: 'Alpha Contract',
    originalFilename: 'alpha1.txt',
    storedFilename: 'alpha1.txt',
    fileType: 'txt',
    mimeType: 'text/plain',
    fileSize: 25,
    filePath: fileA1,
    status: 'processed',
    aiStatus: 'completed',
    extractedText: 'Alpha contract confidentiality terms and SLA targets.',
  });
  const docA2 = await Document.create({
    owner: userAId,
    workspace: wsA,
    title: 'Alpha Budget',
    originalFilename: 'alpha2.txt',
    storedFilename: 'alpha2.txt',
    fileType: 'txt',
    mimeType: 'text/plain',
    fileSize: 26,
    filePath: fileA2,
    status: 'processed',
    aiStatus: 'completed',
    extractedText: 'Alpha FY26 budget figures and Q4 allocation.',
  });
  const docB1 = await Document.create({
    owner: userBId,
    workspace: wsB,
    title: 'Beta Secret',
    originalFilename: 'beta1.txt',
    storedFilename: 'beta1.txt',
    fileType: 'txt',
    mimeType: 'text/plain',
    fileSize: 25,
    filePath: fileB1,
    status: 'processed',
    aiStatus: 'completed',
    extractedText: 'Beta confidential roadmap.',
  });

  await runCase('1. Persisted summary lifecycle: GET empty -> POST generate & cache hit -> POST force regenerate -> 503 preserves cache -> reprocess invalidates', async () => {
    summarizeCalls = 0;
    summarizeMode = 'ok';
    summarizeVersion = 1;

    // Initial GET does not call AI
    const emptyGet = await api(`/documents/${docA1._id}/summary`, { token: tokenA });
    assert.equal(emptyGet.status, 200);
    assert.equal(emptyGet.data.data.exists, false);
    assert.equal(emptyGet.data.data.cached, false);
    assert.equal(emptyGet.data.data.summary, null);
    assert.equal(summarizeCalls, 0);

    // First POST generates & persists summary + keyPoints + model metadata
    const firstGen = await api(`/documents/${docA1._id}/summarize`, { method: 'POST', token: tokenA, body: {} });
    assert.equal(firstGen.status, 200);
    assert.equal(firstGen.data.data.cached, false);
    assert.ok(firstGen.data.data.summary.includes('Persisted summary v1'));
    assert.deepEqual(firstGen.data.data.key_points, ['Point A v1', 'Point B v1']);
    assert.equal(firstGen.data.data.model, 'gemini-2.0-flash');
    assert.equal(firstGen.data.data.provider, 'gemini');
    assert.ok(firstGen.data.data.generatedAt);
    assert.equal(summarizeCalls, 1);

    // Second GET & non-forced POST reuse cache without calling AI
    const cachedGet = await api(`/documents/${docA1._id}/summary`, { token: tokenA });
    assert.equal(cachedGet.status, 200);
    assert.equal(cachedGet.data.data.exists, true);
    assert.equal(cachedGet.data.data.cached, true);
    assert.ok(cachedGet.data.data.summary.includes('Persisted summary v1'));
    assert.equal(summarizeCalls, 1);

    const cachedPost = await api(`/documents/${docA1._id}/summarize`, { method: 'POST', token: tokenA, body: {} });
    assert.equal(cachedPost.status, 200);
    assert.equal(cachedPost.data.data.cached, true);
    assert.equal(summarizeCalls, 1);

    // Failed force-regenerate preserves cached v1 summary cleanly
    summarizeMode = 'fail503';
    const failRegen = await api(`/documents/${docA1._id}/summarize`, {
      method: 'POST',
      token: tokenA,
      body: { force: true },
    });
    assert.ok(failRegen.status >= 500);
    assert.equal(summarizeCalls, 2);

    const afterFailGet = await api(`/documents/${docA1._id}/summary`, { token: tokenA });
    assert.equal(afterFailGet.data.data.exists, true);
    assert.ok(afterFailGet.data.data.summary.includes('Persisted summary v1'), 'Failed regen must keep previous summary');

    // Successful force-regenerate overwrites summary with v2
    summarizeMode = 'ok';
    summarizeVersion = 2;
    const regen = await api(`/documents/${docA1._id}/summarize`, {
      method: 'POST',
      token: tokenA,
      body: { force: true },
    });
    assert.equal(regen.status, 200);
    assert.equal(regen.data.data.cached, false);
    assert.ok(regen.data.data.summary.includes('Persisted summary v2'));
    assert.deepEqual(regen.data.data.key_points, ['Point A v2', 'Point B v2']);

    // Cross-user and foreign-workspace authorization checks
    const userBGet = await api(`/documents/${docA1._id}/summary`, { token: tokenB });
    assert.equal(userBGet.status, 404);
    const userBPost = await api(`/documents/${docA1._id}/summarize`, { method: 'POST', token: tokenB, body: {} });
    assert.equal(userBPost.status, 404);
    const wrongWsGet = await api(`/documents/${docA1._id}/summary`, {
      token: tokenA,
      headers: { 'X-Workspace-Id': wsB },
    });
    assert.equal(wrongWsGet.status, 403);

    // Reprocessing invalidates stale summary
    await executeDocumentIngestion({
      documentId: docA1._id.toString(),
      ownerId: userAId,
      workspaceId: wsA,
      isReprocess: true,
    });
    const afterReprocess = await api(`/documents/${docA1._id}/summary`, { token: tokenA });
    assert.equal(afterReprocess.status, 200);
    assert.equal(afterReprocess.data.data.exists, false);
    assert.equal(afterReprocess.data.data.summary, null);
  });

  await runCase('2. Scoped AI chat + session rename (creation, PATCH update, fallback, cross-user/workspace defense)', async () => {
    capturedChatPayloads.length = 0;

    // Creating a scoped session with a foreign doc MUST fail 404
    const badCreate = await api('/chat/sessions', {
      method: 'POST',
      token: tokenA,
      body: { title: 'Probe Foreign', documentIds: [docB1._id.toString()] },
    });
    assert.equal(badCreate.status, 404);

    // Creating a scoped session with owned docA1 succeeds and stores scopedDocuments
    const scopedCreate = await api('/chat/sessions', {
      method: 'POST',
      token: tokenA,
      body: { title: '  Alpha Contract Review  ', documentIds: [docA1._id.toString()] },
    });
    assert.equal(scopedCreate.status, 201);
    const sessionId = scopedCreate.data.data._id;
    assert.equal(scopedCreate.data.data.scopedDocuments.length, 1);
    assert.equal(scopedCreate.data.data.scopedDocuments[0]._id, docA1._id.toString());

    // Omitting documentIds on sendMessage inherits session scopedDocuments
    const turn1 = await api(`/chat/sessions/${sessionId}/messages`, {
      method: 'POST',
      token: tokenA,
      body: { question: 'What are the SLA targets?' },
    });
    assert.equal(turn1.status, 200);
    assert.equal(capturedChatPayloads.length, 1);
    assert.deepEqual(capturedChatPayloads[0].allowed_document_ids, [docA1._id.toString()]);

    // Updating scope via PATCH /chat/sessions/:id rejects foreign doc IDs (404) & blank titles (400)
    const badPatchForeign = await api(`/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      token: tokenA,
      body: { documentIds: [docA1._id.toString(), docB1._id.toString()] },
    });
    assert.equal(badPatchForeign.status, 404);

    const badPatchBlankTitle = await api(`/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      token: tokenA,
      body: { title: '   ' },
    });
    assert.equal(badPatchBlankTitle.status, 400);

    const userBPatch = await api(`/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      token: tokenB,
      body: { title: 'Hijacked' },
    });
    assert.equal(userBPatch.status, 404);

    // Valid rename + multi-doc scope update
    const goodPatch = await api(`/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      token: tokenA,
      body: { title: 'FY26 Alpha Combined', documentIds: [docA1._id.toString(), docA2._id.toString()] },
    });
    assert.equal(goodPatch.status, 200);
    assert.equal(goodPatch.data.data.title, 'FY26 Alpha Combined');
    assert.equal(goodPatch.data.data.scopedDocuments.length, 2);

    // Clearing scope (empty array) restores all owned workspace docs
    const clearPatch = await api(`/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      token: tokenA,
      body: { documentIds: [] },
    });
    assert.equal(clearPatch.status, 200);
    assert.equal(clearPatch.data.data.scopedDocuments.length, 0);

    const turn2 = await api(`/chat/sessions/${sessionId}/messages`, {
      method: 'POST',
      token: tokenA,
      body: { question: 'Show budget too', documentIds: [] },
    });
    assert.equal(turn2.status, 200);
    assert.equal(capturedChatPayloads[1].allowed_document_ids.length, 2);
  });

  // Load Vite SSR for frontend utilities & page components
  const viteMod = await import(pathToFileURL(path.resolve('client/node_modules/vite/dist/node/index.js')).href);
  const reactMod = await import(pathToFileURL(path.resolve('client/node_modules/react/index.js')).href);
  const reactDomServer = await import(pathToFileURL(path.resolve('client/node_modules/react-dom/server.js')).href);
  const routerMod = await import(pathToFileURL(path.resolve('client/node_modules/react-router-dom/dist/index.js')).href);

  vite = await viteMod.createServer({
    root: path.resolve('client'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  await runCase('3. Frontend Markdown export, filename builder & clipboard fallback handling', async () => {
    const exportMod = await vite.ssrLoadModule('/src/utils/chatExport.js');
    const {
      buildChatExportFilename,
      formatChatSessionMarkdown,
      copyTextToClipboard,
      extractClarificationChips,
      parseScopedDocumentParams,
    } = exportMod;

    const fname = buildChatExportFilename('FY26 Budget / SLA Review!!', new Date('2026-12-30T10:00:00Z'));
    assert.equal(fname, 'fy26-budget-sla-review-2026-12-30.md');
    const fallbackFname = buildChatExportFilename('   ???   ', new Date('2026-12-30T10:00:00Z'));
    assert.equal(fallbackFname, 'docuwise-chat-2026-12-30.md');

    assert.equal(formatChatSessionMarkdown({ title: 'Empty' }, []), '');

    const md = formatChatSessionMarkdown(
      {
        title: 'SLA Analysis',
        scopedDocuments: [{ _id: '1', title: 'Alpha Contract' }],
      },
      [
        { role: 'user', content: 'What is uptime?', createdAt: '2026-12-30T10:00:00Z' },
        {
          role: 'assistant',
          content: 'Uptime guarantee is **99.9%** [Source 1].',
          createdAt: '2026-12-30T10:01:00Z',
          metadata: { has_sufficient_context: true },
          sources: [{ document_title: 'Alpha Contract', page_number: 2, chunk_text: 'Service uptime 99.9% monthly.' }],
        },
      ],
      { timeZone: 'UTC', locale: 'en-US' }
    );
    assert.ok(md.includes('# SLA Analysis'));
    assert.ok(md.includes('**Document Scope:** Alpha Contract'));
    assert.ok(md.includes('## You'));
    assert.ok(md.includes('## DocuWise AI'));
    assert.ok(md.includes('### Cited Sources'));
    assert.ok(md.includes('1. [Source 1] **Alpha Contract** (p. 2) — "Service uptime 99.9% monthly."'));

    const okClip = await copyTextToClipboard('Copied answer', {
      clipboard: { writeText: async () => {} },
    });
    assert.deepEqual(okClip, { ok: true, method: 'clipboard' });

    const fallbackClip = await copyTextToClipboard('Fallback answer', {
      clipboard: { writeText: async () => { throw new Error('Permission denied'); } },
      legacyCopy: () => true,
    });
    assert.deepEqual(fallbackClip, { ok: true, method: 'execCommand' });

    const blockedClip = await copyTextToClipboard('Blocked answer', {
      clipboard: { writeText: async () => { throw new Error('Permission denied'); } },
      legacyCopy: () => false,
    });
    assert.equal(blockedClip.ok, false);
    assert.ok(blockedClip.error);
  });

  await runCase('4. Clarification chip parser, scoped URL params & SSR render of updated UI pages', async () => {
    const exportMod = await vite.ssrLoadModule('/src/utils/chatExport.js');
    const chatPageMod = await vite.ssrLoadModule('/src/pages/ChatPage.jsx');
    const detailPageMod = await vite.ssrLoadModule('/src/pages/DocumentDetailPage.jsx');
    const docsPageMod = await vite.ssrLoadModule('/src/pages/DocumentsPage.jsx');

    const { extractClarificationChips, parseScopedDocumentParams } = exportMod;

    // Clarification chips only trigger on assistant messages with needs_clarification=true
    const normalCited = extractClarificationChips({
      role: 'assistant',
      content: 'Value is 42 [Source 1].',
      metadata: { has_sufficient_context: true, needs_clarification: false },
      sources: [{ document_title: 'Alpha', page_number: 1 }],
    });
    assert.equal(normalCited.length, 0);

    const singleCand = extractClarificationChips({
      role: 'assistant',
      content: 'Did you mean Nilay Ranjan?',
      metadata: { needs_clarification: true, clarification_candidates: ['Nilay Ranjan'] },
    });
    assert.deepEqual(
      singleCand.map((c) => c.prompt),
      ['Yes', 'No']
    );

    const multiCand = extractClarificationChips({
      role: 'assistant',
      content: 'Choose document candidate:',
      metadata: { needs_clarification: true, clarification_candidates: ['Alpha Contract', 'Alpha Budget'] },
    });
    assert.deepEqual(
      multiCand.map((c) => c.prompt),
      ['Alpha Contract', 'Alpha Budget']
    );

    const params = new URLSearchParams(`doc=${docA1._id}&docs=${docA2._id},bad_id,${docA1._id}`);
    assert.deepEqual(parseScopedDocumentParams(params), [docA1._id.toString(), docA2._id.toString()]);

    const React = reactMod.default;
    const { MemoryRouter } = routerMod;
    const chatHtml = reactDomServer.renderToStaticMarkup(
      React.createElement(MemoryRouter, { initialEntries: ['/chat'] }, React.createElement(chatPageMod.default))
    );
    assert.ok(chatHtml.includes('New chat') && chatHtml.includes('Select chat session'));

    const detailHtml = reactDomServer.renderToStaticMarkup(
      React.createElement(MemoryRouter, { initialEntries: [`/documents/${docA1._id}`] }, React.createElement(detailPageMod.default))
    );
    assert.ok(detailHtml.length > 0);

    const docsHtml = reactDomServer.renderToStaticMarkup(
      React.createElement(MemoryRouter, { initialEntries: ['/documents'] }, React.createElement(docsPageMod.default))
    );
    assert.ok(docsHtml.includes('Documents'));
  });
} finally {
  if (vite) await vite.close();
  if (appServer) await new Promise((resolve) => appServer.close(resolve));
  await new Promise((resolve) => aiStubServer.close(resolve));
  await mongoose.disconnect();
  await mongod.stop();
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
}

console.log(`\nBatch 1 Regression Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
