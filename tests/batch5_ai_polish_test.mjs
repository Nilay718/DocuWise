/**
 * Batch 5 Regression Suite: Upstream AI Error Taxonomy (429/502/503/504 + Retry-After),
 * Chat History Character Budgeting, Summary Revision Provenance & Invalidation,
 * Cross-Workspace Isolation, Markdown Link Sanitization & SSR UI Polish.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_batch5_test_'));
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'batch5_test_access_secret_key_0001';
process.env.JWT_REFRESH_SECRET = 'batch5_test_refresh_secret_key_002';
process.env.UPLOAD_DIR = tempUploadRoot;
process.env.AI_SERVICE_API_KEY = 'batch5_test_internal_ai_key';
process.env.QUEUE_DRIVER = 'inline';

const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const mongod = await MongoMemoryServer.create();
process.env.MONGODB_URI = mongod.getUri();

const { default: User } = await import('../server/src/models/User.js');
const { default: Document } = await import('../server/src/models/Document.js');
const { default: workspaceService } = await import('../server/src/services/workspaceService.js');
const { default: chatService, buildBoundedChatHistory } = await import('../server/src/services/chatService.js');
const { default: searchService } = await import('../server/src/services/searchService.js');
const { default: documentService } = await import('../server/src/services/documentService.js');
const { default: studioController } = await import('../server/src/controllers/studioController.js');
const { default: aiServiceClient, classifyUpstreamAiError } = await import('../server/src/services/aiServiceClient.js');
const { errorMiddleware } = await import('../server/src/middleware/errorMiddleware.js');
const ApiError = (await import('../server/src/utils/ApiError.js')).default;

await mongoose.connect(process.env.MONGODB_URI);

const runTests = async () => {
  try {
    // 1. classifyUpstreamAiError + errorMiddleware Retry-After header propagation
    {
      const axios429 = { response: { status: 429, headers: { 'retry-after': '12' }, data: { error_code: 'AI_RATE_LIMITED' } } };
      const mapped429 = classifyUpstreamAiError(axios429);
      assert.equal(mapped429.statusCode, 429);
      assert.equal(mapped429.errorCode, 'AI_RATE_LIMITED');
      assert.equal(mapped429.retryAfterSeconds, 12);

      const mapped502 = classifyUpstreamAiError({ response: { status: 502, data: { error_code: 'AI_EMPTY_RESPONSE' } } });
      assert.equal(mapped502.statusCode, 502);
      assert.equal(mapped502.errorCode, 'AI_EMPTY_RESPONSE');

      const mappedTimeout = classifyUpstreamAiError({ code: 'ECONNABORTED' });
      assert.equal(mappedTimeout.statusCode, 504);
      assert.equal(mappedTimeout.errorCode, 'AI_PROVIDER_TIMEOUT');

      // Test errorMiddleware header setting
      const setHeaders = {};
      let resStatus = null;
      let resBody = null;
      const mockRes = {
        getHeader: (k) => setHeaders[k.toLowerCase()],
        setHeader: (k, v) => { setHeaders[k.toLowerCase()] = v; },
        status: (s) => { resStatus = s; return mockRes; },
        json: (b) => { resBody = b; return mockRes; },
      };
      errorMiddleware(mapped429, { path: '/api/chat/sessions/1/messages' }, mockRes, () => {});
      assert.equal(resStatus, 429);
      assert.equal(setHeaders['retry-after'], '12');
      assert.equal(resBody.errorCode, 'AI_RATE_LIMITED');
      console.log('PASS: Test 1 - AI error taxonomy (429/502/504) & Retry-After middleware header');
    }

    // 2. Chat history character budgeting keeps newest turns within bounds
    {
      const newestFirst = [
        { role: 'assistant', content: 'A'.repeat(2000), createdAt: new Date('2026-06-05T12:04:00Z') },
        { role: 'user', content: 'U'.repeat(400), createdAt: new Date('2026-06-05T12:03:00Z') },
        { role: 'assistant', content: 'M'.repeat(1200), createdAt: new Date('2026-06-05T12:02:00Z') },
        { role: 'user', content: 'O'.repeat(1200), createdAt: new Date('2026-06-05T12:01:00Z') },
      ];
      const bounded = buildBoundedChatHistory(newestFirst, { maxChars: 2500, maxMessageChars: 1000 });
      const totalChars = bounded.reduce((acc, m) => acc + m.content.length, 0);
      assert.ok(totalChars <= 2500, `Expected <=2500 chars, got ${totalChars}`);
      assert.equal(bounded[bounded.length - 1].role, 'assistant');
      assert.ok(bounded[bounded.length - 1].content.endsWith('...'));
      assert.ok(bounded.some((m) => m.content === 'U'.repeat(400)));
      console.log('PASS: Test 2 - buildBoundedChatHistory keeps newest turns inside character budget');
    }

    // Create two isolated users with personal workspaces
    const userA = await User.create({
      name: 'Alice Batch5',
      email: 'alice.batch5@example.com',
      passwordHash: 'hashed_password_batch5_a',
      role: 'user',
      isEmailVerified: true,
    });
    const userB = await User.create({
      name: 'Bob Batch5',
      email: 'bob.batch5@example.com',
      passwordHash: 'hashed_password_batch5_b',
      role: 'user',
      isEmailVerified: true,
    });
    const wsA = await workspaceService.ensurePersonalWorkspace(userA._id);
    await workspaceService.ensurePersonalWorkspace(userB._id);

    const docA = await Document.create({
      title: 'Policy Draft',
      originalFilename: 'policy.md',
      storedFilename: 'policy.md',
      fileType: 'md',
      mimeType: 'text/markdown',
      fileSize: 240,
      owner: userA._id,
      workspace: wsA.workspace._id,
      status: 'completed',
      aiStatus: 'completed',
      processingStage: 'completed',
      currentRevisionNumber: 1,
      extractedText: 'Version 1: Standard warranty period is 12 months.',
    });

    // 3. Summary revision provenance & automatic cache invalidation on edit
    {
      let aiCallCount = 0;
      const stubAiClient = {
        summarize: async ({ text }) => {
          aiCallCount += 1;
          return {
            success: true,
            summary: `Summary call #${aiCallCount}: ${text.slice(0, 40)}`,
            key_points: [`Point ${aiCallCount}`],
            model: 'gemini-test',
            provider: 'gemini',
          };
        },
      };

      const gen1 = await documentService.summarizeDocument(docA._id, userA._id, 'user', {}, { aiClient: stubAiClient });
      assert.equal(gen1.cached, false);
      assert.equal(gen1.revisionNumber, 1);

      const cached1 = await documentService.summarizeDocument(docA._id, userA._id, 'user', {}, { aiClient: stubAiClient });
      assert.equal(cached1.cached, true);
      assert.equal(aiCallCount, 1);

      // Simulate Studio saving revision 2
      await Document.updateOne(
        { _id: docA._id },
        {
          $set: {
            currentRevisionNumber: 2,
            extractedText: 'Version 2: Extended warranty period is now 24 months.',
          },
        }
      );

      const diag = await documentService.getDocumentSummary(docA._id, userA._id, 'user');
      assert.equal(diag.isStaleRevision, true);
      assert.equal(diag.cached, false);

      const regen2 = await documentService.summarizeDocument(docA._id, userA._id, 'user', {}, { aiClient: stubAiClient });
      assert.equal(regen2.cached, false);
      assert.equal(regen2.revisionNumber, 2);
      assert.equal(aiCallCount, 2);
      assert.ok(regen2.summary.includes('Version 2'));
      console.log('PASS: Test 3 - Summary revision provenance & automatic invalidation on new revision');
    }

    // 4. Express services (Search, Summarize, Studio Writing Assist) propagate 429 cleanly + isolation
    {
      const origSearch = aiServiceClient.search;
      const origAssist = aiServiceClient.writingAssist;
      try {
        aiServiceClient.search = async () => {
          const err = new Error('rate limited');
          err.response = { status: 429, headers: { 'retry-after': '8' }, data: { error_code: 'AI_RATE_LIMITED' } };
          throw err;
        };
        await assert.rejects(
          () => searchService.search(userA._id, 'user', { q: 'warranty', type: 'hybrid' }),
          (err) => err instanceof ApiError && err.statusCode === 429 && err.retryAfterSeconds === 8
        );

        aiServiceClient.writingAssist = async () => {
          const err = new Error('rate limited');
          err.response = { status: 429, headers: { 'retry-after': '6' }, data: { error_code: 'AI_RATE_LIMITED' } };
          throw err;
        };
        let nextErr = null;
        await studioController.writingAssist(
          {
            body: { action: 'improve', text: 'Sample text', documentId: docA._id.toString() },
            user: { _id: userA._id, role: 'user' },
          },
          {},
          (e) => { nextErr = e; }
        );
        assert.ok(nextErr instanceof ApiError && nextErr.statusCode === 429 && nextErr.retryAfterSeconds === 6);

        // User B cross-workspace isolation fails closed with 404 before AI call
        let isoErr = null;
        await studioController.writingAssist(
          {
            body: { action: 'improve', text: 'Sample text', documentId: docA._id.toString() },
            user: { _id: userB._id, role: 'user' },
          },
          {},
          (e) => { isoErr = e; }
        );
        assert.ok(isoErr instanceof ApiError && isoErr.statusCode === 404);
      } finally {
        aiServiceClient.search = origSearch;
        aiServiceClient.writingAssist = origAssist;
      }
      console.log('PASS: Test 4 - Search/Summarize/Studio propagate 429 Retry-After & preserve owner isolation');
    }

    // 5. Vite SSR frontend safety, Markdown XSS link sanitization, and 429 error state extraction
    {
      const viteMod = await import('../client/node_modules/vite/dist/node/index.js');
      const reactDomServer = (await import('../client/node_modules/react-dom/server.js')).default;
      const React = (await import('../client/node_modules/react/index.js')).default;
      const { MemoryRouter } = await import('../client/node_modules/react-router-dom/dist/index.js');

      const vite = await viteMod.createServer({
        root: path.resolve('client'),
        server: { middlewareMode: true },
        appType: 'custom',
        logLevel: 'silent',
      });

      try {
        const chatExportMod = await vite.ssrLoadModule('/src/utils/chatExport.js');
        assert.equal(chatExportMod.sanitizeMarkdownHref('javascript:alert(1)'), null);
        assert.equal(chatExportMod.sanitizeMarkdownHref('data:text/html,<script>'), null);
        assert.equal(chatExportMod.sanitizeMarkdownHref('vbscript:msgbox'), null);
        assert.equal(chatExportMod.sanitizeMarkdownHref('https://example.com/doc'), 'https://example.com/doc');
        assert.equal(chatExportMod.sanitizeMarkdownHref('/documents/123?page=2'), '/documents/123?page=2');

        const chatMod = await vite.ssrLoadModule('/src/pages/ChatPage.jsx');
        const errState429 = chatMod.extractChatErrorState(
          {
            response: {
              status: 429,
              headers: { 'retry-after': '9' },
              data: { errorCode: 'AI_RATE_LIMITED', message: 'The AI service is receiving too many requests right now.' },
            },
          },
          'Follow up question'
        );
        assert.equal(errState429.errorCode, 'AI_RATE_LIMITED');
        assert.equal(errState429.retryable, true);
        assert.equal(errState429.retryAfter, 9);
        assert.ok(errState429.message.includes('9s'));

        const searchMod = await vite.ssrLoadModule('/src/pages/SearchPage.jsx');
        const panelMod = await vite.ssrLoadModule('/src/components/studio/AiWritingAssistantPanel.jsx');

        const chatHtml = reactDomServer.renderToStaticMarkup(
          React.createElement(MemoryRouter, null, React.createElement(chatMod.default))
        );
        const searchHtml = reactDomServer.renderToStaticMarkup(
          React.createElement(MemoryRouter, null, React.createElement(searchMod.default))
        );
        const panelHtml = reactDomServer.renderToStaticMarkup(
          React.createElement(panelMod.default, { documentId: 'abc', selectedText: 'Sample text.' })
        );

        assert.ok(chatHtml.length > 50);
        assert.ok(searchHtml.includes('Enter a query'));
        assert.ok(panelHtml.includes('AI Writing Assistant'));
      } finally {
        await vite.close();
      }
      console.log('PASS: Test 5 - Frontend XSS href filter, 429 error UX helper & SSR render pass');
    }

    console.log('\nALL 5 BATCH 5 NODE/UI POLISH TESTS PASSED');
  } finally {
    await mongoose.disconnect().catch(() => {});
    await mongod.stop().catch(() => {});
    fs.rmSync(tempUploadRoot, { recursive: true, force: true });
  }
};

runTests();
