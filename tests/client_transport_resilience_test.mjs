/**
 * Isolated resilience tests for Node `aiServiceClient` and Frontend `axiosClient` interceptors (Phase 4, P1-3).
 * Uses an ephemeral local HTTP server, Axios mock adapter, and temporary localStorage/window shims.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

dotenv.config({ path: path.resolve('server/.env') });
process.env.AI_SERVICE_API_KEY = process.env.AI_SERVICE_API_KEY || 'test_p13_internal_key';

// Minimal browser globals BEFORE importing axiosClient
const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => { storage.set(k, String(v)); },
  removeItem: (k) => { storage.delete(k); },
  clear: () => { storage.clear(); },
};
globalThis.window = {
  location: { pathname: '/chat', href: '/chat' },
};

const aiServiceClient = (await import('../server/src/services/aiServiceClient.js')).default;
const axiosClientModule = await import('../client/src/api/axiosClient.js');
const axiosClient = axiosClientModule.default;
const clientAxios = (await import('../client/node_modules/axios/index.js')).default;

let passed = 0;
let failed = 0;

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

const origAiBaseUrl = aiServiceClient.client.defaults.baseURL;
const origAiKey = aiServiceClient.client.defaults.headers['X-Internal-API-Key'];
const origAdapter = axiosClient.defaults.adapter;
const origAxiosPost = clientAxios.post;

let stubMode = 'ok';
const receivedRequests = [];

const aiStub = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    receivedRequests.push({
      method: req.method,
      url: req.url,
      apiKey: req.headers['x-internal-api-key'],
    });
    if (stubMode === '500') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'AI internal error' }));
      return;
    }
    if (stubMode === 'delay') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true }));
        }
      }, 250);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, status: 'healthy', results: [], answer: 'ok', summary: 'sum' }));
  });
});

try {
  await new Promise((resolve) => aiStub.listen(0, '127.0.0.1', resolve));
  const stubBaseUrl = `http://127.0.0.1:${aiStub.address().port}`;
  aiServiceClient.client.defaults.baseURL = stubBaseUrl;
  aiServiceClient.client.defaults.headers['X-Internal-API-Key'] = 'test_p13_internal_key';

  await runCase('1. aiServiceClient attaches X-Internal-API-Key across all endpoints and propagates 500/timeout safely', async () => {
    stubMode = 'ok';
    receivedRequests.length = 0;

    await aiServiceClient.processDocument({ document_id: 'd1' });
    await aiServiceClient.search({ query: 'q' });
    await aiServiceClient.chat({ question: 'hi' });
    await aiServiceClient.summarize({ document_id: 'd1', text: 'abc' });
    await aiServiceClient.deleteDocument('d1');
    await aiServiceClient.cleanupUserData('u1', ['d1']);
    const healthOk = await aiServiceClient.health();
    assert.equal(healthOk.status, 'healthy');

    assert.equal(receivedRequests.length, 7);
    assert.ok(receivedRequests.every((r) => r.apiKey === 'test_p13_internal_key'));

    // HTTP 500 throws for operational methods; health() degrades safely
    stubMode = '500';
    await assert.rejects(() => aiServiceClient.processDocument({ document_id: 'd1' }));
    await assert.rejects(() => aiServiceClient.search({ query: 'q' }));
    await assert.rejects(() => aiServiceClient.chat({ question: 'hi' }));
    await assert.rejects(() => aiServiceClient.summarize({ document_id: 'd1', text: 'abc' }));
    await assert.rejects(() => aiServiceClient.deleteDocument('d1'));
    await assert.rejects(() => aiServiceClient.cleanupUserData('u1', ['d1']));

    const healthDown = await aiServiceClient.health();
    assert.equal(healthDown.status, 'unavailable');

    // Timeout (ECONNABORTED) propagates cleanly
    const origTimeout = aiServiceClient.client.defaults.timeout;
    aiServiceClient.client.defaults.timeout = 40;
    stubMode = 'delay';
    try {
      await assert.rejects(
        () => aiServiceClient.chat({ question: 'timeout check' }),
        (err) => err.code === 'ECONNABORTED'
      );
    } finally {
      aiServiceClient.client.defaults.timeout = origTimeout;
      stubMode = 'ok';
    }
  });

  await runCase('2. axiosClient injects Bearer token, refreshes once on 401, and clears auth + redirects on refresh failure', async () => {
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem('token', 'expired_access_1');
    globalThis.localStorage.setItem('refreshToken', 'valid_refresh_1');
    globalThis.window.location = { pathname: '/chat', href: '/chat' };

    let resourceCalls = 0;
    axiosClient.defaults.adapter = async (config) => {
      resourceCalls += 1;
      if (config.headers.Authorization === 'Bearer expired_access_1') {
        const err = new Error('Unauthorized');
        err.config = config;
        err.response = { status: 401, data: { message: 'Token expired' }, config };
        throw err;
      }
      return {
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
        data: { ok: true, usedToken: config.headers.Authorization },
      };
    };

    let refreshCalls = 0;
    clientAxios.post = async (url, body) => {
      refreshCalls += 1;
      assert.equal(url, '/api/auth/refresh');
      assert.equal(body.refreshToken, 'valid_refresh_1');
      return {
        data: {
          data: {
            accessToken: 'fresh_access_2',
            refreshToken: 'rotated_refresh_2',
          },
        },
      };
    };

    const okRes = await axiosClient.get('/documents');
    assert.equal(okRes.status, 200);
    assert.equal(okRes.data.usedToken, 'Bearer fresh_access_2');
    assert.equal(resourceCalls, 2);
    assert.equal(refreshCalls, 1);
    assert.equal(globalThis.localStorage.getItem('token'), 'fresh_access_2');
    assert.equal(globalThis.localStorage.getItem('refreshToken'), 'rotated_refresh_2');

    // /auth/login 401 must NOT trigger refresh
    axiosClient.defaults.adapter = async (config) => {
      const err = new Error('Bad credentials');
      err.config = config;
      err.response = { status: 401, data: { message: 'Invalid credentials' }, config };
      throw err;
    };
    await assert.rejects(() => axiosClient.post('/auth/login', { email: 'a@b.com', password: 'x' }));
    assert.equal(refreshCalls, 1);

    // Failed refresh with confirmed rejection clears storage and redirects to /login
    clientAxios.post = async () => {
      const err = new Error('Refresh token revoked');
      err.response = { status: 401, data: { errorCode: 'INVALID_REFRESH_TOKEN' } };
      throw err;
    };
    await assert.rejects(() => axiosClient.get('/documents'));
    assert.equal(globalThis.localStorage.getItem('token'), null);
    assert.equal(globalThis.localStorage.getItem('refreshToken'), null);
    assert.equal(globalThis.window.location.href, '/login');
  });

  await runCase('3. Five simultaneous 401 responses trigger exactly one refresh request and retry all 5 requests cleanly', async () => {
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem('token', 'expired_concurrent_access');
    globalThis.localStorage.setItem('refreshToken', 'concurrent_refresh_1');
    globalThis.window.location = { pathname: '/documents', href: '/documents' };

    let totalResourceAttempts = 0;
    axiosClient.defaults.adapter = async (config) => {
      totalResourceAttempts += 1;
      if (config.headers.Authorization === 'Bearer expired_concurrent_access') {
        const err = new Error('Unauthorized');
        err.config = config;
        err.response = { status: 401, data: { message: 'Token expired' }, config };
        throw err;
      }
      return {
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
        data: { ok: true, url: config.url, usedToken: config.headers.Authorization },
      };
    };

    let refreshCallCount = 0;
    clientAxios.post = async (url, body) => {
      refreshCallCount += 1;
      assert.equal(url, '/api/auth/refresh');
      assert.equal(body.refreshToken, 'concurrent_refresh_1');
      // Yield slightly so all 5 concurrent callers observe inFlightRefreshPromise
      await new Promise((r) => setTimeout(r, 30));
      return {
        data: {
          data: {
            accessToken: 'fresh_concurrent_access',
            refreshToken: 'fresh_concurrent_refresh',
          },
        },
      };
    };

    const results = await Promise.all([
      axiosClient.get('/documents?page=1'),
      axiosClient.get('/documents?page=2'),
      axiosClient.get('/documents?page=3'),
      axiosClient.get('/documents?page=4'),
      axiosClient.get('/documents?page=5'),
    ]);

    assert.equal(refreshCallCount, 1, 'Expected exactly 1 refresh POST for 5 concurrent 401s');
    assert.equal(totalResourceAttempts, 10, 'Expected 5 initial 401s + 5 successful retries');
    assert.ok(results.every((r) => r.status === 200 && r.data.usedToken === 'Bearer fresh_concurrent_access'));
    assert.equal(globalThis.localStorage.getItem('token'), 'fresh_concurrent_access');
    assert.equal(globalThis.localStorage.getItem('refreshToken'), 'fresh_concurrent_refresh');
  });

  await runCase('4. Transient network/503 refresh failure preserves tokens without redirect; no infinite retry loops', async () => {
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem('token', 'still_held_access');
    globalThis.localStorage.setItem('refreshToken', 'still_held_refresh');
    globalThis.window.location = { pathname: '/chat', href: '/chat' };

    let attempts = 0;
    axiosClient.defaults.adapter = async (config) => {
      attempts += 1;
      const err = new Error('Unauthorized');
      err.config = config;
      err.response = { status: 401, data: { message: 'Token expired' }, config };
      throw err;
    };

    clientAxios.post = async () => {
      const netErr = new Error('Network Error');
      netErr.isAxiosError = true;
      netErr.code = 'ERR_NETWORK';
      throw netErr;
    };

    await assert.rejects(() => axiosClient.get('/documents'), (err) => err.code === 'ERR_NETWORK');
    assert.equal(attempts, 1, 'Must not retry infinitely when refresh fails');
    assert.equal(globalThis.localStorage.getItem('token'), 'still_held_access');
    assert.equal(globalThis.localStorage.getItem('refreshToken'), 'still_held_refresh');
    assert.equal(globalThis.window.location.href, '/chat', 'Must not redirect to /login on transient network outage');
  });
} finally {
  aiServiceClient.client.defaults.baseURL = origAiBaseUrl;
  if (origAiKey) {
    aiServiceClient.client.defaults.headers['X-Internal-API-Key'] = origAiKey;
  } else {
    delete aiServiceClient.client.defaults.headers['X-Internal-API-Key'];
  }
  axiosClient.defaults.adapter = origAdapter;
  clientAxios.post = origAxiosPost;
  delete globalThis.localStorage;
  delete globalThis.window;
  await new Promise((resolve) => aiStub.close(resolve));
}

console.log(`\nClient Transport Resilience Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
