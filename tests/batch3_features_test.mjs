/**
 * Batch 3 Regression Suite: Expanded File Formats, Duplicate Detection, Upload Stages,
 * Workspace Storage Visibility, Redesigned Dashboard & Global Quick Search (Ctrl/Cmd+K).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_batch3_test_'));
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'batch3_test_access_secret_key_0001';
process.env.JWT_REFRESH_SECRET = 'batch3_test_refresh_secret_key_002';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.AI_SERVICE_API_KEY = 'batch3_test_internal_ai_key';
process.env.QUEUE_DRIVER = 'inline';

const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const mongod = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongod.getUri();

// Build a minimal valid ZIP buffer for OOXML signature tests (.xlsx / .pptx / .docx / macro reject)
function buildMinimalZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawData = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const compData = zlib.deflateRawSync(rawData);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(compData.length, 18);
    local.writeUInt32LE(rawData.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    localParts.push(local, compData);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(compData.length, 20);
    cd.writeUInt32LE(rawData.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    cdParts.push(cd);

    offset += local.length + compData.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

let aiMode = 'ok';
let liveStage = null;
const processedRequests = [];

const aiStubServer = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const ch of req) chunks.push(ch);
  const raw = Buffer.concat(chunks).toString('utf8');
  const body = raw ? JSON.parse(raw) : {};

  if (req.url?.startsWith('/process/stage/')) {
    const docId = req.url.split('/').pop();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ document_id: docId, stage: liveStage }));
    return;
  }

  if (req.url === '/process' && req.method === 'POST') {
    processedRequests.push(body);
    if (aiMode === 'fail') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: false,
        document_id: body.document_id,
        error: 'Simulated parser failure',
      }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      document_id: body.document_id,
      extracted_text: `Extracted content for ${body.original_filename} (${body.file_type})`,
      page_count: body.file_type === 'pptx' ? 3 : 1,
      chunk_count: 2,
      is_ocr: false,
      metadata: { extracted_title: body.original_filename, word_count: 8 },
      predicted_category: 'Technical',
      classification_confidence: 0.92,
      embedding_model: 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
      embedding_dimensions: 384,
      index_version: 'paraphrase_multilingual_minilm_l12_v2_384',
      indexed_collection: 'docuwise_chunks__paraphrase_multilingual_minilm_l12_v2_384',
    }));
    return;
  }

  if (req.url?.startsWith('/process/') && req.method === 'DELETE') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, deleted: true }));
    return;
  }

  if (req.url === '/search') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      results: (body.allowed_document_ids || []).map((id) => ({
        document_id: id,
        document_title: `Matched ${id.slice(-4)}`,
        page_number: 2,
        chunk_text: 'Slide 2 budget breakdown',
        relevance_score: 0.89,
        file_type: 'pptx',
      })),
      total: (body.allowed_document_ids || []).length,
      search_type: body.search_type || 'hybrid',
      search_time_ms: 5,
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
const Document = (await import('../server/src/models/Document.js')).default;
const ingestionTracker = (await import('../server/src/utils/ingestionTracker.js')).default;

await mongoose.connect(process.env.MONGODB_URI);

const app = express();
app.use(express.json());
app.use('/api', routes);
app.use(errorMiddleware);

const server = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const baseUrl = `http://127.0.0.1:${server.address().port}/api`;

const apiReq = async (method, urlPath, token, body = undefined) => {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
};

const uploadFile = async (token, filename, mimeType, bytes) => {
  const form = new FormData();
  form.append('document', new Blob([bytes], { type: mimeType }), filename);
  const res = await fetch(`${baseUrl}/documents`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
};

const waitUntil = async (fn, timeoutMs = 4000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('Timed out waiting for async condition');
};

let vite;

try {
  // Register 2 isolated workspace users
  const regA = await apiReq('POST', '/auth/register', null, {
    name: 'Alpha B3',
    email: 'alpha-b3@example.com',
    password: 'Password123!',
  });
  assert.equal(regA.status, 201);
  const tokenA = regA.json.data.accessToken;

  const regB = await apiReq('POST', '/auth/register', null, {
    name: 'Beta B3',
    email: 'beta-b3@example.com',
    password: 'Password123!',
  });
  assert.equal(regB.status, 201);
  const tokenB = regB.json.data.accessToken;

  // Empty workspace stats & storage check
  const emptyStats = await apiReq('GET', '/documents/stats', tokenA);
  assert.equal(emptyStats.status, 200);
  assert.equal(emptyStats.json.data.total, 0);
  assert.equal(emptyStats.json.data.storage.totalBytes, 0);
  assert.equal(emptyStats.json.data.storage.documentCount, 0);
  assert.equal(emptyStats.json.data.recentTrend.length, 14);

  // ---------------------------------------------------------------------------
  // 1. Expanded File Format Validation + Security Guards
  // ---------------------------------------------------------------------------
  const mdBytes = Buffer.from('# Architecture Notes\n\n- Zero macros\n\n```js\nconsole.log(1);\n```\n');
  const csvBytes = Buffer.from('Name,Department,Budget\nAlice,Engineering,12000\nBob,Finance,9500\n');
  const xlsxZip = buildMinimalZip([
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: 'xl/workbook.xml', data: '<workbook/>' },
  ]);
  const pptxZip = buildMinimalZip([
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: 'ppt/presentation.xml', data: '<presentation/>' },
  ]);

  // Legacy .ppt explicitly rejected
  const pptRes = await uploadFile(tokenA, 'legacy_deck.ppt', 'application/vnd.ms-powerpoint', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00]));
  assert.equal(pptRes.status, 400);
  assert.equal(pptRes.json.errorCode, 'LEGACY_FORMAT_UNSUPPORTED');

  // Spoofed extension / NUL bytes in CSV or macro-enabled ZIP rejected
  const spoofCsv = await uploadFile(tokenA, 'evil.csv', 'text/csv', Buffer.from('bad\x00binary'));
  assert.equal(spoofCsv.status, 400);

  const macroXlsx = buildMinimalZip([
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: 'xl/workbook.xml', data: '<workbook/>' },
    { name: 'xl/vbaProject.bin', data: 'macro-bytes' },
  ]);
  const macroRes = await uploadFile(
    tokenA,
    'macro.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    macroXlsx
  );
  assert.equal(macroRes.status, 400);
  assert.equal(macroRes.json.errorCode, 'UNSAFE_ARCHIVE_ENTRY');

  // Valid uploads for MD, CSV (Windows text/plain MIME quirk), XLSX, PPTX
  const upMd = await uploadFile(tokenA, 'notes.md', 'text/plain', mdBytes);
  assert.equal(upMd.status, 201);
  assert.equal(upMd.json.data.fileType, 'md');
  assert.ok(upMd.json.data.contentHash && upMd.json.data.contentHash.length === 64);

  const upCsv = await uploadFile(tokenA, 'budget.csv', 'application/vnd.ms-excel', csvBytes);
  assert.equal(upCsv.status, 201);
  assert.equal(upCsv.json.data.fileType, 'csv');

  const upXlsx = await uploadFile(
    tokenA,
    'sheet.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    xlsxZip
  );
  assert.equal(upXlsx.status, 201);
  assert.equal(upXlsx.json.data.fileType, 'xlsx');

  const upPptx = await uploadFile(
    tokenA,
    'slides.pptx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    pptxZip
  );
  assert.equal(upPptx.status, 201);
  assert.equal(upPptx.json.data.fileType, 'pptx');

  // Wait for inline ingestion completion
  await waitUntil(async () => {
    const d = await Document.findById(upPptx.json.data._id).lean();
    return d && (d.status === 'processed' || d.status === 'completed');
  });

  // Check fileType filter across newly added formats
  const mdFilterRes = await apiReq('GET', '/documents?fileType=md', tokenA);
  assert.equal(mdFilterRes.status, 200);
  assert.equal(mdFilterRes.json.data.length, 1);

  // ---------------------------------------------------------------------------
  // 2. Duplicate Upload Detection (Same Workspace, Different Workspace, Concurrent)
  // ---------------------------------------------------------------------------
  const filesBeforeDup = fs.readdirSync(tempUploadRoot).length;
  const dupRes = await uploadFile(tokenA, 'notes_copy.md', 'text/markdown', mdBytes);
  assert.equal(dupRes.status, 409);
  assert.equal(dupRes.json.errorCode, 'DUPLICATE_DOCUMENT');
  assert.equal(String(dupRes.json.data.existingDocument._id), String(upMd.json.data._id));
  assert.equal(fs.readdirSync(tempUploadRoot).length, filesBeforeDup, 'Duplicate upload must leave zero orphan disk files');

  // Different workspace (User B) can upload the exact same bytes safely
  const userBUpMd = await uploadFile(tokenB, 'notes_beta.md', 'text/markdown', mdBytes);
  assert.equal(userBUpMd.status, 201);
  assert.notEqual(String(userBUpMd.json.data._id), String(upMd.json.data._id));

  // Concurrent duplicate upload race (one 201, one 409 DUPLICATE_DOCUMENT)
  const raceBytes = Buffer.from('# Concurrent Upload Test\nUnique payload for atomic index check.');
  const [race1, race2] = await Promise.all([
    uploadFile(tokenA, 'race1.md', 'text/markdown', raceBytes),
    uploadFile(tokenA, 'race2.md', 'text/markdown', raceBytes),
  ]);
  const raceStatuses = [race1.status, race2.status].sort((a, b) => a - b);
  assert.deepEqual(raceStatuses, [201, 409], `Expected [201, 409], got ${JSON.stringify(raceStatuses)}`);
  const raceWinner = race1.status === 201 ? race1.json.data : race2.json.data;

  // Delete winner -> re-uploading same bytes now succeeds cleanly
  await waitUntil(async () => ingestionTracker.getActiveCount(regA.json.data.user._id) === 0);
  const delRace = await apiReq('DELETE', `/documents/${raceWinner._id}`, tokenA);
  assert.equal(delRace.status, 200);
  const reUpRace = await uploadFile(tokenA, 'race_reupload.md', 'text/markdown', raceBytes);
  assert.equal(reUpRace.status, 201);

  // ---------------------------------------------------------------------------
  // 3. Upload Processing Stages & Idempotent Retry
  // ---------------------------------------------------------------------------
  const docId = upPptx.json.data._id;
  await Document.updateOne({ _id: docId }, { $set: { status: 'processing', processingStage: 'extracting' } });
  liveStage = 'embedding';
  const liveStatusRes = await apiReq('GET', `/documents/${docId}/status`, tokenA);
  assert.equal(liveStatusRes.status, 200);
  assert.equal(liveStatusRes.json.data.processingStage, 'embedding');
  liveStage = null;

  // Fail + idempotent retry via /reprocess
  aiMode = 'fail';
  const failDocUp = await uploadFile(tokenA, 'broken.md', 'text/markdown', Buffer.from('# Broken doc\nRetry me.'));
  assert.equal(failDocUp.status, 201);
  const failDocId = failDocUp.json.data._id;
  await waitUntil(async () => {
    const d = await Document.findById(failDocId).lean();
    return d && d.status === 'failed' && d.processingStage === 'failed';
  });

  aiMode = 'ok';
  const retryRes = await apiReq('POST', `/documents/${failDocId}/reprocess`, tokenA);
  assert.equal(retryRes.status, 200);
  assert.equal(retryRes.json.data.processingStage, 'queued');
  assert.equal(retryRes.json.data.retryCount, 1);

  await waitUntil(async () => {
    const d = await Document.findById(failDocId).lean();
    return d && d.status === 'processed' && d.processingStage === 'completed';
  });

  // ---------------------------------------------------------------------------
  // 4. Workspace Storage Visibility & Dashboard Metrics + Isolation
  // ---------------------------------------------------------------------------
  const expectedTotalBytes =
    mdBytes.length + csvBytes.length + xlsxZip.length + pptxZip.length + raceBytes.length + Buffer.from('# Broken doc\nRetry me.').length;

  const statsRes = await apiReq('GET', '/documents/stats', tokenA);
  assert.equal(statsRes.status, 200);
  assert.equal(statsRes.json.data.total, 6);
  assert.equal(statsRes.json.data.storage.documentCount, 6);
  assert.equal(statsRes.json.data.storage.totalBytes, expectedTotalBytes);
  assert.ok(Array.isArray(statsRes.json.data.storage.byFileType));
  assert.ok(statsRes.json.data.storage.extractedTextBytes >= 0);
  assert.equal(statsRes.json.data.storage.quotaBytes, undefined, 'Must not fabricate arbitrary quota limits');

  const wsStorageRes = await apiReq('GET', '/workspaces/current/storage', tokenA);
  assert.equal(wsStorageRes.status, 200);
  assert.equal(wsStorageRes.json.data.totalBytes, expectedTotalBytes);

  // User B storage isolation (only sees userBUpMd)
  const wsStorageB = await apiReq('GET', '/workspaces/current/storage', tokenB);
  assert.equal(wsStorageB.status, 200);
  assert.equal(wsStorageB.json.data.documentCount, 1);
  assert.equal(wsStorageB.json.data.totalBytes, mdBytes.length);

  // Delete 1 file -> storage recalculates accurately
  const delBroken = await apiReq('DELETE', `/documents/${failDocId}`, tokenA);
  assert.equal(delBroken.status, 200);
  const wsStorageAfterDel = await apiReq('GET', '/workspaces/current/storage', tokenA);
  assert.equal(wsStorageAfterDel.json.data.documentCount, 5);
  assert.equal(
    wsStorageAfterDel.json.data.totalBytes,
    expectedTotalBytes - Buffer.from('# Broken doc\nRetry me.').length
  );

  // ---------------------------------------------------------------------------
  // 5. Frontend Helpers & Vite SSR Verification
  // ---------------------------------------------------------------------------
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

  const formatUtils = await vite.ssrLoadModule('/src/utils/fileFormatUtils.js');
  assert.equal(formatUtils.validateUploadFileClient({ name: 'old.ppt', type: 'application/vnd.ms-powerpoint', size: 100 }).includes('.pptx'), true);
  assert.equal(formatUtils.validateUploadFileClient({ name: 'readme.md', type: 'text/plain', size: 100 }), null);
  assert.equal(formatUtils.validateUploadFileClient({ name: 'sheet.csv', type: 'application/vnd.ms-excel', size: 100 }), null);
  assert.equal(formatUtils.isEditableElement({ tagName: 'INPUT' }), true);
  assert.equal(formatUtils.isEditableElement({ tagName: 'TEXTAREA' }), true);
  assert.equal(formatUtils.isEditableElement({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(formatUtils.isEditableElement({ tagName: 'BODY', isContentEditable: false }), false);

  const mergedQuick = formatUtils.mergeQuickSearchResults(
    [{ _id: '111', title: 'Doc One', fileType: 'md', fileSize: 240, status: 'processed' }],
    [{ document_id: '111', document_title: 'Doc One', page_number: 2, chunk_text: 'matched snippet', file_type: 'md' }]
  );
  assert.equal(mergedQuick.length, 1);
  assert.equal(mergedQuick[0].pageNumber, 2);
  assert.equal(mergedQuick[0].fileSize, 240);

  const React = reactMod.default;
  const { MemoryRouter } = routerMod;
  const { AuthProvider } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const UploadPage = (await vite.ssrLoadModule('/src/pages/UploadPage.jsx')).default;
  const DashboardPage = (await vite.ssrLoadModule('/src/pages/DashboardPage.jsx')).default;
  const DocumentPreviewModal = (await vite.ssrLoadModule('/src/components/documents/DocumentPreviewModal.jsx')).default;
  const GlobalQuickSearchModal = (await vite.ssrLoadModule('/src/components/common/GlobalQuickSearchModal.jsx')).default;
  const Layout = (await vite.ssrLoadModule('/src/components/common/Layout.jsx')).default;

  const uploadHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(UploadPage))
  );
  assert.ok(uploadHtml.includes('XLSX'));
  assert.ok(uploadHtml.includes('PPTX'));
  assert.ok(uploadHtml.includes('CSV'));

  const dashHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(AuthProvider, null, React.createElement(MemoryRouter, null, React.createElement(DashboardPage)))
  );
  assert.ok(dashHtml.length > 0);

  const pptxPreviewHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(DocumentPreviewModal, {
      isOpen: true,
      onClose: () => {},
      doc: { _id: 'abc', originalFilename: 'deck.pptx', fileType: 'pptx', pageCount: 3, extractedText: '[Slide 1: Intro]' },
      initialPage: 1,
    })
  );
  assert.ok(pptxPreviewHtml.includes('[Slide 1: Intro]'));
  assert.ok(pptxPreviewHtml.includes('Slide 1'));

  const quickSearchHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(GlobalQuickSearchModal, { isOpen: true, onClose: () => {} }))
  );
  assert.ok(quickSearchHtml.includes('role="dialog"'));
  assert.ok(quickSearchHtml.includes('Search workspace documents'));

  const layoutHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(AuthProvider, null, React.createElement(MemoryRouter, null, React.createElement(Layout, null, React.createElement('div', null, 'child'))))
  );
  assert.ok(layoutHtml.includes('Quick search'));

  console.log('ALL_BATCH3_NODE_TESTS_PASSED');
} finally {
  if (vite) await vite.close();
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => aiStubServer.close(resolve));
  await mongoose.disconnect();
  await mongod.stop();
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
}
