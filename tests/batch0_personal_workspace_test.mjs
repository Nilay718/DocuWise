import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_batch0_ws_test_'));
const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const mongod = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongod.getUri();
process.env.NODE_ENV = 'test';
process.env.QUEUE_DRIVER = 'inline';
process.env.RATE_LIMIT_STORE = 'memory';
process.env.REQUIRE_EMAIL_VERIFICATION = 'false';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'batch0_workspace_test_jwt_secret_32_chars_min';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'batch0_workspace_test_refresh_secret_32_chars';
process.env.AI_SERVICE_API_KEY = process.env.AI_SERVICE_API_KEY || 'batch0_test_ai_key';
process.env.CORS_ORIGIN = process.env.CORS_ORIGIN || 'http://localhost:5173';

const [
  { default: app },
  { default: User },
  { default: Workspace },
  { default: WorkspaceMember },
  { default: Document },
  { default: ChatSession },
  { default: workspaceService },
  { default: documentService },
  { default: searchService },
  { default: chatService },
  { default: adminService },
  { default: aiServiceClient },
  { executeDocumentIngestion },
  { runPersonalWorkspaceMigration, parseWorkspaceMigrationArgs },
] = await Promise.all([
  import('../server/src/app.js'),
  import('../server/src/models/User.js'),
  import('../server/src/models/Workspace.js'),
  import('../server/src/models/WorkspaceMember.js'),
  import('../server/src/models/Document.js'),
  import('../server/src/models/ChatSession.js'),
  import('../server/src/services/workspaceService.js'),
  import('../server/src/services/documentService.js'),
  import('../server/src/services/searchService.js'),
  import('../server/src/services/chatService.js'),
  import('../server/src/services/adminService.js'),
  import('../server/src/services/aiServiceClient.js'),
  import('../server/src/services/documentIngestionProcessor.js'),
  import('../server/src/cli/migratePersonalWorkspaces.js'),
]);

async function requestJson(baseUrl, path, { method = 'GET', token = null, headers = {}, body = null } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (body !== null && !reqHeaders['Content-Type']) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: reqHeaders,
    body: body === null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, json, text };
}

