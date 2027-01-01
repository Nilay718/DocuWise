/**
 * Batch 2 Document Organization, Filtering, Bulk Actions, Saved Searches & Quick Preview Regression Suite
 * Covers:
 * 1. Collections (Folders): workspace-scoped CRUD, normalized-name uniqueness, cross-user 404 isolation,
 *    safe non-empty folder delete moving documents to Unfiled (folder: null), and accurate documentCount/unfiledCount.
 * 2. Custom Tags: workspace-scoped CRUD, normalized-name uniqueness, cross-user 404 isolation,
 *    safe tag deletion detaching tag references without deleting documents.
 * 3. Bulk Document Operations & Single Update: PUT /documents/:id (folderId/tagIds),
 *    POST /documents/bulk/move, POST /documents/bulk/tags (add+remove), partial-failure reporting,
 *    and strict rejection of foreign workspace folder/tag IDs.
 * 4. Document & Search Filtering: folder ('unfiled' / ObjectId) & tags (any/all) on GET /documents and GET /search.
 * 5. Saved Searches: CRUD with filter validation (rejecting foreign folders/tags), owner/workspace scoping.
 * 6. Admin User Deletion Cascade: ensures Collections, Tags, and SavedSearches are deleted and verified zero.
 * 7. Frontend SSR & Helpers: organizationColors URL builders/parsers, OrganizeManagerModal, DocumentPreviewModal
 *    unsupported-format fallback, DocumentsPage, DocumentDetailPage, and SearchPage SSR renders.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_batch2_test_'));
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'batch2_test_access_secret_key_0001';
process.env.JWT_REFRESH_SECRET = 'batch2_test_refresh_secret_key_0002';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.AI_SERVICE_API_KEY = 'batch2_test_internal_ai_key';
process.env.QUEUE_DRIVER = 'inline';

const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const mongod = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongod.getUri();

const capturedSearchPayloads = [];

const aiStubServer = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const ch of req) chunks.push(ch);
  const raw = Buffer.concat(chunks).toString('utf8');
  const body = raw ? JSON.parse(raw) : {};

  if (req.url === '/search') {
    capturedSearchPayloads.push(body);
    const allowed = Array.isArray(body.allowed_document_ids) ? body.allowed_document_ids : [];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      results: allowed.map((docId) => ({
        document_id: docId,
        document_title: `Doc ${docId.slice(-4)}`,
        page_number: 1,
        chunk_text: `Matched chunk for ${body.query}`,
        relevance_score: 0.88,
        file_type: 'pdf',
      })),
      total: allowed.length,
      search_type: body.search_type || 'hybrid',
      search_time_ms: 4,
    }));
    return;
  }

  if (req.url === '/process/cleanup-user' || req.url.startsWith('/process/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      deleted: true,
      remaining_qdrant_points: 0,
      bm25_rebuilt: true,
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
const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const Collection = (await import('../server/src/models/Collection.js')).default;
const Tag = (await import('../server/src/models/Tag.js')).default;
const SavedSearch = (await import('../server/src/models/SavedSearch.js')).default;
const Workspace = (await import('../server/src/models/Workspace.js')).default;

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
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json };
};

let vite;

try {
  // Register users with personal workspaces
  const regAdmin = await apiReq('POST', '/auth/register', null, {
    name: 'Admin Two',
    email: 'admin-b2@example.com',
    password: 'Password123!',
  });
  assert.equal(regAdmin.status, 201);
  await User.updateOne({ email: 'admin-b2@example.com' }, { role: 'admin' });
  const loginAdmin = await apiReq('POST', '/auth/login', null, {
    email: 'admin-b2@example.com',
    password: 'Password123!',
  });
  assert.equal(loginAdmin.status, 200);
  const tokenAdmin = loginAdmin.json.data.accessToken;

  const regA = await apiReq('POST', '/auth/register', null, {
    name: 'User Alpha',
    email: 'alpha-b2@example.com',
    password: 'Password123!',
  });
  assert.equal(regA.status, 201);
  const userA = await User.findOne({ email: 'alpha-b2@example.com' });
  const wsA = await Workspace.findOne({ owner: userA._id, type: 'personal' });
  const tokenA = regA.json.data.accessToken;

  const regB = await apiReq('POST', '/auth/register', null, {
    name: 'User Beta',
    email: 'beta-b2@example.com',
    password: 'Password123!',
  });
  assert.equal(regB.status, 201);
  const userB = await User.findOne({ email: 'beta-b2@example.com' });
  const wsB = await Workspace.findOne({ owner: userB._id, type: 'personal' });
  const tokenB = regB.json.data.accessToken;

  const regC = await apiReq('POST', '/auth/register', null, {
    name: 'User Gamma',
    email: 'gamma-b2@example.com',
    password: 'Password123!',
  });
  assert.equal(regC.status, 201);
  const userC = await User.findOne({ email: 'gamma-b2@example.com' });
  const wsC = await Workspace.findOne({ owner: userC._id, type: 'personal' });

  const makeDoc = async (owner, workspace, title) => {
    const filename = `${title.toLowerCase().replace(/\s+/g, '_')}-${Date.now()}-${Math.floor(Math.random() * 1000)}.pdf`;
    return Document.create({
      title,
      originalFilename: `${title.toLowerCase().replace(/\s+/g, '_')}.pdf`,
      storedFilename: filename,
      fileType: 'pdf',
      mimeType: 'application/pdf',
      fileSize: 1024,
      filePath: path.join(tempUploadRoot, filename),
      owner: owner._id,
      workspace: workspace._id,
      status: 'processed',
      aiStatus: 'completed',
      extractedText: `Content of ${title} with quarterly budget notes.`,
    });
  };

  const docA1 = await makeDoc(userA, wsA, 'Alpha Finance Q1');
  const docA2 = await makeDoc(userA, wsA, 'Alpha Legal Contract');
  const docA3 = await makeDoc(userA, wsA, 'Alpha Research Notes');
  const docB1 = await makeDoc(userB, wsB, 'Beta Confidential Report');

  // ---------------------------------------------------------------------------
  // 1. Folders / Collections CRUD + Uniqueness + Safe Delete + Isolation
  // ---------------------------------------------------------------------------
  const colRes1 = await apiReq('POST', '/collections', tokenA, { name: 'Finance', color: 'blue' });
  assert.equal(colRes1.status, 201);
  const folderFinance = colRes1.json.data;

  const colRes2 = await apiReq('POST', '/collections', tokenA, { name: 'Research', color: 'emerald' });
  assert.equal(colRes2.status, 201);
  const folderResearch = colRes2.json.data;

  // Duplicate normalized name rejected (409)
  const colDup = await apiReq('POST', '/collections', tokenA, { name: '  FINANCE  ' });
  assert.equal(colDup.status, 409);

  // Invalid color rejected (400)
  const colBadColor = await apiReq('POST', '/collections', tokenA, { name: 'Misc', color: 'neon-pink' });
  assert.equal(colBadColor.status, 400);

  // Cross-user folder access blocked (404)
  const colCrossPatch = await apiReq('PATCH', `/collections/${folderFinance._id}`, tokenB, { name: 'Stolen' });
  assert.equal(colCrossPatch.status, 404);

  // Rename folder
  const colRename = await apiReq('PATCH', `/collections/${folderFinance._id}`, tokenA, { name: 'Finance 2026' });
  assert.equal(colRename.status, 200);
  assert.equal(colRename.json.data.name, 'Finance 2026');

  // Same name in different workspace succeeds
  const colB = await apiReq('POST', '/collections', tokenB, { name: 'Finance 2026', color: 'amber' });
  assert.equal(colB.status, 201);
  const folderB = colB.json.data;

  // ---------------------------------------------------------------------------
  // 2. Tags CRUD + Uniqueness + Safe Detach Delete
  // ---------------------------------------------------------------------------
  const tagRes1 = await apiReq('POST', '/tags', tokenA, { name: 'Tax', color: 'amber' });
  assert.equal(tagRes1.status, 201);
  const tagTax = tagRes1.json.data;

  const tagRes2 = await apiReq('POST', '/tags', tokenA, { name: 'Urgent', color: 'rose' });
  assert.equal(tagRes2.status, 201);
  const tagUrgent = tagRes2.json.data;

  const tagRes3 = await apiReq('POST', '/tags', tokenA, { name: 'Archive', color: 'slate' });
  assert.equal(tagRes3.status, 201);
  const tagArchive = tagRes3.json.data;

  const tagDup = await apiReq('POST', '/tags', tokenA, { name: '  tax ' });
  assert.equal(tagDup.status, 409);

  const tagB = await apiReq('POST', '/tags', tokenB, { name: 'BetaTag', color: 'blue' });
  assert.equal(tagB.status, 201);
  const foreignTag = tagB.json.data;

  const tagCrossDel = await apiReq('DELETE', `/tags/${tagTax._id}`, tokenB);
  assert.equal(tagCrossDel.status, 404);

  // ---------------------------------------------------------------------------
  // 3. Single Update & Bulk Move / Bulk Tags (Partial & Security Checks)
  // ---------------------------------------------------------------------------
  // Single update assigns folder + tags
  const singleUpdate = await apiReq('PUT', `/documents/${docA1._id}`, tokenA, {
    folderId: folderFinance._id,
    tagIds: [tagTax._id, tagUrgent._id],
  });
  assert.equal(singleUpdate.status, 200);
  assert.equal(String(singleUpdate.json.data.folder._id), String(folderFinance._id));
  assert.equal(singleUpdate.json.data.tags.length, 2);

  // Single update rejecting foreign folder / tag
  const badFolderAssign = await apiReq('PUT', `/documents/${docA1._id}`, tokenA, {
    folderId: folderB._id,
  });
  assert.equal(badFolderAssign.status, 404);
  const badTagAssign = await apiReq('PUT', `/documents/${docA1._id}`, tokenA, {
    tagIds: [foreignTag._id],
  });
  assert.equal(badTagAssign.status, 404);

  // Bulk move: include docA2, docA3 + foreign docB1 (should report partial failure and never mutate docB1)
  const bulkMoveRes = await apiReq('POST', '/documents/bulk/move', tokenA, {
    documentIds: [String(docA2._id), String(docA3._id), String(docB1._id)],
    folderId: String(folderResearch._id),
  });
  assert.equal(bulkMoveRes.status, 200);
  assert.equal(bulkMoveRes.json.data.updatedCount, 2);
  assert.equal(bulkMoveRes.json.data.failedIds.length, 1);
  assert.equal(bulkMoveRes.json.data.failedIds[0], String(docB1._id));

  const docB1After = await Document.findById(docB1._id).lean();
  assert.equal(docB1After.folder, null);

  // Bulk tags: add tagUrgent & tagArchive, remove nothing on A2/A3 + B1
  const bulkTagAddRes = await apiReq('POST', '/documents/bulk/tags', tokenA, {
    documentIds: [String(docA2._id), String(docA3._id), String(docB1._id)],
    addTagIds: [String(tagUrgent._id), String(tagArchive._id)],
  });
  assert.equal(bulkTagAddRes.status, 200);
  assert.equal(bulkTagAddRes.json.data.updatedCount, 2);
  assert.deepEqual(bulkTagAddRes.json.data.failedIds, [String(docB1._id)]);

  // Bulk tags: remove tagUrgent from docA2
  const bulkTagRmRes = await apiReq('POST', '/documents/bulk/tags', tokenA, {
    documentIds: [String(docA2._id)],
    removeTagIds: [String(tagUrgent._id)],
  });
  assert.equal(bulkTagRmRes.status, 200);
  assert.equal(bulkTagRmRes.json.data.updatedCount, 1);

  // Collections list counts check: Finance=1, Research=2, Unfiled=0
  const listCols = await apiReq('GET', '/collections', tokenA);
  assert.equal(listCols.status, 200);
  assert.equal(listCols.json.data.unfiledCount, 0);
  const finCount = listCols.json.data.collections.find((c) => String(c._id) === String(folderFinance._id))?.documentCount;
  const resCount = listCols.json.data.collections.find((c) => String(c._id) === String(folderResearch._id))?.documentCount;
  assert.equal(finCount, 1);
  assert.equal(resCount, 2);

  // ---------------------------------------------------------------------------
  // 4. Document & Search Filtering (folder, unfiled, tags any/all)
  // ---------------------------------------------------------------------------
  const docsInResearch = await apiReq('GET', `/documents?folder=${folderResearch._id}`, tokenA);
  assert.equal(docsInResearch.status, 200);
  assert.equal(docsInResearch.json.data.length, 2);

  const docsWithBothTags = await apiReq(
    'GET',
    `/documents?tags=${tagUrgent._id},${tagArchive._id}&tagMode=all`,
    tokenA
  );
  assert.equal(docsWithBothTags.status, 200);
  assert.equal(docsWithBothTags.json.data.length, 1);
  assert.equal(String(docsWithBothTags.json.data[0]._id), String(docA3._id));

  // Search with folder + tags filter sends exact intersection in allowed_document_ids
  capturedSearchPayloads.length = 0;
  const filteredSearch = await apiReq(
    'GET',
    `/search?q=budget&type=hybrid&folder=${folderResearch._id}&tags=${tagArchive._id}`,
    tokenA
  );
  assert.equal(filteredSearch.status, 200);
  assert.equal(capturedSearchPayloads.length, 1);
  assert.equal(capturedSearchPayloads[0].allowed_document_ids.length, 2);

  // Search matching zero docs in unfiled returns empty without calling FastAPI
  capturedSearchPayloads.length = 0;
  const emptyUnfiledSearch = await apiReq('GET', '/search?q=budget&folder=unfiled', tokenA);
  assert.equal(emptyUnfiledSearch.status, 200);
  assert.equal(emptyUnfiledSearch.json.data.total, 0);
  assert.equal(capturedSearchPayloads.length, 0);

  // Safe delete non-empty folder (Research): docs A2 & A3 become Unfiled, not deleted!
  const delResearch = await apiReq('DELETE', `/collections/${folderResearch._id}`, tokenA);
  assert.equal(delResearch.status, 200);
  assert.equal(delResearch.json.data.unfiledDocumentsCount, 2);
  const docsUnfiled = await apiReq('GET', '/documents?folder=unfiled', tokenA);
  assert.equal(docsUnfiled.status, 200);
  assert.equal(docsUnfiled.json.data.length, 2);

  // Safe delete tag (Archive): detached from docs A2 & A3 without deleting docs
  const delArchiveTag = await apiReq('DELETE', `/tags/${tagArchive._id}`, tokenA);
  assert.equal(delArchiveTag.status, 200);
  const docA3Reloaded = await Document.findById(docA3._id).lean();
  assert.ok(docA3Reloaded, 'docA3 must not be deleted when tag is deleted');
  assert.ok(!docA3Reloaded.tags.map(String).includes(String(tagArchive._id)));

  // ---------------------------------------------------------------------------
  // 5. Saved Searches CRUD & Isolation
  // ---------------------------------------------------------------------------
  // Reject foreign folderId in saved search
  const badSaved = await apiReq('POST', '/saved-searches', tokenA, {
    name: 'Sneaky Saved Search',
    query: 'budget',
    searchType: 'hybrid',
    filters: { folderId: String(folderB._id) },
  });
  assert.equal(badSaved.status, 404);

  const createSaved = await apiReq('POST', '/saved-searches', tokenA, {
    name: 'Q1 Budget Tax',
    query: 'quarterly budget',
    searchType: 'hybrid',
    filters: { folderId: String(folderFinance._id), tagIds: [String(tagTax._id)], fileType: 'pdf' },
  });
  assert.equal(createSaved.status, 201);
  const savedSearch = createSaved.json.data;

  const listSavedA = await apiReq('GET', '/saved-searches', tokenA);
  assert.equal(listSavedA.status, 200);
  assert.equal(listSavedA.json.data.length, 1);

  const listSavedB = await apiReq('GET', '/saved-searches', tokenB);
  assert.equal(listSavedB.status, 200);
  assert.equal(listSavedB.json.data.length, 0);

  const renameSaved = await apiReq('PATCH', `/saved-searches/${savedSearch._id}`, tokenA, {
    name: 'FY26 Budget Tax',
  });
  assert.equal(renameSaved.status, 200);
  assert.equal(renameSaved.json.data.name, 'FY26 Budget Tax');
  assert.equal(String(renameSaved.json.data.filters?.folderId?._id || renameSaved.json.data.filters?.folderId), String(folderFinance._id));
  assert.equal(renameSaved.json.data.filters?.tagIds?.length, 1);
  assert.equal(String(renameSaved.json.data.filters.tagIds[0]._id || renameSaved.json.data.filters.tagIds[0]), String(tagTax._id));
  assert.equal(renameSaved.json.data.filters?.fileType, 'pdf');

  const delSaved = await apiReq('DELETE', `/saved-searches/${savedSearch._id}`, tokenA);
  assert.equal(delSaved.status, 200);

  // ---------------------------------------------------------------------------
  // 6. Admin User Deletion Cascade Cleanup for Batch 2 Models
  // ---------------------------------------------------------------------------
  const colC = await Collection.create({
    name: 'Gamma Folder',
    normalizedName: 'gamma folder',
    workspace: wsC._id,
    createdBy: userC._id,
  });
  const tagC = await Tag.create({
    name: 'Gamma Tag',
    normalizedName: 'gamma tag',
    workspace: wsC._id,
    createdBy: userC._id,
  });
  await SavedSearch.create({
    name: 'Gamma Query',
    query: 'gamma',
    searchType: 'keyword',
    workspace: wsC._id,
    user: userC._id,
    filters: { folderId: colC._id, tagIds: [tagC._id] },
  });

  const adminDelRes = await apiReq('DELETE', `/admin/users/${userC._id}`, tokenAdmin);
  assert.equal(adminDelRes.status, 200);
  assert.equal(await Collection.countDocuments({ workspace: wsC._id }), 0);
  assert.equal(await Tag.countDocuments({ workspace: wsC._id }), 0);
  assert.equal(await SavedSearch.countDocuments({ user: userC._id }), 0);

  // ---------------------------------------------------------------------------
  // 7. Frontend SSR & Helper Verification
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

  const orgHelperMod = await vite.ssrLoadModule('/src/utils/organizationColors.js');
  const parsedFilters = orgHelperMod.parseSearchFilterParams(
    new URLSearchParams(`folder=${folderFinance._id}&tags=${tagTax._id},invalid&fileType=pdf`)
  );
  assert.equal(parsedFilters.folder, String(folderFinance._id));
  assert.deepEqual(parsedFilters.tags, [String(tagTax._id)]);
  assert.equal(parsedFilters.fileType, 'pdf');

  const builtParams = orgHelperMod.buildExtendedSearchParams({
    q: 'budget',
    type: 'hybrid',
    page: 2,
    folder: String(folderFinance._id),
    tags: [String(tagTax._id)],
    fileType: 'pdf',
  });
  assert.equal(builtParams.get('q'), 'budget');
  assert.equal(builtParams.get('page'), '2');
  assert.equal(builtParams.get('folder'), String(folderFinance._id));

  const DocumentsPage = (await vite.ssrLoadModule('/src/pages/DocumentsPage.jsx')).default;
  const DocumentDetailPage = (await vite.ssrLoadModule('/src/pages/DocumentDetailPage.jsx')).default;
  const SearchPage = (await vite.ssrLoadModule('/src/pages/SearchPage.jsx')).default;
  const OrganizeManagerModal = (await vite.ssrLoadModule('/src/components/documents/OrganizeManagerModal.jsx')).default;
  const DocumentPreviewModal = (await vite.ssrLoadModule('/src/components/documents/DocumentPreviewModal.jsx')).default;

  const React = reactMod.default;
  const { MemoryRouter } = routerMod;

  const docsHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(DocumentsPage))
  );
  assert.ok(docsHtml.includes('Folders &amp; tags'));
  assert.ok(docsHtml.includes('All folders'));

  const detailHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(DocumentDetailPage))
  );
  assert.ok(detailHtml.length > 0);

  const searchHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(SearchPage))
  );
  assert.ok(searchHtml.includes('Filters'));

  const orgModalHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(OrganizeManagerModal, {
      isOpen: true,
      onClose: () => {},
      folders: [{ _id: '1', name: 'Tax Folder', color: 'blue', documentCount: 3 }],
      unfiledCount: 2,
      tags: [{ _id: '2', name: 'Urgent', color: 'rose', documentCount: 1 }],
      onChanged: () => {},
    })
  );
  assert.ok(orgModalHtml.includes('Tax Folder'));
  assert.ok(orgModalHtml.includes('role="dialog"'));

  const fallbackPreviewHtml = reactDomServer.renderToStaticMarkup(
    React.createElement(DocumentPreviewModal, {
      isOpen: true,
      onClose: () => {},
      doc: { _id: '999', originalFilename: 'archive.bin', fileType: 'bin' },
      initialPage: 1,
    })
  );
  assert.ok(fallbackPreviewHtml.includes('Inline preview not supported for BIN'));
  assert.ok(fallbackPreviewHtml.includes('role="dialog"'));

  console.log('ALL_BATCH2_TESTS_PASSED');
} finally {
  if (vite) await vite.close();
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => aiStubServer.close(resolve));
  await mongoose.disconnect();
  await mongod.stop();
  fs.rmSync(tempUploadRoot, { recursive: true, force: true });
}
