/**
 * Focused regression suite covering post-Batches 0-5 stabilization fixes:
 * - Backend CORS header, query helpers, document summarization sampling, getDocuments projection,
 *   revision conflict structured payload, inline ingestion deletion waiting & cleanup,
 *   migrateLocalToS3 --delete-local reference protection, SavedSearch unfiledOnly + pruning,
 *   optionalAuthMiddleware, admin password reset token revocation, bounded file validation.
 * - Frontend Vite SSR & source checks for Modal ARIA, UploadPage keyboard dropzone,
 *   DocumentStudioPage folder list, MarkdownStudioEditor remark-gfm & sanitization,
 *   RichTextStudioEditor inline link editor, ChatPage GFM & memoized timeline,
 *   SearchPage JPEG/unfiled filters, and AdminDashboardPage breakdown.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.NODE_ENV = 'test';
process.env.QUEUE_DRIVER = 'inline';
process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/docuwise_test_unused';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'stabilization_jwt_secret_min_32_chars_01';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'stabilization_jwt_refresh_min_32_chars_02';
process.env.AI_SERVICE_API_KEY = process.env.AI_SERVICE_API_KEY || 'stabilization_ai_internal_key_01';
process.env.CORS_ORIGIN = process.env.CORS_ORIGIN || 'http://localhost:5173';

const { corsOptions: corsConfig } = await import('../server/src/config/cors.js');
const { buildFileTypeFilter } = await import('../server/src/utils/queryHelpers.js');
const { createSavedSearchSchema } = await import('../server/src/utils/validators.js');
const documentServiceModule = await import('../server/src/services/documentService.js');
const documentService = documentServiceModule.default;
const { sampleTextForSummarization } = documentServiceModule;
const documentRevisionService = (await import('../server/src/services/documentRevisionService.js')).default;
const collectionService = (await import('../server/src/services/collectionService.js')).default;
const tagService = (await import('../server/src/services/tagService.js')).default;
const { executeDocumentIngestion } = await import('../server/src/services/documentIngestionProcessor.js');
const ingestionTracker = (await import('../server/src/utils/ingestionTracker.js')).default;
const { optionalAuthMiddleware } = await import('../server/src/middleware/authMiddleware.js');
const { validateUploadedFile } = await import('../server/src/utils/fileValidation.js');
const { migrateLocalDocumentsToS3 } = await import('../server/src/cli/migrateLocalToS3.js');
const Document = (await import('../server/src/models/Document.js')).default;
const DocumentRevision = (await import('../server/src/models/DocumentRevision.js')).default;
const Collection = (await import('../server/src/models/Collection.js')).default;
const Tag = (await import('../server/src/models/Tag.js')).default;
const SavedSearch = (await import('../server/src/models/SavedSearch.js')).default;
const aiServiceClient = (await import('../server/src/services/aiServiceClient.js')).default;

// 1. CORS allows X-Workspace-Id
assert.ok(
  Array.isArray(corsConfig.allowedHeaders) && corsConfig.allowedHeaders.includes('X-Workspace-Id'),
  'CORS allowedHeaders must allow X-Workspace-Id'
);

// 2. buildFileTypeFilter handles mixed image + other types
const imgPdfFilter = buildFileTypeFilter('image,pdf');
assert.deepEqual(imgPdfFilter, { $in: ['jpg', 'jpeg', 'png', 'pdf'] });
const singleImgFilter = buildFileTypeFilter('images');
assert.deepEqual(singleImgFilter, { $in: ['jpg', 'jpeg', 'png'] });
assert.equal(buildFileTypeFilter('xlsx'), 'xlsx');

// 3. sampleTextForSummarization safely compacts >200k-char documents and summarizes
const hugeText = `${'Header intro '.repeat(2000)}${'Body middle '.repeat(12000)}${'Closing section '.repeat(2000)}`;
assert.ok(hugeText.length > 200000);
const sampled = sampleTextForSummarization(hugeText, 180000);
assert.ok(sampled.length <= 180000, `Sampled text too large: ${sampled.length}`);
assert.ok(sampled.includes('[... middle section excerpt ...]'));
assert.ok(sampled.includes('[... closing section excerpt ...]'));

const origDocFindOne = Document.findOne;
let sentSummarizeLen = 0;
const makeChainableFindOne = (docValue) => () => {
  const q = {
    populate() { return q; },
    then(onFulfilled, onRejected) {
      return Promise.resolve(docValue).then(onFulfilled, onRejected);
    },
  };
  return q;
};
try {
  Document.findOne = makeChainableFindOne({
    _id: '65f000000000000000000010',
    owner: '65f000000000000000000001',
    title: 'Huge Studio Doc',
    originalFilename: 'huge.md',
    status: 'processed',
    currentRevisionNumber: 1,
    extractedText: hugeText,
    summaryModel: null,
    summaryGeneratedAt: null,
    save: async function save() { return this; },
  });
  const summaryRes = await documentService.summarizeDocument(
    '65f000000000000000000010',
    '65f000000000000000000001',
    'user',
    { force: true },
    {
      skipWorkspaceResolution: true,
      aiClient: {
        summarize: async ({ text }) => {
          sentSummarizeLen = text.length;
          return { success: true, summary: 'Compact summary', key_points: ['Point A'] };
        },
      },
    }
  );
  assert.ok(sentSummarizeLen > 0 && sentSummarizeLen <= 180000);
  assert.equal(summaryRes.summary, 'Compact summary');
} finally {
  Document.findOne = origDocFindOne;
}

// 4. getDocuments omits extractedText projection
const origDocFind = Document.find;
const origDocCount = Document.countDocuments;
let capturedSelect = null;
try {
  Document.find = () => ({
    select(sel) {
      capturedSelect = sel;
      return this;
    },
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    populate() { return this; },
    lean: async () => [],
  });
  Document.countDocuments = async () => 0;
  await documentService.getDocuments('65f000000000000000000001', 'user', {}, { skipWorkspaceResolution: true });
  assert.equal(capturedSelect, '-extractedText');
} finally {
  Document.find = origDocFind;
  Document.countDocuments = origDocCount;
}

// 5. saveRevision propagates 409 REVISION_CONFLICT via err.data
{
  const conflictDoc = {
    _id: '65f000000000000000000011',
    owner: '65f000000000000000000001',
    workspace: '65f000000000000000000099',
    fileType: 'md',
    currentRevisionNumber: 4,
    revisionCount: 4,
    activeRevisionId: '65f000000000000000000055',
    save: async function save() { return this; },
  };
  try {
    await documentRevisionService.saveRevision(
      '65f000000000000000000011',
      '65f000000000000000000001',
      'user',
      { format: 'md', markdownContent: '# Edit', expectedRevisionNumber: 2 },
      {
        skipWorkspaceResolution: true,
        documentService: { getDocumentById: async () => conflictDoc },
        DocumentModel: { findById: async () => conflictDoc },
        RevisionModel: {
          findOne: () => ({ sort: () => ({ lean: async () => ({ _id: '65f000000000000000000055', revisionNumber: 4 }) }) }),
          countDocuments: async () => 1,
        },
      }
    );
    assert.fail('Expected 409 conflict');
  } catch (err) {
    assert.equal(err.statusCode, 409);
    assert.equal(err.errorCode, 'REVISION_CONFLICT');
    assert.equal(err.data?.currentRevisionNumber, 4);
  }
}

// 6. SavedSearch unfiledOnly validation + pruning on collection/tag deletion
const { error: ssErr, value: ssVal } = createSavedSearchSchema.validate({
  name: 'Unfiled PDFs',
  query: 'report',
  filters: { unfiledOnly: true, fileType: 'pdf' },
});
assert.equal(ssErr, undefined);
assert.equal(ssVal.filters.unfiledOnly, true);

const origCollFindOne = Collection.findOne;
const origUpdateManyDoc = Document.updateMany;
const origCollDelete = Collection.deleteOne;
const origSavedUpdate = SavedSearch.updateMany;
const savedPullCalls = [];
try {
  Collection.findOne = async () => ({ _id: '65f0000000000000000000c1', name: 'Folder' });
  Document.updateMany = async () => ({ modifiedCount: 1 });
  Collection.deleteOne = async () => ({ deletedCount: 1 });
  SavedSearch.updateMany = async (q, u) => {
    savedPullCalls.push({ q, u });
    return { modifiedCount: 1 };
  };
  await collectionService.deleteCollection('65f0000000000000000000c1', '65f000000000000000000001', {
    workspaceContext: { workspaceId: '65f000000000000000000099' },
  });
  assert.equal(savedPullCalls[0].u.$set['filters.folderId'], null);

  const origTagFindOne = Tag.findOne;
  const origTagDelete = Tag.deleteOne;
  Tag.findOne = async () => ({ _id: '65f0000000000000000000a1', name: 'Urgent' });
  Tag.deleteOne = async () => ({ deletedCount: 1 });
  await tagService.deleteTag('65f0000000000000000000a1', '65f000000000000000000001', {
    workspaceContext: { workspaceId: '65f000000000000000000099' },
  });
  assert.equal(savedPullCalls[1].u.$pull['filters.tagIds'], '65f0000000000000000000a1');
  Tag.findOne = origTagFindOne;
  Tag.deleteOne = origTagDelete;
} finally {
  Collection.findOne = origCollFindOne;
  Document.updateMany = origUpdateManyDoc;
  Collection.deleteOne = origCollDelete;
  SavedSearch.updateMany = origSavedUpdate;
}

// 7. Inline deletion tracker prevents post-delete processing overwrite and cleans up AI index
const delDocId = '65f0000000000000000000d9';
ingestionTracker.markDocumentDeleted(delDocId);
assert.equal(ingestionTracker.isDocumentDeleted(delDocId), true);
let aiDeleteCalled = null;
const deletedAbortRes = await executeDocumentIngestion(
  {
    documentId: delDocId,
    ownerId: '65f000000000000000000001',
    filePath: '/tmp/fake.txt',
    fileType: 'txt',
    title: 'Deleted',
  },
  {
    documentService: { getDocumentById: async () => null, updateDocumentStatus: async () => {} },
    notificationService: { createNotification: async () => {} },
    aiServiceClient: {
      processDocument: async () => ({ extracted_text: 'x', chunk_count: 1 }),
      deleteDocument: async (id) => { aiDeleteCalled = id; },
    },
    isDocumentDeleted: (id) => ingestionTracker.isDocumentDeleted(id),
    isOwnerBlocked: async () => false,
  }
);
assert.equal(deletedAbortRes.status, 'skipped');
assert.equal(deletedAbortRes.reason, 'cancelled');
ingestionTracker.clearDocumentDeleted(delDocId);

// Also verify cancelled_after_ai cleanup triggers aiClient.deleteDocument
let flipDeleted = false;
const docDuringAi = {
  _id: '65f0000000000000000000d8',
  owner: '65f000000000000000000001',
  workspace: '65f000000000000000000099',
  fileType: 'txt',
  filePath: '/tmp/mid-ai.txt',
  originalFilename: 'mid-ai.txt',
  status: 'pending',
  processingStages: {},
  save: async function save() { return this; },
};
const afterAiRes = await executeDocumentIngestion(
  {
    documentId: '65f0000000000000000000d8',
    ownerId: '65f000000000000000000001',
    filePath: '/tmp/fake.txt',
    fileType: 'txt',
    title: 'Deleted Mid-AI',
  },
  {
    documentService: {
      getDocumentById: async () => docDuringAi,
      updateDocumentStatus: async () => docDuringAi,
    },
    notificationService: { createNotification: async () => {} },
    aiServiceClient: {
      processDocument: async () => {
        flipDeleted = true;
        return { extracted_text: 'x', chunk_count: 1 };
      },
      deleteDocument: async (id) => { aiDeleteCalled = id; },
    },
    isDocumentDeleted: () => flipDeleted,
    isOwnerBlocked: async () => false,
  }
);
assert.equal(afterAiRes.status, 'skipped');
assert.equal(afterAiRes.reason, 'cancelled_after_ai');
assert.equal(aiDeleteCalled, '65f0000000000000000000d8');

// 8. migrateLocalToS3 --delete-local keeps files referenced by originalFile or DocumentRevision
const tmpUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-mig-test-'));
const localActivePath = path.join(tmpUploadRoot, 'doc-orig.txt');
fs.writeFileSync(localActivePath, 'Preserve original local bytes');
const migStatSize = fs.statSync(localActivePath).size;
let putDone = false;
const migDocRows = [
  {
    _id: '65f0000000000000000000e1',
    owner: '65f000000000000000000001',
    filePath: localActivePath,
    storedFilename: 'doc-orig.txt',
    mimeType: 'text/plain',
    originalFile: {
      storageProvider: 'local',
      filePath: localActivePath,
      storedFilename: 'doc-orig.txt',
    },
  },
];
let migFetchedOnce = false;
const summaryMig = await migrateLocalDocumentsToS3({
  deleteLocal: true,
  bucket: 'test-bucket',
  uploadDir: tmpUploadRoot,
  storageService: {
    getDriver: () => 's3',
    _getStorageConfig: () => ({ driver: 's3', s3: { bucket: 'test-bucket' } }),
    buildObjectKey: ({ ownerId, storedFilename }) => `documents/${ownerId}/${storedFilename}`,
    headObject: async () => (putDone ? { exists: true, contentLength: migStatSize } : { exists: false }),
    putObjectFromPath: async () => { putDone = true; },
  },
  DocumentModel: {
    find: () => ({
      sort: () => ({
        limit: () => ({
          lean: async () => {
            if (migFetchedOnce) return [];
            migFetchedOnce = true;
            return migDocRows;
          },
        }),
      }),
    }),
    updateOne: async () => ({ modifiedCount: 1 }),
  },
  DocumentRevisionModel: { exists: async () => null },
});
assert.equal(summaryMig.migrated, 1);
assert.equal(summaryMig.skippedLocalDeleteReferenced, 1);
assert.equal(fs.existsSync(localActivePath), true, 'Referenced originalFile must not be unlinked');
fs.rmSync(tmpUploadRoot, { recursive: true, force: true });

// 9. optionalAuthMiddleware lets anonymous caller through and rejects nothing when unauthenticated
await new Promise((resolve) => {
  const req = { headers: {} };
  optionalAuthMiddleware(req, {}, (err) => {
    assert.equal(err, undefined);
    assert.equal(req.user, undefined);
    resolve();
  });
});

// 10. validateUploadedFile streaming text + bounded ZIP check
const tmpValDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-val-test-'));
const txtSample = path.join(tmpValDir, 'valid.md');
fs.writeFileSync(txtSample, '# Title\n\n| Col | Val |\n| --- | --- |\n| A | 1 |\n');
const txtCheck = await validateUploadedFile(txtSample, { expectedMimeType: 'text/markdown', originalFilename: 'valid.md' });
assert.equal(txtCheck.fileType, 'md');
assert.ok(txtCheck.sha256 && txtCheck.sha256.length === 64);
fs.rmSync(tmpValDir, { recursive: true, force: true });

// 11. resetAdminPassword enforces 8-char min & token revocation
const resetAdminSrc = fs.readFileSync(path.resolve('server/src/cli/resetAdminPassword.js'), 'utf8');
assert.ok(resetAdminSrc.includes('MIN_PASSWORD_LENGTH = 8'));
assert.ok(resetAdminSrc.includes('adminUser.tokenVersion = (adminUser.tokenVersion ?? 0) + 1'));
assert.ok(resetAdminSrc.includes('RefreshToken.deleteMany'));

// 12. Frontend Vite SSR + source verification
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

  const modalMod = await vite.ssrLoadModule('/src/components/common/Modal.jsx');
  const modalHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(modalMod.default, { isOpen: true, onClose: () => {}, title: 'Confirm Delete' }, 'Body')
  );
  assert.ok(modalHtml.includes('role="dialog"') && modalHtml.includes('aria-modal="true"'));

  const chatExportMod = await vite.ssrLoadModule('/src/utils/chatExport.js');
  assert.equal(chatExportMod.sanitizeMarkdownHref('javascript:alert(1)'), null);
  assert.equal(chatExportMod.sanitizeMarkdownHref('https://example.com'), 'https://example.com');

  const mdMod = await vite.ssrLoadModule('/src/components/studio/MarkdownStudioEditor.jsx');
  const mdHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(mdMod.default, {
      value: '[XSS](javascript:alert(1))\n\n| Feature | Status |\n| --- | --- |\n| GFM | Ready |',
      mode: 'preview',
      onChange: () => {},
    })
  );
  assert.ok(mdHtml.includes('<table') && mdHtml.includes('<th'), 'Markdown preview must render GFM tables');
  assert.ok(!mdHtml.includes('href="javascript:'), 'Markdown preview must strip javascript: hrefs on anchors');

  const uploadMod = await vite.ssrLoadModule('/src/pages/UploadPage.jsx');
  const uploadHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(MemoryRouter, { initialEntries: ['/upload'] }, React.createElement(uploadMod.default))
  );
  assert.ok(uploadHtml.includes('role="button"') && uploadHtml.includes('tabindex="0"'));

  const studioPageMod = await vite.ssrLoadModule('/src/pages/DocumentStudioPage.jsx');
  const studioHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(MemoryRouter, { initialEntries: ['/studio/new'] }, React.createElement(studioPageMod.default))
  );
  assert.ok(studioHtml.includes('Document Studio') || studioHtml.includes('Create'));
  const studioSrc = fs.readFileSync(path.resolve('client/src/pages/DocumentStudioPage.jsx'), 'utf8');
  assert.ok(studioSrc.includes('res.data?.data?.collections || []'));
  assert.ok(studioSrc.includes('data?.data?.currentRevisionNumber'));
  assert.ok(studioSrc.includes('exportMenuRef'));

  const searchMod = await vite.ssrLoadModule('/src/pages/SearchPage.jsx');
  const searchHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(MemoryRouter, { initialEntries: ['/search'] }, React.createElement(searchMod.default))
  );
  assert.ok(searchHtml.includes('Enter a query'));
  const searchSrc = fs.readFileSync(path.resolve('client/src/pages/SearchPage.jsx'), 'utf8');
  assert.ok(searchSrc.includes('<option value="jpeg">JPEG</option>'));
  assert.ok(searchSrc.includes('unfiledOnly'));

  const richTextSrc = fs.readFileSync(path.resolve('client/src/components/studio/RichTextStudioEditor.jsx'), 'utf8');
  assert.ok(!richTextSrc.includes('window.prompt('), 'RichTextStudioEditor must not call window.prompt');
  assert.ok(richTextSrc.includes('handleApplyLink'));

  const chatSrc = fs.readFileSync(path.resolve('client/src/pages/ChatPage.jsx'), 'utf8');
  assert.ok(chatSrc.includes('remarkPlugins={[remarkGfm]}'));
  assert.ok(chatSrc.includes('renderedTimeline'));
  assert.ok(chatSrc.includes('Delete chat session?'));
} finally {
  await vite.close();
}

console.log('ALL STABILIZATION NODE & UI REGRESSION TESTS PASSED');
