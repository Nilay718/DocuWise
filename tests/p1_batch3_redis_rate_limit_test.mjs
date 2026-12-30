import assert from 'node:assert/strict';
import http from 'node:http';
import EventEmitter from 'node:events';
import express from '../server/node_modules/express/index.js';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/docuwise_rl_test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-value-at-least-32-chars!';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret-value-at-least-32!';
process.env.AI_SERVICE_API_KEY = process.env.AI_SERVICE_API_KEY || 'test-ai-service-key';

const { buildServerConfig } = await import('../server/src/config/index.js');
const {
  getRateLimitRedisClient,
  parseRedisConnectionOptions,
  closeRedisConnections,
} = await import('../server/src/config/redis.js');
const { createRateLimiters } = await import('../server/src/middleware/rateLimitMiddleware.js');

let passed = 0;
let failed = 0;

const runCase = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
};

const baseProdEnv = {
  NODE_ENV: 'production',
  MONGODB_URI: 'mongodb://mongodb:27017/docuwise',
  JWT_SECRET: 'prod-jwt-secret-key-with-at-least-32-chars',
  JWT_REFRESH_SECRET: 'prod-refresh-secret-key-at-least-32-chars!',
  AI_SERVICE_API_KEY: 'prod-ai-secret-key-value',
  CORS_ORIGIN: 'https://app.docuwise.example',
  QUEUE_DRIVER: 'bullmq',
  REDIS_URL: 'redis://redis:6379',
};

const baseDevEnv = {
  NODE_ENV: 'development',
  MONGODB_URI: 'mongodb://localhost:27017/docuwise',
  JWT_SECRET: 'dev-jwt-secret',
  JWT_REFRESH_SECRET: 'dev-refresh-secret',
};

class MockRateLimitRedisClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.status = 'ready';
    this.shouldFail = false;
    this.counters = new Map();
    this.quitCalled = false;
    this.loadCount = 0;
  }

  async call(...args) {
    if (this.shouldFail) {
      throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
    }
    const [rawCmd, ...rest] = args;
    const cmd = String(rawCmd).toUpperCase();

    if (cmd === 'SCRIPT' && String(rest[0]).toUpperCase() === 'LOAD') {
      this.loadCount += 1;
      const body = String(rest[1] || '');
      return body.includes('INCR') ? 'sha-incr' : 'sha-get';
    }

    if (cmd === 'EVALSHA') {
      const sha = rest[0];
      const key = rest[2];
      if (sha === 'sha-incr') {
        const windowMs = Number.parseInt(rest[4], 10) || 60000;
        const entry = this.counters.get(key) || { count: 0, expiresAt: Date.now() + windowMs };
        if (Date.now() > entry.expiresAt) {
          entry.count = 0;
          entry.expiresAt = Date.now() + windowMs;
        }
        entry.count += 1;
        this.counters.set(key, entry);
        return [entry.count, Math.max(1, entry.expiresAt - Date.now())];
      }
      if (sha === 'sha-get') {
        const entry = this.counters.get(key);
        if (!entry || Date.now() > entry.expiresAt) return [false, -2];
        return [entry.count, Math.max(1, entry.expiresAt - Date.now())];
      }
    }

    if (cmd === 'DECR') {
      const key = rest[0];
      const entry = this.counters.get(key);
      if (entry && entry.count > 0) entry.count -= 1;
      return entry?.count ?? 0;
    }

    if (cmd === 'DEL') {
      return this.counters.delete(rest[0]) ? 1 : 0;
    }

    return 'OK';
  }

  async quit() {
    this.quitCalled = true;
    this.status = 'end';
    this.emit('end');
    return 'OK';
  }

  disconnect() {
    this.status = 'end';
    this.emit('end');
  }
}

const listenApp = (app) =>
  new Promise((resolve) => {
    const srv = http.createServer(app);
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, baseUrl: `http://127.0.0.1:${srv.address().port}` }));
  });

const closeApp = (srv) => new Promise((resolve) => srv.close(resolve));

