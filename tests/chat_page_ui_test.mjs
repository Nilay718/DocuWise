/**
 * Frontend unit & Vite SSR checks for ChatPage error classification vs Insufficient Evidence.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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
  const chatMod = await vite.ssrLoadModule('/src/pages/ChatPage.jsx');
  const formattersMod = await vite.ssrLoadModule('/src/utils/formatters.js');
  const ChatPage = chatMod.default;
  const {
    extractChatErrorState,
    isProcessingErrorMessage,
    buildMessageTimeline,
    applyTurnToSessionList,
  } = chatMod;
  const {
    getLocalDateKey,
    formatChatMessageTime,
    formatChatDateSeparator,
    formatSidebarActivity,
  } = formattersMod;

  // 1. 503, 504, network error, and internal errors map cleanly with retryable=true and no leaked stack
  const err503 = extractChatErrorState(
    {
      response: {
        status: 503,
        data: { errorCode: 'AI_PROVIDER_UNAVAILABLE', message: 'The AI service is temporarily unavailable. Please try again in a moment.' },
      },
    },
    'What does ChatterBox do?'
  );
  assert.equal(err503.errorCode, 'AI_PROVIDER_UNAVAILABLE');
  assert.equal(err503.retryable, true);
  assert.equal(err503.question, 'What does ChatterBox do?');
  assert.ok(err503.message.includes('temporarily unavailable'));

  const err504 = extractChatErrorState(
    { response: { status: 504, data: { errorCode: 'AI_PROVIDER_TIMEOUT' } } },
    'Architecture?'
  );
  assert.equal(err504.errorCode, 'AI_PROVIDER_TIMEOUT');
  assert.ok(err504.message.includes('timed out'));

  const errUnexpected = extractChatErrorState(
    { response: { status: 500, data: { message: 'TypeError at raw internal path' } } },
    'Query'
  );
  assert.equal(errUnexpected.errorCode, 'AI_PROCESSING_ERROR');
  assert.ok(!errUnexpected.message.includes('TypeError'));

  // 2. Genuine Insufficient Evidence is distinguished from processing errors
  assert.equal(
    isProcessingErrorMessage({
      role: 'assistant',
      content: 'The uploaded documents do not contain enough information to answer this question.',
      metadata: { has_sufficient_context: false },
    }),
    false
  );
  assert.equal(
    isProcessingErrorMessage({
      role: 'assistant',
      content: 'I encountered an error while processing your question. Please try again.',
      metadata: { has_sufficient_context: false },
    }),
    true
  );
  assert.equal(
    isProcessingErrorMessage({
      role: 'assistant',
      content: 'Matched fact [Source 1].',
      metadata: { has_sufficient_context: true },
    }),
    false
  );

  // 3. Vite SSR render of ChatPage succeeds cleanly
  const React = reactMod.default;
  const { MemoryRouter } = routerMod;
  const html = reactDomServer.renderToStaticMarkup(
    React.createElement(MemoryRouter, { initialEntries: ['/chat'] }, React.createElement(ChatPage))
  );
  assert.ok(html.includes('New chat') && html.includes('Select chat session'));

  // 4. Phase 1 Date separators, message timestamps, timezone boundaries, and missing dates
  const nowIst = new Date('2026-12-03T10:00:00+05:30');
  // 2026-12-02T19:30:00Z is 2026-12-03 01:00 AM in Asia/Kolkata (Today) vs 2026-12-02 in UTC (Yesterday)
  const lateNightUtc = '2026-12-02T19:30:00.000Z';
  assert.equal(getLocalDateKey(lateNightUtc, 'Asia/Kolkata'), '2026-12-03');
  assert.equal(getLocalDateKey(lateNightUtc, 'UTC'), '2026-12-02');
  assert.equal(formatChatDateSeparator(lateNightUtc, { now: nowIst, timeZone: 'Asia/Kolkata', locale: 'en-US' }), 'Today');
  assert.equal(formatChatDateSeparator(lateNightUtc, { now: new Date('2026-12-03T10:00:00Z'), timeZone: 'UTC', locale: 'en-US' }), 'Yesterday');

  // Older dates (same year vs prior year)
  const olderSameYear = formatChatDateSeparator('2026-11-28T12:00:00+05:30', {
    now: nowIst,
    timeZone: 'Asia/Kolkata',
    locale: 'en-US',
  });
  assert.ok(olderSameYear.includes('Nov') && olderSameYear.includes('28'), `Expected weekday/date for Nov 28, got ${olderSameYear}`);
  const olderPrevYear = formatChatDateSeparator('2025-11-28T12:00:00+05:30', {
    now: nowIst,
    timeZone: 'Asia/Kolkata',
    locale: 'en-US',
  });
  assert.ok(olderPrevYear.includes('2025'), `Expected year for cross-year date, got ${olderPrevYear}`);

  // Missing / invalid timestamps fail gracefully without throwing or rendering 'Invalid Date'
  for (const bad of [null, undefined, '', 'not-a-date', new Date('invalid')]) {
    assert.equal(getLocalDateKey(bad, 'Asia/Kolkata'), '');
    assert.equal(formatChatMessageTime(bad, { timeZone: 'Asia/Kolkata', locale: 'en-US' }), '');
    assert.equal(formatChatDateSeparator(bad, { now: nowIst, timeZone: 'Asia/Kolkata', locale: 'en-US' }), '');
    assert.equal(formatSidebarActivity(bad, { now: nowIst, timeZone: 'Asia/Kolkata', locale: 'en-US' }), '');
  }

  // Timeline grouping preserves order, merges same local day, and isolates missing timestamps
  const timeline = buildMessageTimeline(
    [
      { _id: 'm1', role: 'user', content: 'Old Q', createdAt: '2026-12-01T14:00:00+05:30' },
      { _id: 'm2', role: 'assistant', content: 'Old A', createdAt: '2026-12-01T14:05:00+05:30' },
      { _id: 'm_bad', role: 'assistant', content: 'Missing TS', createdAt: null },
      { _id: 'm3', role: 'user', content: 'Yesterday Q', createdAt: '2026-12-02T09:00:00+05:30' },
      { _id: 'm4', role: 'user', content: 'Today Q', createdAt: lateNightUtc },
    ],
    { now: nowIst, timeZone: 'Asia/Kolkata', locale: 'en-US' }
  );
  assert.equal(timeline.map((t) => t.dateLabel).join('|'), 'Tue, Dec 1|||Yesterday|Today');
  assert.ok(timeline[0].timeLabel.length > 0 && timeline[2].timeLabel === '' && timeline[4].timeLabel.length > 0);

  // 5. Sidebar compact relative activity (Today -> time, Yesterday -> Yesterday, older -> short date)
  const sidebarToday = formatSidebarActivity('2026-12-03T09:15:00+05:30', {
    now: nowIst,
    timeZone: 'Asia/Kolkata',
    locale: 'en-US',
  });
  assert.ok(sidebarToday.includes('9:15'), `Expected compact time for Today, got ${sidebarToday}`);
  assert.equal(
    formatSidebarActivity('2026-12-02T18:00:00+05:30', { now: nowIst, timeZone: 'Asia/Kolkata', locale: 'en-US' }),
    'Yesterday'
  );
  const sidebarOlder = formatSidebarActivity('2026-11-27T18:00:00+05:30', {
    now: nowIst,
    timeZone: 'Asia/Kolkata',
    locale: 'en-US',
  });
  assert.ok(sidebarOlder.includes('Nov') && sidebarOlder.includes('27'), `Expected Nov 27 for older session, got ${sidebarOlder}`);

  // 6. Session list state updater increments messageCount on both initial and follow-up turns
  const t1 = new Date('2026-12-03T10:00:00Z');
  const t2 = new Date('2026-12-03T10:01:00Z');
  let sessionList = [
    { _id: 's1', title: 'New Chat', messageCount: 0, lastMessageAt: null },
    { _id: 's2', title: 'Other Thread', messageCount: 4, lastMessageAt: t1 },
  ];
  sessionList = applyTurnToSessionList(sessionList, 's1', 'First question about project deadlines exceeding fifty chars', t1);
  assert.equal(sessionList[0].messageCount, 2);
  assert.equal(sessionList[0].title, 'First question about project deadlines exceeding fifty chars'.substring(0, 50));
  assert.equal(sessionList[0].lastMessageAt, t1);
  assert.equal(sessionList[1].messageCount, 4);

  sessionList = applyTurnToSessionList(sessionList, 's1', 'Follow-up question', t2);
  assert.equal(sessionList[0].messageCount, 4, 'Follow-up send must also increment messageCount by 2');
  assert.equal(sessionList[0].title, 'First question about project deadlines exceeding fifty chars'.substring(0, 50));
  assert.equal(sessionList[0].lastMessageAt, t2);
} finally {
  await vite.close();
}

console.log('PASS: ChatPage error classification, abstention separation, timestamps, separators, sidebar activity, timezone boundaries, and SSR checks');
