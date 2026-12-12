/**
 * Isolated integration tests for Node-side Chat validation, timeContext spoof prevention,
 * history sliding window, clarification persistence, and Axios error mapping (Phase 4, P0-6).
 * Uses MongoMemoryServer and mocked aiServiceClient; never touches live MongoDB.
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

dotenv.config({ path: path.resolve('server/.env') });

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_p06_chat';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret_p06_chat';
process.env.AI_SERVICE_API_KEY = process.env.AI_SERVICE_API_KEY || 'test_internal_key_p06';

const express = (await import('../server/node_modules/express/index.js')).default;
const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;

const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const ChatSession = (await import('../server/src/models/ChatSession.js')).default;
const ChatMessage = (await import('../server/src/models/ChatMessage.js')).default;
const authService = (await import('../server/src/services/authService.js')).default;
const aiServiceClient = (await import('../server/src/services/aiServiceClient.js')).default;
const routes = (await import('../server/src/routes/index.js')).default;
const { errorMiddleware } = await import('../server/src/middleware/errorMiddleware.js');

const apiRequest = async (baseUrl, endpoint, { method = 'GET', token = null, body = null } = {}) => {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}/api${endpoint}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
};

let mongoServer;
let httpServer;
let passed = 0;
let failed = 0;
const origAiChat = aiServiceClient.chat.bind(aiServiceClient);

const runCase = async (name, fn) => {
  try {
    await fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`);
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

  const user = await User.create({
    name: 'Chat Time Tester',
    email: 'chat.time@example.com',
    passwordHash: 'TestPass123!',
    role: 'user',
    isActive: true,
  });
  const token = authService.generateTokens(user._id.toString()).accessToken;

  await Document.create({
    owner: user._id,
    title: 'UTC Midnight Policy',
    originalFilename: 'utc_policy.pdf',
    storedFilename: 'utc_policy.pdf',
    fileType: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 100,
    filePath: './uploads/utc_policy.pdf',
    status: 'processed',
    aiStatus: 'completed',
    createdAt: new Date('2026-12-01T20:00:00.000Z'), // 2026-12-02 in Asia/Kolkata, 2026-12-01 in America/New_York
  });

  await runCase('1. HTTP chatMessageSchema blocks spoofed timeContext fields, invalid zones/locales, and bad inputs', async () => {
    const session = await ChatSession.create({ user: user._id, title: 'New Chat' });
    let aiCalls = 0;
    aiServiceClient.chat = async () => {
      aiCalls += 1;
      return { success: true, answer: 'unexpected', sources: [] };
    };

    const invalidBodies = [
      { question: '   ' },
      { question: 'x'.repeat(4001) },
      { question: 'Valid?', documentIds: ['not-an-object-id'] },
      { question: 'Valid?', timeContext: { timeZone: 'Mars/Olympus', locale: 'en-US' } },
      { question: 'Valid?', timeContext: { timeZone: 'Asia/../Kolkata', locale: 'en-US' } },
      { question: 'Valid?', timeContext: { timeZone: 'Asia/Kolkata', locale: 'bad_locale!' } },
      // Spoofing clock fields inside timeContext MUST be rejected by .unknown(false)
      { question: 'Valid?', timeContext: { timeZone: 'UTC', local_date: '1999-01-01' } },
      { question: 'Valid?', timeContext: { timeZone: 'UTC', utc_timestamp: '1999-01-01T00:00:00Z' } },
    ];

    for (const body of invalidBodies) {
      const res = await apiRequest(baseUrl, `/chat/sessions/${session._id.toString()}/messages`, {
        method: 'POST',
        token,
        body,
      });
      assert.equal(res.status, 400, `Expected 400 for body ${JSON.stringify(body)}, got ${res.status}`);
      assert.equal(res.data.errorCode, 'VALIDATION_ERROR');
    }

    assert.equal(aiCalls, 0, 'Invalid request payloads must never invoke AI chat');
  });

  await runCase('2. Axios network/timeout errors map cleanly via HTTP without mutating session title or messageCount', async () => {
    const session = await ChatSession.create({ user: user._id, title: 'New Chat' });

    aiServiceClient.chat = async () => {
      const err = new Error('timeout of 120000ms exceeded');
      err.code = 'ECONNABORTED';
      throw err;
    };
    const resTimeout = await apiRequest(baseUrl, `/chat/sessions/${session._id.toString()}/messages`, {
      method: 'POST',
      token,
      body: { question: 'Will this time out?' },
    });
    assert.equal(resTimeout.status, 504);
    assert.equal(resTimeout.data.errorCode, 'AI_PROVIDER_TIMEOUT');

    aiServiceClient.chat = async () => {
      const err = new Error('connect ECONNREFUSED 127.0.0.1:8000');
      err.code = 'ECONNREFUSED';
      throw err;
    };
    const resConnRefused = await apiRequest(baseUrl, `/chat/sessions/${session._id.toString()}/messages`, {
      method: 'POST',
      token,
      body: { question: 'Will this fail with ECONNREFUSED?' },
    });
    assert.equal(resConnRefused.status, 503);
    assert.equal(resConnRefused.data.errorCode, 'AI_PROVIDER_UNAVAILABLE');

    const sessAfter = await ChatSession.findById(session._id).lean();
    assert.equal(sessAfter.title, 'New Chat');
    assert.equal(sessAfter.messageCount, 0);
    assert.equal(await ChatMessage.countDocuments({ session: session._id }), 0);
  });

  await runCase('3. 10-message chat_history window, DST/cross-midnight local date, title truncation, and pendingClarification round-trip', async () => {
    const session = await ChatSession.create({ user: user._id, title: 'New Chat' });
    const captured = [];

    aiServiceClient.chat = async (payload) => {
      captured.push(payload);
      if (captured.length === 1) {
        return {
          success: true,
          answer: 'Which document did you mean?',
          sources: [],
          has_sufficient_context: false,
          needs_clarification: true,
          clarification_candidates: [{ document_id: 'd1', title: 'UTC Midnight Policy' }],
          pending_clarification: { intent: 'disambiguate', candidate_ids: ['d1'] },
          response_time_ms: 12,
        };
      }
      return {
        success: true,
        answer: 'Here is the verified policy summary.',
        sources: [],
        has_sufficient_context: true,
        needs_clarification: false,
        pending_clarification: null,
        response_time_ms: 15,
      };
    };

    // First turn with long >50-char question updates session title to 50 chars & stores pendingClarification
    const longQuestion = 'Can you explain every single detail in the UTC Midnight Policy document uploaded recently?';
    const turn1 = await apiRequest(baseUrl, `/chat/sessions/${session._id.toString()}/messages`, {
      method: 'POST',
      token,
      body: {
        question: longQuestion,
        timeContext: { timeZone: 'Asia/Kolkata', locale: 'en-IN' },
      },
    });
    assert.equal(turn1.status, 200);
    assert.equal(captured[0].time_context.time_zone, 'Asia/Kolkata');
    assert.equal(captured[0].document_catalog[0].uploaded_local_date, '2026-12-02');

    const sessAfter1 = await ChatSession.findById(session._id).lean();
    assert.equal(sessAfter1.title, longQuestion.substring(0, 50));
    assert.equal(sessAfter1.messageCount, 2);
    assert.deepEqual(sessAfter1.pendingClarification, { intent: 'disambiguate', candidate_ids: ['d1'] });

    // Seed 10 more historical messages (total 12 messages in session) with explicit ordered timestamps
    const baseMs = Date.now() + 1000;
    for (let i = 1; i <= 10; i++) {
      await ChatMessage.create({
        session: session._id,
        role: i % 2 === 1 ? 'user' : 'assistant',
        content: `Historical turn message #${i}`,
        createdAt: new Date(baseMs + i * 100),
        updatedAt: new Date(baseMs + i * 100),
      });
    }

    // Second turn must forward ONLY last 10 messages in chronological order + pendingClarification + NY local date
    const turn2 = await apiRequest(baseUrl, `/chat/sessions/${session._id.toString()}/messages`, {
      method: 'POST',
      token,
      body: {
        question: 'The UTC Midnight Policy please',
        timeContext: { timeZone: 'America/New_York', locale: 'en-US' },
      },
    });
    assert.equal(turn2.status, 200);

    const payload2 = captured[1];
    assert.equal(payload2.document_catalog[0].uploaded_local_date, '2026-12-01');
    assert.deepEqual(payload2.pending_clarification, { intent: 'disambiguate', candidate_ids: ['d1'] });
    assert.equal(payload2.chat_history.length, 10);
    assert.equal(payload2.chat_history[0].content, 'Historical turn message #1');
    assert.equal(payload2.chat_history[9].content, 'Historical turn message #10');

    // pendingClarification cleared after turn2 resolves it; custom/truncated title preserved
    const sessAfter2 = await ChatSession.findById(session._id).lean();
    assert.equal(sessAfter2.pendingClarification, null);
    assert.equal(sessAfter2.title, longQuestion.substring(0, 50));
  });
} finally {
  aiServiceClient.chat = origAiChat;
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

console.log(`\nNode Chat Time & Errors Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