await runCase('1. Config validates distributed rate-limit store and production fail-closed guarantees', async () => {
  const prodCfg = buildServerConfig(baseProdEnv);
  assert.equal(prodCfg.rateLimit.store, 'redis');
  assert.equal(prodCfg.rateLimit.prefix, 'docuwise:rl:');
  assert.equal(prodCfg.rateLimit.failurePolicy.general, 'fail-open');
  assert.equal(prodCfg.rateLimit.failurePolicy.auth, 'fail-closed');
  assert.equal(prodCfg.rateLimit.failurePolicy.ai, 'fail-closed');

  const prefixCfg = buildServerConfig({ ...baseProdEnv, RATE_LIMIT_REDIS_PREFIX: 'custom:prefix' });
  assert.equal(prefixCfg.rateLimit.prefix, 'custom:prefix:');

  const testCfg = buildServerConfig({ ...baseDevEnv, NODE_ENV: 'test' });
  assert.equal(testCfg.rateLimit.store, 'memory');

  const explicitTestRedis = buildServerConfig({
    ...baseDevEnv,
    NODE_ENV: 'test',
    RATE_LIMIT_STORE: 'redis',
    REDIS_URL: 'redis://127.0.0.1:6379',
  });
  assert.equal(explicitTestRedis.rateLimit.store, 'redis');

  assert.throws(() => buildServerConfig({ ...baseProdEnv, RATE_LIMIT_STORE: 'memory' }), /RATE_LIMIT_STORE/);
  assert.throws(() => buildServerConfig({ ...baseProdEnv, RATE_LIMIT_AUTH_FAILURE_POLICY: 'fail-open' }), /RATE_LIMIT_AUTH_FAILURE_POLICY/);
  assert.throws(() => buildServerConfig({ ...baseProdEnv, RATE_LIMIT_AI_FAILURE_POLICY: 'fail-open' }), /RATE_LIMIT_AI_FAILURE_POLICY/);
  assert.throws(() => buildServerConfig({ ...baseProdEnv, RATE_LIMIT_REDIS_PREFIX: 'bad prefix!' }), /RATE_LIMIT_REDIS_PREFIX/);
});

await runCase('2. Rate-limit Redis client enforces fail-fast options without altering BullMQ parser contract', async () => {
  const bullmqOpts = parseRedisConnectionOptions('redis://127.0.0.1:6379', { maxRetriesPerRequest: 5 });
  assert.equal(bullmqOpts.maxRetriesPerRequest, null);

  let capturedOptions = null;
  class CapturingMock extends MockRateLimitRedisClient {
    constructor(opts) {
      super(opts);
      capturedOptions = opts;
    }
  }

  const clientA = getRateLimitRedisClient({
    redisUrl: 'redis://127.0.0.1:6379/2',
    ClientClass: CapturingMock,
  });
  const clientB = getRateLimitRedisClient({
    redisUrl: 'redis://127.0.0.1:6379/2',
    ClientClass: CapturingMock,
  });

  assert.equal(clientA, clientB, 'Rate limiters must reuse a single shared Redis client');
  assert.equal(capturedOptions.enableOfflineQueue, false);
  assert.equal(capturedOptions.maxRetriesPerRequest, 1);
  assert.equal(capturedOptions.commandTimeout, 2000);
  assert.equal(capturedOptions.connectTimeout, 2000);
  assert.equal(capturedOptions.db, 2);

  await closeRedisConnections({ timeoutMs: 1000 });
  assert.equal(clientA.quitCalled, true);
});

