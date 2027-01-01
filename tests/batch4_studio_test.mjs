/**
 * Batch 4 Regression Suite: Document Studio Creation, Revisions, Optimistic Concurrency,
 * Restore, Export Conversions, PDF Annotations, AI Writing Assist, Stale-Job Guard,
 * Storage Accounting, Deletion Cleanup & Studio SSR Safety.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_batch4_test_'));
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'batch4_test_access_secret_key_0001';
process.env.JWT_REFRESH_SECRET = 'batch4_test_refresh_secret_key_002';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.AI_SERVICE_API_KEY = 'batch4_test_internal_ai_key';
process.env.QUEUE_DRIVER = 'inline';

const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const mongod = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongod.getUri();

let aiProcessMode = 'ok';
const aiCalls = [];

// Lightweight local AI service stub for deterministic Node integration tests
const aiStubServer = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const ch of req) chunks.push(ch);
  const raw = Buffer.concat(chunks).toString('utf8');
  const body = raw ? JSON.parse(raw) : {};
  aiCalls.push({ method: req.method, url: req.url, body });

  if (req.url === '/studio/build-document' && req.method === 'POST') {
    const fmt = body.target_format || 'md';
    let outStr = '';
    if (fmt === 'docx') {
      outStr = `DOCX_STUB:${body.html_content || body.title || ''}`;
    } else if (fmt === 'md') {
      outStr = body.markdown_content || `# ${body.title || 'Untitled'}\n`;
    } else if (fmt === 'txt') {
      outStr = body.text_content || `${body.title || 'Untitled'}\n`;
    } else if (fmt === 'csv') {
      outStr = (body.csv_data?.rows || [['A', 'B']]).map((r) => r.join(',')).join('\n');
    } else if (fmt === 'xlsx') {
      outStr = JSON.stringify(body.xlsx_data?.sheets || []);
    } else if (fmt === 'pdf') {
      outStr = `%PDF-1.4\n%AnnotatedCopy count=${(body.annotations || []).length}\n`;
    }
    const buf = Buffer.from(outStr, 'utf8');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        success: true,
        file_type: fmt,
        mime_type: fmt === 'pdf' ? 'application/pdf' : 'text/plain; charset=utf-8',
        file_size: buf.length,
        page_count: 1,
        extracted_text: outStr,
        warnings: [],
        content_base64: buf.toString('base64'),
      })
    );
    return;
  }

  if (req.url === '/studio/inspect-document' && req.method === 'POST') {
    const ft = body.file_type;
    let rawContent = '';
    if (body.file_path && fs.existsSync(body.file_path)) {
      rawContent = fs.readFileSync(body.file_path, 'utf8');
    }
    const payload =
      ft === 'docx'
        ? { editorType: 'richtext', html: `<p>${rawContent}</p>`, plainText: rawContent, warnings: ['Headers preserved separately'], hasUnsupportedElements: true }
        : ft === 'md'
        ? { editorType: 'markdown', markdown: rawContent, plainText: rawContent, warnings: [], hasUnsupportedElements: false }
        : ft === 'txt'
        ? { editorType: 'text', text: rawContent, warnings: [], hasUnsupportedElements: false }
        : ft === 'csv'
        ? { editorType: 'csv', delimiter: ',', rows: [['Col1', 'Col2'], ['Val1', 'Val2']], totalRows: 2, totalCols: 2, truncated: false, warnings: [] }
        : ft === 'xlsx'
        ? { editorType: 'xlsx', sheets: [{ name: 'Sheet1', rows: [['Item', 'Qty'], ['Pen', '5']], formulaCount: 0 }], warnings: [], truncated: false }
        : { editorType: 'pdf', pageCount: 2, pages: [{ pageNumber: 1, width: 595, height: 842 }, { pageNumber: 2, width: 595, height: 842 }], warnings: [] };

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, ...payload }));
    return;
  }

  if (req.url === '/studio/writing-assist' && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        success: true,
        action: body.action,
        original_text: body.text,
        suggested_text: `Refined (${body.action}): ${body.text}`,
        provider: 'gemini',
        model: 'gemini-2.5-flash',
      })
    );
    return;
  }

  if (req.url === '/process' && req.method === 'POST') {
    if (aiProcessMode === 'fail') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Simulated indexing failure' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        success: true,
        document_id: body.document_id,
        extracted_text: `Indexed text rev ${body.revision_number ?? 1}`,
        page_count: 1,
        is_ocr: false,
        metadata: { revision_number: body.revision_number ?? 1 },
        chunk_count: 1,
        embedding_model: 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
        embedding_dimensions: 384,
      })
    );
    return;
  }

  if (req.url?.startsWith('/process/') && req.method === 'DELETE') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
    return;
  }

  if (req.url === '/process/cleanup-user' && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
    return;
  }

  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => aiStubServer.listen(0, '127.0.0.1', resolve));
const aiStubPort = aiStubServer.address().port;
process.env.AI_SERVICE_URL = `http://127.0.0.1:${aiStubPort}`;

const { default: app } = await import('../server/src/app.js');
const { default: Document } = await import('../server/src/models/Document.js');
const { default: DocumentRevision } = await import('../server/src/models/DocumentRevision.js');
const { default: PdfAnnotation } = await import('../server/src/models/PdfAnnotation.js');
const { default: User } = await import('../server/src/models/User.js');
const { default: authService } = await import('../server/src/services/authService.js');
const { executeDocumentIngestion } = await import('../server/src/services/documentIngestionProcessor.js');
const { default: adminService } = await import('../server/src/services/adminService.js');

await mongoose.connect(process.env.MONGODB_URI);
const apiServer = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const apiBaseUrl = `http://127.0.0.1:${apiServer.address().port}`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const apiJson = async (pathname, { method = 'GET', token = null, body = null } = {}) => {
  const res = await fetch(`${apiBaseUrl}${pathname}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, text };
};

let passed = 0;

try {
  // Register Owner User A & Foreign User B via real auth endpoints
  const regA = await apiJson('/api/auth/register', {
    method: 'POST',
    body: { name: 'Studio Owner A', email: 'studio_a@example.com', password: 'Password123!' },
  });
  assert.equal(regA.status, 201, `Register A failed: ${regA.text}`);
  const regB = await apiJson('/api/auth/register', {
    method: 'POST',
    body: { name: 'Foreign User B', email: 'studio_b@example.com', password: 'Password123!' },
  });
  assert.equal(regB.status, 201, `Register B failed: ${regB.text}`);
  const tokenA = regA.json.data.accessToken;
  const tokenB = regB.json.data.accessToken;
  const userARes = {
    user: await User.findById(regA.json.data.user._id),
    accessToken: tokenA,
  };

  // Test 1: Create blank Studio document (md) + initial v1 revision + background indexing
  const createRes = await apiJson('/api/documents/studio', {
    method: 'POST',
    token: tokenA,
    body: {
      title: 'Project Plan',
      fileType: 'md',
      markdownContent: '# Project Plan\n\nInitial draft v1',
    },
  });
  assert.equal(createRes.status, 201, `Create Studio doc failed: ${createRes.text}`);
  const createdDoc = createRes.json.data.document;
  assert.equal(createdDoc.currentRevisionNumber, 1);
  assert.equal(createdDoc.isStudioCreated, true);
  assert.ok(fs.existsSync(createdDoc.filePath), 'Initial created file must exist on disk');

  await wait(250);
  const rev1List = await apiJson(`/api/documents/${createdDoc._id}/revisions`, { token: tokenA });
  assert.equal(rev1List.status, 200);
  assert.equal(rev1List.json.data.revisions.length, 1);

  // Set cached summary on doc so we verify saving v2 invalidates summary
  await Document.updateOne(
    { _id: createdDoc._id },
    {
      $set: {
        summary: {
          text: 'Stale v1 summary',
          keyPoints: ['Old point'],
          generatedAt: new Date(),
          model: 'gemini-2.5-flash',
          provider: 'gemini',
          maxLength: 500,
        },
      },
    }
  );

  // Test 2: Save v2 preserves v1 file untouched + invalidates summary + tracks storage accurately
  const v1FilePath = createdDoc.filePath;
  const v1BytesOnDisk = fs.readFileSync(v1FilePath, 'utf8');
  const saveV2 = await apiJson(`/api/documents/${createdDoc._id}/revisions`, {
    method: 'POST',
    token: tokenA,
    body: {
      title: 'Project Plan Revised',
      expectedRevisionNumber: 1,
      markdownContent: '# Project Plan\n\nUpdated substantial content for revision 2',
      changeSummary: 'Expanded sections',
    },
  });
  assert.equal(saveV2.status, 201, `Save v2 failed: ${saveV2.text}`);
  assert.equal(saveV2.json.data.revision.revisionNumber, 2);
  assert.equal(fs.readFileSync(v1FilePath, 'utf8'), v1BytesOnDisk, 'Revision 1 file must remain untouched');

  await wait(250);
  const docAfterV2 = await Document.findById(createdDoc._id);
  assert.equal(docAfterV2.summary.text, null, 'Saving a new revision must invalidate cached summary');
  assert.equal(docAfterV2.currentRevisionNumber, 2);

  const statsRes = await apiJson('/api/documents/stats', { token: tokenA });
  assert.equal(statsRes.status, 200);
  const storageStats = statsRes.json.data.storage;
  assert.equal(storageStats.revisionCount, 2);
  assert.ok(storageStats.revisionBytes > 0, 'Historical revision storage must be counted');
  assert.equal(storageStats.totalBytes, storageStats.activeBytes + storageStats.revisionBytes);
  console.log('PASS: Test 1 & 2 - Studio creation, non-destructive v2 save, summary invalidation & storage accounting');
  passed += 2;

  // Test 3: Optimistic concurrency conflict (stale expectedRevisionNumber=1 when at v2)
  const conflictRes = await apiJson(`/api/documents/${createdDoc._id}/revisions`, {
    method: 'POST',
    token: tokenA,
    body: {
      expectedRevisionNumber: 1,
      markdownContent: 'Stale overwrite attempt',
    },
  });
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.json.errorCode, 'REVISION_CONFLICT');
  console.log('PASS: Test 3 - Optimistic concurrency conflict returns 409 without overwriting');
  passed += 1;

  // Test 4: Restore v1 creates NEW v3 without deleting v1 or v2
  const restoreRes = await apiJson(`/api/documents/${createdDoc._id}/revisions/1/restore`, {
    method: 'POST',
    token: tokenA,
    body: { expectedRevisionNumber: 2 },
  });
  assert.equal(restoreRes.status, 201, `Restore failed: ${restoreRes.text}`);
  assert.equal(restoreRes.json.data.revision.revisionNumber, 3);
  assert.equal(restoreRes.json.data.revision.source, 'restore');
  assert.equal(restoreRes.json.data.revision.restoredFromRevision, 1);
  await wait(250);
  const allRevs = await DocumentRevision.find({ documentId: createdDoc._id }).sort({ revisionNumber: 1 });
  assert.deepEqual(
    allRevs.map((r) => r.revisionNumber),
    [1, 2, 3],
    'Restore must append v3 while keeping v1 and v2'
  );
  console.log('PASS: Test 4 - Restore historical revision appends new revision safely');
  passed += 1;

  // Test 5: Export conversions + AI writing assist + cross-user workspace isolation
  const exportPdf = await fetch(`${apiBaseUrl}/api/documents/${createdDoc._id}/export?format=pdf`, {
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(exportPdf.status, 200);
  assert.ok(exportPdf.headers.get('content-type').includes('application/pdf'));

  const assistRes = await apiJson('/api/documents/studio/writing-assist', {
    method: 'POST',
    token: tokenA,
    body: { documentId: createdDoc._id, action: 'professional', text: 'make this cleaner' },
  });
  assert.equal(assistRes.status, 200);
  assert.ok(assistRes.json.data.suggestedText.includes('Refined (professional)'));

  const foreignEditRes = await apiJson(`/api/documents/${createdDoc._id}/editor`, { token: tokenB });
  assert.equal(foreignEditRes.status, 404, 'Foreign user must get 404 anti-enumeration on Studio editor');
  console.log('PASS: Test 5 - Export conversions, AI writing assist & strict workspace isolation');
  passed += 1;

  // Test 6: PDF Annotations CRUD + non-destructive PDF export + foreign isolation
  const pdfFilePath = path.join(tempUploadRoot, 'sample_studio.pdf');
  const rawPdfContent = '%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF';
  fs.writeFileSync(pdfFilePath, rawPdfContent);
  const pdfDoc = await Document.create({
    owner: userARes.user._id,
    workspace: userARes.user.defaultWorkspace,
    originalFilename: 'sample_studio.pdf',
    storedFilename: 'sample_studio.pdf',
    filePath: pdfFilePath,
    storageProvider: 'local',
    mimeType: 'application/pdf',
    fileType: 'pdf',
    fileSize: Buffer.byteLength(rawPdfContent),
    status: 'processed',
    aiStatus: 'completed',
    pageCount: 2,
  });

  const annCreate = await apiJson(`/api/documents/${pdfDoc._id}/annotations`, {
    method: 'POST',
    token: tokenA,
    body: {
      pageNumber: 1,
      type: 'highlight',
      color: '#FEF08A',
      coordinates: { x: 0.12, y: 0.2, width: 0.4, height: 0.05 },
      selectedText: 'Key contract clause',
      comment: 'Review indemnity limit',
    },
  });
  assert.equal(annCreate.status, 201);
  const annId = annCreate.json.data.annotation._id;
  assert.equal(annCreate.json.data.annotationCount, 1);

  const annUpdate = await apiJson(`/api/documents/${pdfDoc._id}/annotations/${annId}`, {
    method: 'PATCH',
    token: tokenA,
    body: { comment: 'Updated comment text' },
  });
  assert.equal(annUpdate.status, 200);
  assert.equal(annUpdate.json.data.comment, 'Updated comment text');

  const foreignAnn = await apiJson(`/api/documents/${pdfDoc._id}/annotations`, { token: tokenB });
  assert.equal(foreignAnn.status, 404);

  const annotatedExport = await fetch(`${apiBaseUrl}/api/documents/${pdfDoc._id}/export?format=pdf&includeAnnotations=true`, {
    headers: { Authorization: `Bearer ${tokenA}` },
  });
  assert.equal(annotatedExport.status, 200);
  assert.equal(fs.readFileSync(pdfFilePath, 'utf8'), rawPdfContent, 'Original PDF on disk must never be modified');

  const annDel = await apiJson(`/api/documents/${pdfDoc._id}/annotations/${annId}`, {
    method: 'DELETE',
    token: tokenA,
  });
  assert.equal(annDel.status, 200);
  assert.equal(annDel.json.data.annotationCount, 0);
  console.log('PASS: Test 6 - PDF Annotations CRUD, foreign isolation & non-destructive export');
  passed += 1;

  // Test 7: Revision stale background job guard + revision failure/retry without corrupting doc
  const staleRes = await executeDocumentIngestion({
    documentId: createdDoc._id.toString(),
    ownerId: userARes.user._id.toString(),
    workspaceId: userARes.user.defaultWorkspace.toString(),
    revisionNumber: 2, // Document is already on v3
    isReprocess: true,
    isRevisionSync: true,
  });
  assert.equal(staleRes.status, 'skipped');
  assert.equal(staleRes.reason, 'stale_revision');

  aiProcessMode = 'fail';
  await assert.rejects(
    executeDocumentIngestion({
      documentId: createdDoc._id.toString(),
      ownerId: userARes.user._id.toString(),
      workspaceId: userARes.user.defaultWorkspace.toString(),
      revisionNumber: 3,
      isReprocess: true,
      isRevisionSync: true,
    })
  );
  const failedStateDoc = await Document.findById(createdDoc._id);
  assert.equal(failedStateDoc.revisionIndexingStatus, 'failed');
  assert.equal(failedStateDoc.status, 'processed', 'Revision indexing failure must preserve document accessibility');

  aiProcessMode = 'ok';
  const retryRes = await apiJson(`/api/documents/${createdDoc._id}/revisions/3/retry-index`, {
    method: 'POST',
    token: tokenA,
  });
  assert.equal(retryRes.status, 200);
  await wait(250);
  const recoveredDoc = await Document.findById(createdDoc._id);
  assert.equal(recoveredDoc.revisionIndexingStatus, 'indexed');
  console.log('PASS: Test 7 - Stale revision job skipped & revision indexing failure/retry safe');
  passed += 1;

  // Test 8: Document deletion & Admin user deletion clean ALL revisions, files, and annotations
  const revPathsBeforeDelete = (await DocumentRevision.find({ documentId: createdDoc._id }).lean()).map((r) => r.filePath);
  assert.equal(revPathsBeforeDelete.length, 3);
  for (const fp of revPathsBeforeDelete) {
    assert.ok(fs.existsSync(fp), `Expected revision file to exist before delete: ${fp}`);
  }
  const delDocRes = await apiJson(`/api/documents/${createdDoc._id}`, {
    method: 'DELETE',
    token: tokenA,
  });
  assert.equal(delDocRes.status, 200);
  for (const fp of revPathsBeforeDelete) {
    assert.equal(fs.existsSync(fp), false, `Orphan revision file left on disk after delete: ${fp}`);
  }
  assert.equal(await DocumentRevision.countDocuments({ documentId: createdDoc._id }), 0);

  // Admin cascade cleanup removes remaining PDF doc & its annotations
  await apiJson(`/api/documents/${pdfDoc._id}/annotations`, {
    method: 'POST',
    token: tokenA,
    body: {
      pageNumber: 1,
      type: 'text',
      color: '#BFDBFE',
      coordinates: { x: 0.5, y: 0.5, width: 0.04, height: 0.03 },
      comment: 'Before admin cleanup',
    },
  });
  const adminDelReport = await adminService.deleteUser(userARes.user._id.toString(), null, {
    uploadDir: tempUploadRoot,
  });
  assert.equal(adminDelReport.deleted, true);
  assert.equal(fs.existsSync(pdfFilePath), false);
  assert.equal(await PdfAnnotation.countDocuments({ documentId: pdfDoc._id }), 0);
  assert.equal(await User.countDocuments({ _id: userARes.user._id }), 0);
  console.log('PASS: Test 8 - Full revision file & annotation cleanup on document and admin deletion');
  passed += 1;

  // Test 9: DocumentStudioPage Vite SSR safety check
  const viteMod = await import(pathToFileURL(path.resolve('client/node_modules/vite/dist/node/index.js')).href);
  const reactMod = await import(pathToFileURL(path.resolve('client/node_modules/react/index.js')).href);
  const reactDomServer = await import(pathToFileURL(path.resolve('client/node_modules/react-dom/server.js')).href);
  const routerMod = await import(pathToFileURL(path.resolve('client/node_modules/react-router-dom/dist/index.js')).href);

  const vite = await viteMod.createServer({
    root: path.resolve('client'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  try {
    const React = reactMod.default;
    const { MemoryRouter } = routerMod;
    const { AuthProvider } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
    const StudioComp = (await vite.ssrLoadModule('/src/pages/DocumentStudioPage.jsx')).default;
    const htmlNew = reactDomServer.renderToStaticMarkup(
      React.createElement(
        AuthProvider,
        null,
        React.createElement(MemoryRouter, { initialEntries: ['/studio/new'] }, React.createElement(StudioComp))
      )
    );
    assert.ok(htmlNew.includes('DocuWise Writing Studio'));
    console.log('PASS: Test 9 - DocumentStudioPage SSR safety check');
    passed += 1;
  } finally {
    await vite.close();
  }

  console.log(`\nBatch 4 Studio Summary: ${passed}/9 passed`);
} finally {
  await new Promise((r) => apiServer.close(r));
  await new Promise((r) => aiStubServer.close(r));
  await mongoose.disconnect();
  await mongod.stop();
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
}
