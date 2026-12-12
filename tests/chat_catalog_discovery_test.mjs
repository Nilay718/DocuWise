/**
 * Isolated integration test verifying ChatService passes a compact,
 * owner-scoped document_catalog (excluding failed and other users' docs).
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

dotenv.config({ path: path.resolve('server/.env') });
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_chat_catalog';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_refresh_secret_chat_catalog';

const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;
const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const ChatSession = (await import('../server/src/models/ChatSession.js')).default;
const ChatMessage = (await import('../server/src/models/ChatMessage.js')).default;
const aiServiceClient = (await import('../server/src/services/aiServiceClient.js')).default;
const chatService = (await import('../server/src/services/chatService.js')).default;
const { chatMessageSchema } = await import('../server/src/utils/validators.js');
const { resolveServerTimeContext, formatLocalDateKey } = await import('../server/src/utils/timeContext.js');

let capturedChatPayload = null;
let stubMode = 'ok';
const stubServer = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (req.url === '/chat') {
      capturedChatPayload = body;
      if (stubMode === '503') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error_code: 'AI_PROVIDER_UNAVAILABLE', error: 'Service busy' }));
        return;
      }
      if (stubMode === '504') {
        res.writeHead(504, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error_code: 'AI_PROVIDER_TIMEOUT', error: 'Timed out' }));
        return;
      }
      if (stubMode === '500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error_code: 'AI_PROCESSING_ERROR', error: 'Unexpected internal detail' }));
        return;
      }
      if (stubMode === 'insufficient') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          answer: 'The uploaded documents do not contain sufficient information.',
          sources: [],
          has_sufficient_context: false,
          response_time_ms: 15,
        }));
        return;
      }
      const firstId = body.allowed_document_ids?.[0] || '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        answer: 'Matched document [Source 1].',
        sources: firstId ? [{
          document_id: firstId,
          document_title: 'Document',
          page_number: 1,
          chunk_text: 'Sample chunk',
          relevance_score: 0.88,
          ocr_quality_warning: false,
        }] : [],
        has_sufficient_context: Boolean(firstId),
        response_time_ms: 10,
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
});

await new Promise((resolve) => stubServer.listen(0, '127.0.0.1', resolve));
const stubPort = stubServer.address().port;
const origBaseUrl = aiServiceClient.client.defaults.baseURL;
aiServiceClient.client.defaults.baseURL = `http://127.0.0.1:${stubPort}`;

const mongoServer = await MongoMemoryServer.create();
await mongoose.connect(mongoServer.getUri());

try {
  const user1 = await User.create({
    name: 'User One',
    email: 'u1_catalog@test.local',
    passwordHash: 'TestPass123!',
    role: 'user',
  });
  const user2 = await User.create({
    name: 'User Two',
    email: 'u2_catalog@test.local',
    passwordHash: 'TestPass123!',
    role: 'user',
  });

  const petCreatedAt = new Date('2026-12-02T19:30:00.000Z');
  const petDoc = await Document.create({
    owner: user1._id,
    originalFilename: 'PET Registration.pdf',
    storedFilename: 'pet.pdf',
    filePath: '/tmp/pet.pdf',
    fileType: 'pdf',
    title: 'PET Registration',
    predictedCategory: 'Administrative',
    status: 'processed',
    createdAt: petCreatedAt,
    metadata: {
      extracted_title: 'UPSSSC PET Form',
      keywords: ['PET', 'UPSSSC', 'Registration'],
      summary_snippet: 'UPSSSC Preliminary Eligibility Test registration form.',
    },
  });

  await Document.create({
    owner: user1._id,
    originalFilename: 'Broken.pdf',
    storedFilename: 'broken.pdf',
    filePath: '/tmp/broken.pdf',
    fileType: 'pdf',
    title: 'Broken Doc',
    status: 'failed',
  });

  await Document.create({
    owner: user2._id,
    originalFilename: 'U2_Aadhaar.pdf',
    storedFilename: 'u2.pdf',
    filePath: '/tmp/u2.pdf',
    fileType: 'pdf',
    title: 'U2 Aadhaar',
    predictedCategory: 'Legal',
    status: 'processed',
    metadata: {
      keywords: ['Aadhaar'],
      summary_snippet: 'User 2 Aadhaar card',
    },
  });

  const session = await ChatSession.create({ user: user1._id, title: 'New Chat' });
  await chatService.sendMessage(session._id, user1._id, 'user', 'Government exam documents');

  assert(capturedChatPayload, 'AI /chat endpoint was not called');
  const catalog = capturedChatPayload.document_catalog;
  assert(Array.isArray(catalog) && catalog.length === 1, `Expected 1 valid owned catalog item, got ${JSON.stringify(catalog)}`);
  assert.equal(catalog[0].document_id, petDoc._id.toString());
  assert.equal(catalog[0].title, 'PET Registration');
  assert.equal(catalog[0].filename, 'PET Registration.pdf');
  assert.equal(catalog[0].category, 'Administrative');
  assert.deepEqual(catalog[0].keywords, ['PET', 'UPSSSC', 'Registration']);
  assert.equal(catalog[0].summary_snippet, 'UPSSSC Preliminary Eligibility Test registration form.');
  assert.equal(catalog[0].uploaded_at, petCreatedAt.toISOString());
  assert.equal(catalog[0].uploaded_local_date, '2026-12-03');
  assert.equal(capturedChatPayload.time_context.time_zone, 'Asia/Kolkata');

  // Phase 2: chatMessageSchema validation (valid, absent, invalid timeZone/locale, spoofed server date)
  assert.equal(chatMessageSchema.validate({ question: 'Hello' }).error, undefined);
  assert.equal(
    chatMessageSchema.validate({ question: 'Hello', timeContext: { timeZone: 'America/New_York', locale: 'en-US' } }).error,
    undefined
  );
  assert.ok(chatMessageSchema.validate({ question: 'Hello', timeContext: { timeZone: 'Mars/Olympus' } }).error);
  assert.ok(chatMessageSchema.validate({ question: 'Hello', timeContext: { timeZone: 123 } }).error);
  assert.ok(chatMessageSchema.validate({ question: 'Hello', timeContext: { timeZone: 'A'.repeat(101) } }).error);
  assert.ok(chatMessageSchema.validate({ question: 'Hello', timeContext: { locale: 'bad_locale_$$$' } }).error);
  assert.ok(
    chatMessageSchema.validate({ question: 'Hello', timeContext: { timeZone: 'Asia/Kolkata', local_date: '1999-01-01' } }).error
  );

  // Phase 2: resolveServerTimeContext timezone validation, server clock enforcement & Asia/Kolkata fallback
  const fixedNow = new Date('2026-12-02T19:30:00.000Z');
  const istCtx = resolveServerTimeContext({ timeZone: 'Invalid/Zone', locale: 'bad_loc' }, fixedNow);
  assert.deepEqual(istCtx, {
    utc_timestamp: '2026-12-02T19:30:00.000Z',
    local_date: '2026-12-03',
    weekday: 'Thursday',
    local_time: '01:00:00',
    time_zone: 'Asia/Kolkata',
    locale: 'en-US',
  });
  const nyCtx = resolveServerTimeContext({ timeZone: 'America/New_York', locale: 'en-US' }, fixedNow);
  assert.equal(nyCtx.local_date, '2026-12-02');
  assert.equal(nyCtx.weekday, 'Wednesday');
  assert.equal(nyCtx.local_time, '14:30:00');
  assert.equal(formatLocalDateKey(petCreatedAt, 'America/New_York'), '2026-12-02');

  // Phase 2: Send second turn in America/New_York -> verifies NY catalog local date + created_at in chat_history
  await chatService.sendMessage(session._id, user1._id, 'user', 'Follow-up in NY timezone', [], {
    timeZone: 'America/New_York',
    locale: 'en-US',
  });
  assert.equal(capturedChatPayload.time_context.time_zone, 'America/New_York');
  assert.equal(capturedChatPayload.document_catalog[0].uploaded_at, '2026-12-02T19:30:00.000Z');
  assert.equal(capturedChatPayload.document_catalog[0].uploaded_local_date, '2026-12-02');
  assert.equal(capturedChatPayload.chat_history.length, 2);
  assert.equal(capturedChatPayload.chat_history[0].role, 'user');
  assert.equal(capturedChatPayload.chat_history[1].role, 'assistant');
  assert.ok(
    typeof capturedChatPayload.chat_history[0].created_at === 'string' &&
    !Number.isNaN(Date.parse(capturedChatPayload.chat_history[0].created_at))
  );
  assert.ok(
    typeof capturedChatPayload.chat_history[1].created_at === 'string' &&
    !Number.isNaN(Date.parse(capturedChatPayload.chat_history[1].created_at))
  );

  const msgCountBeforeErrors = await ChatMessage.countDocuments({ session: session._id });
  assert.equal(msgCountBeforeErrors, 4);

  // Provider 503, timeout 504, and 500 must throw structured ApiError and persist ZERO new messages
  for (const [mode, expectedStatus, expectedCode] of [
    ['503', 503, 'AI_PROVIDER_UNAVAILABLE'],
    ['504', 504, 'AI_PROVIDER_TIMEOUT'],
    ['500', 502, 'AI_PROCESSING_ERROR'],
  ]) {
    stubMode = mode;
    await assert.rejects(
      () => chatService.sendMessage(session._id, user1._id, 'user', 'Should fail cleanly'),
      (err) => err.statusCode === expectedStatus && err.errorCode === expectedCode && !err.message.includes('internal detail')
    );
    assert.equal(
      await ChatMessage.countDocuments({ session: session._id }),
      msgCountBeforeErrors,
      `Failed turn (${mode}) must not persist assistant or orphan user messages`
    );
  }

  // Genuine insufficient evidence still succeeds and persists with has_sufficient_context=false
  stubMode = 'insufficient';
  const insuffTurn = await chatService.sendMessage(session._id, user1._id, 'user', 'Unrelated question');
  assert.equal(insuffTurn.assistantMessage.metadata.has_sufficient_context, false);
  assert.equal(await ChatMessage.countDocuments({ session: session._id }), msgCountBeforeErrors + 2);

  console.log('PASS: ChatService catalog filtering, error non-persistence (503/504/500), and genuine abstention checks');
} finally {
  aiServiceClient.client.defaults.baseURL = origBaseUrl;
  await mongoose.disconnect();
  await mongoServer.stop();
  await new Promise((resolve) => stubServer.close(resolve));
}