await runCase('3. Explicit Redis failure policies (general fail-open, auth/ai fail-closed) and automatic recovery', async () => {
  const mockRedis = new MockRateLimitRedisClient();
  const limiters = createRateLimiters({
    storeType: 'redis',
    redisClient: mockRedis,
    rateLimitConfig: {
      forceActive: true,
      prefix: 'test:rl:failure:',
      windowMs: 60000,
      max: 20,
      authWindowMs: 60000,
      authMax: 2,
      aiWindowMs: 60000,
      aiMax: 2,
    },
  });

  const app = express();
  app.use(limiters.generalLimiter);
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
  app.post('/api/auth/login', limiters.authLimiter, (req, res) => res.json({ success: true }));
  app.post(
    '/api/documents',
    (req, res, next) => {
      req.user = { _id: req.headers['x-mock-user'] || 'user-1' };
      next();
    },
    limiters.aiLimiter,
    (req, res) => res.status(201).json({ success: true })
  );

  const { server, baseUrl } = await listenApp(app);
  try {
    // Healthy state: auth hits 1, 2 -> 200, hit 3 -> 429 JSON + Retry-After + RateLimit headers
    const auth1 = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST' });
    assert.equal(auth1.status, 200);
    assert.ok(auth1.headers.get('ratelimit-limit'), 'RateLimit-Limit header expected');
    assert.equal(auth1.headers.get('ratelimit-remaining'), '1');

    const auth2 = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST' });
    assert.equal(auth2.status, 200);

    const auth3 = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST' });
    assert.equal(auth3.status, 429);
    assert.ok(auth3.headers.get('retry-after'), '429 response must include Retry-After');
    const auth3Body = await auth3.json();
    assert.equal(auth3Body.success, false);
    assert.equal(auth3Body.errorCode, 'RATE_LIMIT_EXCEEDED');

    // Simulate Redis connection drop
    mockRedis.shouldFail = true;

    const healthOutage = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthOutage.status, 200, 'generalLimiter must fail-open to keep healthcheck/API up');

    const authOutage = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST' });
    assert.equal(authOutage.status, 503, 'authLimiter must fail-closed (503) during Redis outage');
    assert.equal(authOutage.headers.get('retry-after'), '30');
    const authOutageBody = await authOutage.json();
    assert.equal(authOutageBody.errorCode, 'RATE_LIMIT_UNAVAILABLE');

    const aiOutage = await fetch(`${baseUrl}/api/documents`, { method: 'POST' });
    assert.equal(aiOutage.status, 503, 'aiLimiter must fail-closed (503) during Redis outage');
    const aiOutageBody = await aiOutage.json();
    assert.equal(aiOutageBody.errorCode, 'RATE_LIMIT_UNAVAILABLE');

    // Redis recovers -> user quotas continue working immediately
    mockRedis.shouldFail = false;

    const docUser1A = await fetch(`${baseUrl}/api/documents`, {
      method: 'POST',
      headers: { 'x-mock-user': 'user-a' },
    });
    const docUser1B = await fetch(`${baseUrl}/api/documents`, {
      method: 'POST',
      headers: { 'x-mock-user': 'user-a' },
    });
    const docUser1C = await fetch(`${baseUrl}/api/documents`, {
      method: 'POST',
      headers: { 'x-mock-user': 'user-a' },
    });
    const docUser2A = await fetch(`${baseUrl}/api/documents`, {
      method: 'POST',
      headers: { 'x-mock-user': 'user-b' },
    });

    assert.equal(docUser1A.status, 201);
    assert.equal(docUser1B.status, 201);
    assert.equal(docUser1C.status, 429);
    assert.equal(docUser2A.status, 201, 'Separate authenticated user must have independent AI quota');
  } finally {
    await closeApp(server);
  }
});

await runCase('4. Proxy IP handling ignores spoofed X-Forwarded-For when TRUST_PROXY=false and honors 1 trusted hop when TRUST_PROXY=1', async () => {
  const mockUntrustedRedis = new MockRateLimitRedisClient();
  const untrustedLimiters = createRateLimiters({
    storeType: 'redis',
    redisClient: mockUntrustedRedis,
    rateLimitConfig: {
      forceActive: true,
      prefix: 'test:rl:untrusted:',
      authWindowMs: 60000,
      authMax: 2,
    },
  });

  const directApp = express();
  directApp.set('trust proxy', false);
  directApp.post('/login', untrustedLimiters.authLimiter, (req, res) => res.json({ ip: req.ip }));

  const { server: s1, baseUrl: url1 } = await listenApp(directApp);
  try {
    const r1 = await fetch(`${url1}/login`, { method: 'POST', headers: { 'X-Forwarded-For': '198.51.100.10' } });
    const r2 = await fetch(`${url1}/login`, { method: 'POST', headers: { 'X-Forwarded-For': '198.51.100.11' } });
    const r3 = await fetch(`${url1}/login`, { method: 'POST', headers: { 'X-Forwarded-For': '198.51.100.12' } });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429, 'Spoofed X-Forwarded-For must NOT bypass rate limiting when TRUST_PROXY=false');
  } finally {
    await closeApp(s1);
  }

  const mockProxiedRedis = new MockRateLimitRedisClient();
  const proxiedLimiters = createRateLimiters({
    storeType: 'redis',
    redisClient: mockProxiedRedis,
    rateLimitConfig: {
      forceActive: true,
      prefix: 'test:rl:proxied:',
      authWindowMs: 60000,
      authMax: 2,
    },
  });

  const proxiedApp = express();
  proxiedApp.set('trust proxy', 1);
  proxiedApp.post('/login', proxiedLimiters.authLimiter, (req, res) => res.json({ ip: req.ip }));

  const { server: s2, baseUrl: url2 } = await listenApp(proxiedApp);
  try {
    const p1 = await fetch(`${url2}/login`, { method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.5' } });
    const p2 = await fetch(`${url2}/login`, { method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.5' } });
    const p3 = await fetch(`${url2}/login`, { method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.5' } });
    const otherIp = await fetch(`${url2}/login`, { method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.99' } });

    assert.equal(p1.status, 200);
    assert.equal(p2.status, 200);
    assert.equal(p3.status, 429);
    assert.equal(otherIp.status, 200, 'Distinct client IP behind trusted proxy hop must receive independent limit');
  } finally {
    await closeApp(s2);
  }
});

console.log('='.repeat(70));
console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('='.repeat(70));
if (failed > 0) process.exit(1);