async function runTests() {
  const mongo = mongod;
  await mongoose.connect(mongo.getUri());
  await Promise.all([
    User.init(),
    Workspace.init(),
    WorkspaceMember.init(),
    Document.init(),
    ChatSession.init(),
  ]);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const origAiSearch = aiServiceClient.search.bind(aiServiceClient);
  const origAiChat = aiServiceClient.chat.bind(aiServiceClient);
  const origAiProcess = aiServiceClient.processDocument.bind(aiServiceClient);
  const origAiDelete = aiServiceClient.deleteDocument.bind(aiServiceClient);
  const origAiCleanupUser = aiServiceClient.cleanupUserData.bind(aiServiceClient);
  const origAiBackfill = aiServiceClient.backfillWorkspaces.bind(aiServiceClient);

  const capturedAiCalls = { search: [], chat: [], process: [], backfill: [] };

  aiServiceClient.search = async (payload) => {
    capturedAiCalls.search.push(payload);
    return { success: true, results: [], total: 0, query: payload.query, search_type: payload.search_type };
  };
  aiServiceClient.chat = async (payload) => {
    capturedAiCalls.chat.push(payload);
    return {
      success: true,
      answer: 'Grounded mock answer [Source 1].',
      sources: [],
      has_sufficient_context: false,
      response_time_ms: 10,
    };
  };
  aiServiceClient.processDocument = async (payload) => {
    capturedAiCalls.process.push(payload);
    return {
      success: true,
      extracted_text: 'Mock extracted text',
      page_count: 1,
      chunk_count: 1,
      is_ocr: false,
      metadata: {},
      predicted_category: 'Other',
      classification_confidence: 0.9,
      embedding_model: 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
      embedding_dimensions: 384,
      index_version: 'paraphrase_multilingual_minilm_l12_v2_384',
    };
  };
  aiServiceClient.deleteDocument = async () => ({ success: true, qdrant_deleted: true });
  aiServiceClient.cleanupUserData = async (ownerId) => ({
    success: true,
    owner_id: String(ownerId),
    qdrant_deleted: true,
    bm25_removed_documents: 0,
    bm25_rebuilt: true,
  });

  try {
    // ------------------------------------------------------------------
    // 1. Auth response invariance + /api/workspaces/current provisioning
    // ------------------------------------------------------------------
    const regA = await requestJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { name: 'User Alpha', email: 'alpha_ws@example.com', password: 'Password#123' },
    });
    assert.equal(regA.status, 201);
    assert.equal('defaultWorkspace' in regA.json.data.user, false, '/register must not expose defaultWorkspace');
    const tokenA = regA.json.data.accessToken;
    const userAId = regA.json.data.user._id;

    const loginA = await requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'alpha_ws@example.com', password: 'Password#123' },
    });
    assert.equal(loginA.status, 200);
    assert.equal('defaultWorkspace' in loginA.json.data.user, false, '/login must not expose defaultWorkspace');

    const meA = await requestJson(baseUrl, '/api/auth/me', { token: tokenA });
    assert.equal(meA.status, 200);
    assert.equal('defaultWorkspace' in meA.json.data, false, '/me must not expose defaultWorkspace');

    const wsCurA = await requestJson(baseUrl, '/api/workspaces/current', { token: tokenA });
    assert.equal(wsCurA.status, 200);
    assert.equal(wsCurA.json.data.workspace.type, 'personal');
    assert.equal(wsCurA.json.data.workspace.role, 'owner');
    const wsAId = wsCurA.json.data.workspace._id;

    const regB = await requestJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { name: 'User Beta', email: 'beta_ws@example.com', password: 'Password#123' },
    });
    assert.equal(regB.status, 201);
    const tokenB = regB.json.data.accessToken;
    const userBId = regB.json.data.user._id;
    const wsCurB = await requestJson(baseUrl, '/api/workspaces/current', { token: tokenB });
    const wsBId = wsCurB.json.data.workspace._id;
    assert.notEqual(wsAId, wsBId);
    console.log('  PASSED: 1. Auth response invariance and /api/workspaces/current provisioning');

    // ------------------------------------------------------------------
    // 2. Concurrent ensurePersonalWorkspace & partial-failure recovery
    // ------------------------------------------------------------------
    const raceUser = await User.create({
      name: 'Race Recovery User',
      email: 'race_ws@example.com',
      passwordHash: 'Password#123',
    });
    // Concurrently provision personal workspace 6 times
    const raceResults = await Promise.all(
      Array.from({ length: 6 }, () => workspaceService.ensurePersonalWorkspace(raceUser._id))
    );
    const uniqueWsIds = new Set(raceResults.map((r) => String(r.workspace._id)));
    assert.equal(uniqueWsIds.size, 1, 'Concurrent calls must converge on 1 personal workspace');
    const preservedWsId = raceResults[0].workspace._id;

    // Simulate missing WorkspaceMember + null defaultWorkspace recovery without recreating workspace
    await WorkspaceMember.deleteMany({ user: raceUser._id });
    await User.updateOne({ _id: raceUser._id }, { $set: { defaultWorkspace: null } });
    const recovered1 = await workspaceService.ensurePersonalWorkspace(raceUser._id);
    assert.equal(String(recovered1.workspace._id), String(preservedWsId));
    assert.equal(recovered1.member.role, 'owner');
    const refreshedRaceUser = await User.findById(raceUser._id).lean();
    assert.equal(String(refreshedRaceUser.defaultWorkspace), String(preservedWsId));

    // Never replace valid existing defaultWorkspace even if a foreign/extra state is inspected
    const recovered2 = await workspaceService.ensurePersonalWorkspace(raceUser._id);
    assert.equal(String(recovered2.workspace._id), String(preservedWsId));

    // Recover dangling defaultWorkspace pointing to nonexistent ObjectId
    const fakeWsId = new mongoose.Types.ObjectId();
    await User.updateOne({ _id: raceUser._id }, { $set: { defaultWorkspace: fakeWsId } });
    const recovered3 = await workspaceService.ensurePersonalWorkspace(raceUser._id);
    assert.equal(String(recovered3.workspace._id), String(preservedWsId));
    const afterDanglingRepair = await User.findById(raceUser._id).lean();
    assert.equal(String(afterDanglingRepair.defaultWorkspace), String(preservedWsId));
    console.log('  PASSED: 2. Concurrent ensurePersonalWorkspace & partial-failure recovery');

    // ------------------------------------------------------------------
    // 3. New doc/chat non-null workspace, legacy null compatibility & spoof blocking
    // ------------------------------------------------------------------
    const alphaUploadPath = path.join(tempUploadRoot, 'alpha_new.pdf');
    fs.writeFileSync(alphaUploadPath, Buffer.from('%PDF-1.4 mock'));
    const createdDocA = await documentService.createDocument(
      {
        originalname: 'AlphaNew.pdf',
        filename: 'alpha_new.pdf',
        mimetype: 'application/pdf',
        size: 13,
        filePath: alphaUploadPath,
      },
      userAId,
      { workspaceId: wsAId }
    );
    assert.equal(String(createdDocA.workspace), wsAId, 'New documents must always store non-null workspace');

    // Joi rejects spoofed ownerId/workspaceId body fields cleanly (400), and valid creation sets personal workspace
    const spoofBodySessRes = await requestJson(baseUrl, '/api/chat/sessions', {
      method: 'POST',
      token: tokenA,
      body: { title: 'Alpha Thread', ownerId: userBId, workspaceId: wsBId },
    });
    assert.equal(spoofBodySessRes.status, 400);

    const createdSessRes = await requestJson(baseUrl, '/api/chat/sessions', {
      method: 'POST',
      token: tokenA,
      body: { title: 'Alpha Thread' },
    });
    assert.equal(createdSessRes.status, 201);
    const createdSessA = await ChatSession.findById(createdSessRes.json.data._id).lean();
    assert.equal(String(createdSessA.user), userAId, 'Authoritative user identity ignores spoofed body ownerId');
    assert.equal(String(createdSessA.workspace), wsAId, 'New chat session must persist personal workspaceId');

    // Legacy null-workspace doc/session accessible ONLY to original owner (before verified migration)
    const legacyDocA = await Document.create({
      owner: userAId,
      workspace: null,
      title: 'Legacy Alpha Doc',
      originalFilename: 'legacy_alpha.txt',
      storedFilename: 'legacy_alpha.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      status: 'processed',
      aiStatus: 'completed',
    });
    const legacySessionA = await ChatSession.create({
      user: userAId,
      title: 'Legacy Missing Workspace Thread',
    });

    // Foreign workspace header spoof -> fail closed 403; malformed -> 400
    const spoofDocs = await requestJson(baseUrl, '/api/documents', {
      token: tokenB,
      headers: { 'X-Workspace-Id': wsAId },
    });
    assert.equal(spoofDocs.status, 403);
    const badWsHeader = await requestJson(baseUrl, '/api/workspaces/current', {
      token: tokenB,
      headers: { 'X-Workspace-Id': 'not-an-object-id' },
    });
    assert.equal(badWsHeader.status, 400);

    // Cross-user isolation on legacy null docs/sessions & BullMQ processor workspace propagation
    const userBDocs = await requestJson(baseUrl, '/api/documents', { token: tokenB });
    assert.equal(userBDocs.status, 200);
    assert.equal(userBDocs.json.data.length, 0);

    const userASessList = await requestJson(baseUrl, '/api/chat/sessions', { token: tokenA });
    assert.equal(userASessList.status, 200);
    assert.equal(userASessList.json.data.length, 2);

    const userBAccessSessA = await requestJson(baseUrl, `/api/chat/sessions/${legacySessionA._id}`, { token: tokenB });
    assert.equal(userBAccessSessA.status, 404);

    // Test search & chat propagate authoritative owner_id + workspace_id to AI service
    capturedAiCalls.search.length = 0;
    await searchService.search(userAId, 'user', { q: 'Alpha' }, { workspaceId: wsAId });
    assert.equal(capturedAiCalls.search.length, 1);
    assert.equal(capturedAiCalls.search[0].owner_id, userAId);
    assert.equal(capturedAiCalls.search[0].workspace_id, wsAId);
    assert.equal(capturedAiCalls.search[0].workspace_strict, false);

    // Ingestion processor passes workspace_id even for legacy queued payload lacking workspaceId
    await executeDocumentIngestion(
      {
        documentId: String(createdDocA._id),
        ownerId: userAId,
        ownerIdStr: userAId,
      },
      { isDocumentDeleted: async () => false, isOwnerBlocked: async () => false }
    );
    assert.equal(capturedAiCalls.process.at(-1).workspace_id, wsAId);
    console.log('  PASSED: 3. Non-null workspace writes, legacy null owner access, spoof blocking & AI propagation');

    // ------------------------------------------------------------------
    // 4. Dry-run migration, live backfill -> strict verification & admin cleanup
    // ------------------------------------------------------------------
    assert.throws(() => parseWorkspaceMigrationArgs(['--user', 'bad-id']));
    aiServiceClient.backfillWorkspaces = async (mappings, { dryRun }) => {
      capturedAiCalls.backfill.push({ mappings, dryRun });
      return {
        success: true,
        dry_run: dryRun,
        complete: true,
        results: mappings.map((m) => ({
          owner_id: m.ownerId,
          workspace_id: m.workspaceId,
          total_owner_points: 2,
          pending_points: dryRun ? 2 : 0,
          updated_points: dryRun ? 0 : 2,
          verified_workspace_points: dryRun ? 0 : 2,
          conflicting_points: 0,
          conflict: false,
          complete: !dryRun,
        })),
      };
    };

    const drySummary = await runPersonalWorkspaceMigration({ dryRun: true, batchSize: 2 });
    assert.equal(drySummary.dryRun, true);
    assert.equal(drySummary.remainingNullDocuments >= 1, true);
    // Confirm dry-run did not mutate legacy doc/session
    const stillNullDoc = await Document.findById(legacyDocA._id).lean();
    assert.equal(stillNullDoc.workspace, null);

    // Live migration runs idempotently and enables strictWorkspaceFilter (backfilledAt)
    const liveSummary1 = await runPersonalWorkspaceMigration({ dryRun: false, batchSize: 2 });
    assert.equal(liveSummary1.complete, true, JSON.stringify(liveSummary1));
    assert.equal(liveSummary1.remainingNullDocuments, 0);
    assert.equal(liveSummary1.remainingNullChatSessions, 0);

    const liveSummary2 = await runPersonalWorkspaceMigration({ dryRun: false, batchSize: 2 });
    assert.equal(liveSummary2.complete, true);
    assert.equal(liveSummary2.documentsBackfilled, 0);
    assert.equal(liveSummary2.chatSessionsBackfilled, 0);

    const postBackfillWsA = await requestJson(baseUrl, '/api/workspaces/current', { token: tokenA });
    assert.notEqual(postBackfillWsA.json.data.workspace.backfilledAt, null);

    // Verify natural strict activation: searchService & chatService now pass workspace_strict=true
    capturedAiCalls.search.length = 0;
    await searchService.search(userAId, 'user', { q: 'Alpha' });
    assert.equal(capturedAiCalls.search[0].workspace_strict, true);

    capturedAiCalls.chat.length = 0;
    await chatService.sendMessage(createdSessA._id, userAId, 'user', 'Hello Alpha');
    assert.equal(capturedAiCalls.chat[0].workspace_strict, true);
    assert.equal(capturedAiCalls.chat[0].workspace_id, wsAId);

    // If an un-backfilled legacy null doc somehow remained post-verification, strict filter blocks it
    const rogueNullDoc = await Document.create({
      owner: userAId,
      workspace: null,
      title: 'Rogue Post-Verify Null Doc',
      originalFilename: 'rogue.txt',
      storedFilename: 'rogue.txt',
      fileType: 'txt',
      mimeType: 'text/plain',
      status: 'processed',
      aiStatus: 'completed',
    });
    const strictDocsList = await requestJson(baseUrl, '/api/documents?limit=50', { token: tokenA });
    assert.equal(strictDocsList.status, 200);
    const strictDocIds = strictDocsList.json.data.map((d) => String(d._id));
    assert.equal(strictDocIds.includes(String(legacyDocA._id)), true);
    assert.equal(strictDocIds.includes(String(rogueNullDoc._id)), false);
    await Document.deleteOne({ _id: rogueNullDoc._id });

    // Admin deleteUser cleans Workspace + WorkspaceMember cleanly
    const delRes = await adminService.deleteUser(userAId, null);
    assert.equal(delRes.deleted, true);
    assert.equal(await Workspace.countDocuments({ owner: userAId }), 0);
    assert.equal(await WorkspaceMember.countDocuments({ user: userAId }), 0);
    console.log('  PASSED: 4. Migration CLI dry-run, live verification, natural strict activation & admin cleanup');

    console.log('======================================================================');
    console.log('BATCH 0 PERSONAL WORKSPACE NODE REGRESSION: 4/4 PASSED');
    console.log('======================================================================');
  } finally {
    aiServiceClient.search = origAiSearch;
    aiServiceClient.chat = origAiChat;
    aiServiceClient.processDocument = origAiProcess;
    aiServiceClient.deleteDocument = origAiDelete;
    aiServiceClient.cleanupUserData = origAiCleanupUser;
    aiServiceClient.backfillWorkspaces = origAiBackfill;
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
    fs.rmSync(tempUploadRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
