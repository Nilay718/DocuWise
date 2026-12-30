import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import express from '../server/node_modules/express/index.js';

const LIVE_REDIS_URL = process.env.LIVE_REDIS_URL || 'redis://127.0.0.1:16379';
const CONTAINER_NAME = process.env.LIVE_REDIS_CONTAINER || 'docuwise-rl-test-redis';
const OUTAGE_MODE = process.env.LIVE_REDIS_OUTAGE_MODE || (process.env.CI === 'true' ? 'client-pause' : 'docker');
const PREFIX = `docuwise:rl:live:${Date.now()}:`;

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://localhost:27017/docuwise_rl_live_test';
process.env.JWT_SECRET = 'live-test-jwt-secret-key-at-least-32-chars!';
process.env.JWT_REFRESH_SECRET = 'live-test-refresh-secret-key-at-least-32!';
process.env.AI_SERVICE_API_KEY = 'live-test-ai-service-key';
process.env.REDIS_URL = LIVE_REDIS_URL;

const { getRateLimitRedisClient, closeRedisConnections } = await import('../server/src/config/redis.js');
const { createRateLimiters } = await import('../server/src/middleware/rateLimitMiddleware.js');

const waitForRedisReady = async (client, timeoutMs = 10000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const pong = await client.ping();
      if (pong === 'PONG') return;
    } catch {
      // Wait for reconnect
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Redis client did not become ready within ${timeoutMs}ms`);
};

const createReplicaApp = ({ redisClient, trustProxy = false, limits = {} }) => {
  const limiters = createRateLimiters({
    storeType: 'redis',
    redisClient,
    rateLimitConfig: {
      forceActive: true,
      prefix: PREFIX,
      windowMs: 60000,
      max: limits.generalMax || 50,
      authWindowMs: 60000,
      authMax: limits.authMax || 3,
      aiWindowMs: 60000,
      aiMax: limits.aiMax || 2,
    },
  });

  const app = express();
  app.set('trust proxy', trustProxy);
  app.use(limiters.generalLimiter);
  app.get('/api/health', (req, res) => res.json({ status: 'ok', ip: req.ip }));
  app.post('/api/auth/login', limiters.authLimiter, (req, res) => res.json({ success: true, ip: req.ip }));
  app.post(
    '/api/documents',
    (req, res, next) => {
      if (req.headers['x-test-user']) {
        req.user = { _id: String(req.headers['x-test-user']) };
      }
      next();
    },
    limiters.aiLimiter,
    (req, res) => res.status(201).json({ success: true })
  );
  app.get(
    '/api/search',
    (req, res, next) => {
      if (req.headers['x-test-user']) {
        req.user = { _id: String(req.headers['x-test-user']) };
      }
      next();
    },
    limiters.aiLimiter,
    (req, res) => res.json({ success: true, results: [] })
  );

  return app;
};

const listenApp = (app) =>
  new Promise((resolve) => {
    const srv = http.createServer(app);
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, url: `http://127.0.0.1:${srv.address().port}` }));
  });

const closeApp = (srv) => new Promise((resolve) => srv.close(resolve));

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

const clientA = getRateLimitRedisClient({ name: 'replica-a', redisUrl: LIVE_REDIS_URL, reuseSingleton: false });
const clientB = getRateLimitRedisClient({ name: 'replica-b', redisUrl: LIVE_REDIS_URL, reuseSingleton: false });
const proxyClientA = getRateLimitRedisClient({ name: 'proxy-replica-a', redisUrl: LIVE_REDIS_URL, reuseSingleton: false });
const proxyClientB = getRateLimitRedisClient({ name: 'proxy-replica-b', redisUrl: LIVE_REDIS_URL, reuseSingleton: false });

await Promise.all([
  waitForRedisReady(clientA),
  waitForRedisReady(clientB),
  waitForRedisReady(proxyClientA),
  waitForRedisReady(proxyClientB),
]);

