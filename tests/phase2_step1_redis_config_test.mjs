/**
 * Phase 2 Step 1: Configuration & Redis/BullMQ foundation tests.
 * Validates dev/prod ingestion config, fail-closed production rules, Redis connection parsing/shutdown,
 * and clean ESM server imports without requiring live MongoDB or Redis.
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/docuwise_config_test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_config_jwt_access_secret_32_chars_min';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test_config_jwt_refresh_secret_32_chars_m';
process.env.CORS_ORIGIN = process.env.CORS_ORIGIN || 'http://localhost:5173';
process.env.AI_SERVICE_API_KEY = process.env.AI_SERVICE_API_KEY || 'test_config_ai_key_32_chars_minimum';

const {
  default: defaultConfig,
  buildServerConfig,
  validateIngestionConfig,
  validateRedisUrl,
} = await import('../server/src/config/index.js');

const {
  parseRedisConnectionOptions,
  createRedisClient,
  getSharedRedisClient,
  closeRedisConnections,
} = await import('../server/src/config/redis.js');

const baseDevEnv = {
  NODE_ENV: 'development',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/docuwise',
  JWT_SECRET: 'dev_access_secret',
  JWT_REFRESH_SECRET: 'dev_refresh_secret',
  CORS_ORIGIN: 'http://localhost:5173',
};

const baseProdEnv = {
  NODE_ENV: 'production',
  MONGODB_URI: 'mongodb://mongo.internal:27017/docuwise',
  JWT_SECRET: 'p'.repeat(32),
  JWT_REFRESH_SECRET: 'q'.repeat(32),
  AI_SERVICE_API_KEY: 'r'.repeat(32),
  CORS_ORIGIN: 'https://app.docuwise.io',
  QUEUE_DRIVER: 'bullmq',
  REDIS_URL: 'rediss://worker:secret@redis.internal:6380/2',
};

let passed = 0;
let failed = 0;

async function runCase(name, fn) {
  try {
    await fn();
    console.log(`  PASSED: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  FAILED: ${name} -> ${err.message}`);
    if (err.stack) console.error(err.stack);
    failed += 1;
  }
}

console.log('======================================================================');
console.log('PHASE 2 STEP 1: REDIS & BULLMQ CONFIGURATION FOUNDATION');
console.log('======================================================================');

await runCase('1. Valid development configuration resolves safe defaults and allows inline driver', async () => {
  const devCfg = buildServerConfig(baseDevEnv);
  assert.equal(devCfg.ingestion.queueDriver, 'bullmq');
  assert.equal(devCfg.ingestion.queueName, 'docuwise-document-ingestion');
  assert.equal(devCfg.ingestion.workerConcurrency, 2);
  assert.equal(devCfg.ingestion.attempts, 4);
  assert.equal(devCfg.ingestion.backoffMs, 5000);
  assert.equal(devCfg.ingestion.lockDurationMs, 180000);
  assert.equal(devCfg.redis.url, 'redis://127.0.0.1:6379');

  const inlineDevCfg = buildServerConfig({
    ...baseDevEnv,
    QUEUE_DRIVER: 'inline',
    REDIS_URL: '',
    INGESTION_WORKER_CONCURRENCY: '4',
  });
  assert.equal(inlineDevCfg.ingestion.queueDriver, 'inline');
  assert.equal(inlineDevCfg.ingestion.workerConcurrency, 4);
});

await runCase('2. Valid production configuration passes with bullmq and redis:// or rediss:// URL', async () => {
  const prodTlsCfg = buildServerConfig(baseProdEnv);
  assert.equal(prodTlsCfg.env, 'production');
  assert.equal(prodTlsCfg.ingestion.queueDriver, 'bullmq');
  assert.equal(prodTlsCfg.redis.url, 'rediss://worker:secret@redis.internal:6380/2');

  const prodPlainCfg = buildServerConfig({
    ...baseProdEnv,
    REDIS_URL: 'redis://127.0.0.1:6379',
  });
  assert.equal(prodPlainCfg.redis.url, 'redis://127.0.0.1:6379');
});

await runCase('3. Missing or invalid REDIS_URL fails closed in production and malformed URL fails everywhere', async () => {
  assert.throws(
    () => buildServerConfig({ ...baseProdEnv, REDIS_URL: '' }),
    /REDIS_URL must be explicitly configured in production/
  );
  assert.throws(
    () => buildServerConfig({ ...baseProdEnv, REDIS_URL: '   ' }),
    /REDIS_URL must be explicitly configured in production/
  );
  assert.throws(
    () => buildServerConfig({ ...baseProdEnv, REDIS_URL: 'http://redis.internal:6379' }),
    /REDIS_URL must be a valid redis:\/\/ or rediss:\/\/ URL/
  );
  assert.throws(
    () => buildServerConfig({ ...baseProdEnv, REDIS_URL: 'not-a-valid-url' }),
    /REDIS_URL must be a valid redis:\/\/ or rediss:\/\/ URL/
  );
  assert.throws(
    () => validateRedisUrl('redis://127.0.0.1:6379/notanint'),
    /non-negative integer/
  );
  assert.throws(
    () => buildServerConfig({ ...baseDevEnv, REDIS_URL: 'https://bad-protocol:6379' }),
    /REDIS_URL must be a valid redis:\/\/ or rediss:\/\/ URL/
  );
});

await runCase('4. QUEUE_DRIVER=inline and unknown queue drivers are rejected in production', async () => {
  assert.throws(
    () => buildServerConfig({ ...baseProdEnv, QUEUE_DRIVER: 'inline' }),
    /QUEUE_DRIVER must be "bullmq" in production/
  );
  assert.throws(
    () => buildServerConfig({ ...baseProdEnv, QUEUE_DRIVER: 'memory' }),
    /QUEUE_DRIVER/
  );
  assert.throws(
    () => validateIngestionConfig({ NODE_ENV: 'production', QUEUE_DRIVER: 'inline', REDIS_URL: 'redis://127.0.0.1:6379' }),
    /QUEUE_DRIVER must be "bullmq" in production/
  );
});

await runCase('5. Invalid concurrency, attempts, backoff, lock duration, and queue name settings fail validation', async () => {
  assert.throws(() => buildServerConfig({ ...baseDevEnv, INGESTION_WORKER_CONCURRENCY: '0' }), /INGESTION_WORKER_CONCURRENCY/);
  assert.throws(() => buildServerConfig({ ...baseDevEnv, INGESTION_WORKER_CONCURRENCY: '-2' }), /INGESTION_WORKER_CONCURRENCY/);
  assert.throws(() => buildServerConfig({ ...baseDevEnv, INGESTION_WORKER_CONCURRENCY: '25' }), /INGESTION_WORKER_CONCURRENCY/);
  assert.throws(() => buildServerConfig({ ...baseDevEnv, INGESTION_WORKER_CONCURRENCY: '2.5' }), /INGESTION_WORKER_CONCURRENCY/);

  assert.throws(() => buildServerConfig({ ...baseDevEnv, INGESTION_JOB_ATTEMPTS: '0' }), /INGESTION_JOB_ATTEMPTS/);
  assert.throws(() => buildServerConfig({ ...baseDevEnv, INGESTION_JOB_ATTEMPTS: '15' }), /INGESTION_JOB_ATTEMPTS/);

  assert.throws(() => buildServerConfig({ ...baseDevEnv, INGESTION_BACKOFF_MS: '100' }), /INGESTION_BACKOFF_MS/);
  assert.throws(() => buildServerConfig({ ...baseDevEnv, INGESTION_BACKOFF_MS: '600000' }), /INGESTION_BACKOFF_MS/);

  assert.throws(() => buildServerConfig({ ...baseDevEnv, INGESTION_LOCK_DURATION_MS: '5000' }), /INGESTION_LOCK_DURATION_MS/);
  assert.throws(() => buildServerConfig({ ...baseDevEnv, INGESTION_QUEUE_NAME: 'bad:queue name' }), /INGESTION_QUEUE_NAME/);
});

await runCase('6. redis.js parses options safely, reuses shared non-blocking client, and shuts down cleanly', async () => {
  const opts = parseRedisConnectionOptions('rediss://alice:p%40ss@redis.example.com:6380/3', { maxRetriesPerRequest: 3 });
  assert.equal(opts.host, 'redis.example.com');
  assert.equal(opts.port, 6380);
  assert.equal(opts.username, 'alice');
  assert.equal(opts.password, 'p@ss');
  assert.equal(opts.db, 3);
  assert.deepEqual(opts.tls, {});
  assert.equal(opts.maxRetriesPerRequest, null, 'BullMQ maxRetriesPerRequest=null must never be overridden');

  class MockRedisClient extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.status = 'ready';
      this.quitCalled = false;
      this.disconnectCalled = false;
    }
    async quit() {
      this.quitCalled = true;
      this.status = 'end';
      this.emit('end');
      return 'OK';
    }
    disconnect() {
      this.disconnectCalled = true;
      this.status = 'end';
      this.emit('end');
    }
  }

  class HangingQuitClient extends MockRedisClient {
    async quit() {
      this.quitCalled = true;
      await new Promise(() => {});
    }
  }

  const c1 = createRedisClient({ name: 'worker-test', redisUrl: 'redis://127.0.0.1:6379', ClientClass: MockRedisClient });
  const s1 = getSharedRedisClient({ redisUrl: 'redis://127.0.0.1:6379', ClientClass: MockRedisClient });
  const s2 = getSharedRedisClient({ redisUrl: 'redis://127.0.0.1:6379', ClientClass: MockRedisClient });
  const h1 = createRedisClient({ name: 'hung-test', redisUrl: 'redis://127.0.0.1:6379', ClientClass: HangingQuitClient });

  assert.equal(s1, s2, 'getSharedRedisClient should reuse active shared client');
  assert.notEqual(c1, s1);

  await closeRedisConnections({ timeoutMs: 50 });
  assert.equal(c1.quitCalled, true);
  assert.equal(s1.quitCalled, true);
  assert.equal(h1.quitCalled, true);
  assert.equal(h1.disconnectCalled, true, 'Hung quit() should fall back to disconnect()');
});

await runCase('7. Server application modules and BullMQ dependencies import cleanly without breaking existing exports', async () => {
  assert.ok(defaultConfig.redis?.url);
  assert.ok(defaultConfig.ingestion?.queueName);

  const bullmq = await import('../server/node_modules/bullmq/dist/cjs/index.js').catch(() => null);
  const { Queue, Worker, UnrecoverableError } = bullmq || (await import('bullmq').catch(() => ({})));
  assert.equal(typeof Queue, 'function');
  assert.equal(typeof Worker, 'function');
  assert.equal(typeof UnrecoverableError, 'function');

  const appModule = await import('../server/src/app.js');
  assert.ok(appModule.default);
});

console.log('======================================================================');
console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('======================================================================');
process.exitCode = failed > 0 ? 1 : 0;