try {
  await runCase('1. Two independent Express instances share auth, AI, and general limits in live Redis', async () => {
    const appA = createReplicaApp({ redisClient: clientA, trustProxy: false, limits: { generalMax: 20, authMax: 3, aiMax: 2 } });
    const appB = createReplicaApp({ redisClient: clientB, trustProxy: false, limits: { generalMax: 20, authMax: 3, aiMax: 2 } });
    const repA = await listenApp(appA);
    const repB = await listenApp(appB);

    try {
      // Auth shared across instances (authMax=3)
      const a1 = await fetch(`${repA.url}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-For': '10.0.0.1' } });
      const a2 = await fetch(`${repB.url}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-For': '10.0.0.2' } });
      const a3 = await fetch(`${repA.url}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-For': '10.0.0.3' } });
      const a4 = await fetch(`${repB.url}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-For': '10.0.0.4' } });

      assert.equal(a1.status, 200);
      assert.equal(a1.headers.get('ratelimit-remaining'), '2');
      assert.equal(a2.status, 200);
      assert.equal(a2.headers.get('ratelimit-remaining'), '1');
      assert.equal(a3.status, 200);
      assert.equal(a3.headers.get('ratelimit-remaining'), '0');
      assert.equal(a4.status, 429, 'Spoofed XFF with trustProxy=false + shared limit across instances must return 429');
      assert.ok(a4.headers.get('retry-after'), '429 must include Retry-After');
      const a4Body = await a4.json();
      assert.equal(a4Body.errorCode, 'RATE_LIMIT_EXCEEDED');

      // AI shared across upload + search + replicas per user, independent across users
      const u1a = await fetch(`${repA.url}/api/documents`, { method: 'POST', headers: { 'x-test-user': 'u-alpha' } });
      const u1b = await fetch(`${repB.url}/api/search?q=hi`, { headers: { 'x-test-user': 'u-alpha' } });
      const u1c = await fetch(`${repA.url}/api/search?q=blocked`, { headers: { 'x-test-user': 'u-alpha' } });
      const u2a = await fetch(`${repB.url}/api/documents`, { method: 'POST', headers: { 'x-test-user': 'u-beta' } });

      assert.equal(u1a.status, 201);
      assert.equal(u1b.status, 200);
      assert.equal(u1c.status, 429);
      assert.equal(u2a.status, 201, 'Independent user must have separate shared AI quota');
    } finally {
      await Promise.all([closeApp(repA.server), closeApp(repB.server)]);
    }
  });

  await runCase('2. Independent client IPs behind trusted proxy hop share quotas across two instances', async () => {
    const appA = createReplicaApp({ redisClient: proxyClientA, trustProxy: 1, limits: { generalMax: 50, authMax: 2 } });
    const appB = createReplicaApp({ redisClient: proxyClientB, trustProxy: 1, limits: { generalMax: 50, authMax: 2 } });
    const repA = await listenApp(appA);
    const repB = await listenApp(appB);

    try {
      const p1 = await fetch(`${repA.url}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.10' } });
      const p2 = await fetch(`${repB.url}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.10' } });
      const p3 = await fetch(`${repA.url}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.10' } });
      const otherIp = await fetch(`${repB.url}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.20' } });

      assert.equal(p1.status, 200);
      assert.equal(p2.status, 200);
      assert.equal(p3.status, 429);
      assert.equal(otherIp.status, 200);
    } finally {
      await Promise.all([closeApp(repA.server), closeApp(repB.server)]);
    }
  });

  await runCase('3. Real Redis outage triggers fail-open (general) & fail-closed (auth/AI), and recovers cleanly', async () => {
    const appA = createReplicaApp({ redisClient: clientA, trustProxy: 1, limits: { generalMax: 50, authMax: 2, aiMax: 2 } });
    const appB = createReplicaApp({ redisClient: clientB, trustProxy: 1, limits: { generalMax: 50, authMax: 2, aiMax: 2 } });
    const repA = await listenApp(appA);
    const repB = await listenApp(appB);

    try {
      if (OUTAGE_MODE === 'client-pause') {
        // Pause all Redis commands on an isolated admin connection so general (2s+2s) + auth/ai (2s+2s) commandTimeouts expire within the pause
        const adminClient = getRateLimitRedisClient({ name: 'pause-admin', redisUrl: LIVE_REDIS_URL, reuseSingleton: false });
        await waitForRedisReady(adminClient, 5000);
        await adminClient.call('CLIENT', 'PAUSE', '10000', 'ALL');

        const [healthOutage, authOutage, aiOutage] = await Promise.all([
          fetch(`${repA.url}/api/health`, { headers: { 'X-Forwarded-For': '198.51.100.55' } }),
          fetch(`${repB.url}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-For': '198.51.100.55' } }),
          fetch(`${repA.url}/api/search?q=test`, { headers: { 'X-Forwarded-For': '198.51.100.55', 'x-test-user': 'u-restart' } }),
        ]);

        assert.equal(healthOutage.status, 200, 'generalLimiter must fail open during Redis timeout outage');
        assert.equal(authOutage.status, 503, 'authLimiter must fail closed (503) during Redis timeout outage');
        assert.equal(authOutage.headers.get('retry-after'), '30');
        assert.equal((await authOutage.json()).errorCode, 'RATE_LIMIT_UNAVAILABLE');
        assert.equal(aiOutage.status, 503, 'aiLimiter must fail closed (503) during Redis timeout outage');
        assert.equal(aiOutage.headers.get('retry-after'), '30');

        // Wait for Redis CLIENT PAUSE window to expire automatically and verify recovery
        await new Promise((r) => setTimeout(r, 3000));
        await Promise.all([waitForRedisReady(clientA, 15000), waitForRedisReady(clientB, 15000)]);
      } else {
        // Stop live Redis container
        execFileSync('docker', ['stop', CONTAINER_NAME], { stdio: 'ignore' });
        await new Promise((r) => setTimeout(r, 300));

        const healthOutage = await fetch(`${repA.url}/api/health`, { headers: { 'X-Forwarded-For': '198.51.100.55' } });
        assert.equal(healthOutage.status, 200, 'generalLimiter must fail open during Redis container outage');

        const authOutage = await fetch(`${repB.url}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-For': '198.51.100.55' } });
        assert.equal(authOutage.status, 503, 'authLimiter must fail closed (503) during Redis container outage');
        assert.equal((await authOutage.json()).errorCode, 'RATE_LIMIT_UNAVAILABLE');

        const aiOutage = await fetch(`${repA.url}/api/search?q=test`, { headers: { 'X-Forwarded-For': '198.51.100.55', 'x-test-user': 'u-restart' } });
        assert.equal(aiOutage.status, 503, 'aiLimiter must fail closed (503) during Redis container outage');

        // Restart live Redis container and wait for reconnect
        execFileSync('docker', ['start', CONTAINER_NAME], { stdio: 'ignore' });
        await Promise.all([waitForRedisReady(clientA, 15000), waitForRedisReady(clientB, 15000)]);
      }

      // Verify automatic script reload & shared rate-limit enforcement across both replicas
      const r1 = await fetch(`${repA.url}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-For': '198.51.100.77' } });
      const r2 = await fetch(`${repB.url}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-For': '198.51.100.77' } });
      const r3 = await fetch(`${repA.url}/api/auth/login`, { method: 'POST', headers: { 'X-Forwarded-For': '198.51.100.77' } });

      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(r3.status, 429, 'Shared Redis rate limiting must resume automatically after Redis recovery');
    } finally {
      await Promise.all([closeApp(repA.server), closeApp(repB.server)]);
    }
  });
} finally {
  // Clean up test keys and close all managed Redis connections gracefully
  try {
    await waitForRedisReady(clientA, 5000);
    const keys = await clientA.keys(`${PREFIX}*`);
    if (keys.length > 0) {
      await clientA.del(...keys);
    }
  } catch {
    // Ignore cleanup errors if container unavailable
  }

  await closeRedisConnections({ timeoutMs: 2000 });
  assert.equal(clientA.status, 'end');
  assert.equal(clientB.status, 'end');
}

console.log('='.repeat(70));
console.log(`LIVE REDIS TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('='.repeat(70));
if (failed > 0) process.exit(1);
