import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/docuwise_stage_b_test';
process.env.JWT_SECRET = 'stage_b_test_jwt_secret_at_least_32_chars!';
process.env.JWT_REFRESH_SECRET = 'stage_b_test_refresh_secret_at_least_32!';
process.env.AI_SERVICE_API_KEY = 'stage_b_test_internal_ai_key';

const { buildServerConfig } = await import('../server/src/config/index.js');
const { StorageService, isTransientS3Error } = await import('../server/src/services/storageService.js');
const { classifyIngestionError } = await import('../server/src/services/documentIngestionProcessor.js');
const aiServiceClient = (await import('../server/src/services/aiServiceClient.js')).default;

let passed = 0;
let failed = 0;

const runCase = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  PASSED: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAILED: ${name} -> ${err.message}`);
    if (err.stack) console.error(err.stack);
  }
};

console.log('======================================================================');
console.log('STAGE B DEPLOYMENT RELIABILITY HARDENING TEST SUITE');
console.log('======================================================================');

await runCase('1. Container CLI entrypoints and host script wrappers support --help without DB side effects', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('server/package.json'), 'utf8'));
  const expectedScripts = {
    'seed-admin': 'src/cli/seedAdmin.js',
    'reset-admin-password': 'src/cli/resetAdminPassword.js',
    'migrate:local-to-s3': 'src/cli/migrateLocalToS3.js',
    'migrate:multilingual': 'src/cli/migrateIndexMultilingual.js',
  };

  for (const [name, relTarget] of Object.entries(expectedScripts)) {
    assert.equal(pkg.scripts[name], `node ${relTarget}`, `server/package.json missing expected script for ${name}`);
    const fullTarget = path.resolve('server', relTarget);
    assert.equal(fs.existsSync(fullTarget), true, `Missing CLI module ${fullTarget}`);
    const out = execFileSync(process.execPath, [fullTarget, '--help'], { encoding: 'utf8' });
    assert.ok(out.includes('Usage:'), `Expected Usage output from ${relTarget} --help`);
  }

  for (const hostScript of [
    'scripts/seed-admin.js',
    'scripts/reset-admin-password.js',
    'scripts/migrate-local-to-s3.js',
    'scripts/migrate-index-multilingual.js',
  ]) {
    const out = execFileSync(process.execPath, [path.resolve(hostScript), '--help'], { encoding: 'utf8' });
    assert.ok(out.includes('Usage:'), `Expected Usage output from ${hostScript} --help`);
  }
});

await runCase('2. StorageService wires S3_TIMEOUT_MS into NodeHttpHandler and aborts stalled S3/R2 requests', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docuwise_s3_timeout_'));
  const tmpFile = path.join(tmpDir, 'sample.txt');
  fs.writeFileSync(tmpFile, 'Timeout check payload');

  // Slow HTTP server simulating a hung S3 / R2 endpoint
  const stalledServer = http.createServer((_req, _res) => {
    // Intentionally never respond
  });
  await new Promise((resolve) => stalledServer.listen(0, '127.0.0.1', resolve));
  const port = stalledServer.address().port;

  try {
    const awsSvc = new StorageService({
      storageConfig: {
        driver: 's3',
        s3: {
          bucket: 'staging-aws-bucket',
          region: 'us-east-1',
          endpoint: '',
          forcePathStyle: false,
          keyPrefix: 'documents',
          timeoutMs: 12000,
        },
      },
    });
    const awsClient = awsSvc._getS3Client();
    const awsHandlerCfg = await awsClient.config.requestHandler.configProvider;
    assert.equal(awsHandlerCfg.connectionTimeout, 12000);
    assert.equal(awsHandlerCfg.requestTimeout, 12000);
    assert.equal(awsHandlerCfg.throwOnRequestTimeout, true);

    const r2Svc = new StorageService({
      storageConfig: {
        driver: 's3',
        s3: {
          bucket: 'staging-r2-bucket',
          region: 'auto',
          endpoint: `http://127.0.0.1:${port}`,
          accessKeyId: 'test-access-key',
          secretAccessKey: 'test-secret-key',
          forcePathStyle: true,
          keyPrefix: 'documents',
          timeoutMs: 120,
        },
      },
    });
    const r2Client = r2Svc._getS3Client();
    const r2HandlerCfg = await r2Client.config.requestHandler.configProvider;
    assert.equal(r2HandlerCfg.requestTimeout, 120);
    assert.equal(r2HandlerCfg.throwOnRequestTimeout, true);

    const start = Date.now();
    await assert.rejects(
      () => r2Svc.putObjectFromPath({
        localFilePath: tmpFile,
        storageKey: 'documents/owner1/sample.txt',
        contentType: 'text/plain',
      }),
      (err) => {
        assert.equal(isTransientS3Error(err), true, 'S3 TimeoutError must be classified transient/retryable');
        return err?.name === 'TimeoutError' || /timeout|aborted/i.test(err?.message || '');
      }
    );
    const elapsedMs = Date.now() - start;
    assert.ok(elapsedMs < 5000, `Expected bounded timeout/retry abort under 5000ms, took ${elapsedMs}ms`);
  } finally {
    await new Promise((resolve) => {
      stalledServer.closeAllConnections?.();
      stalledServer.close(resolve);
    });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await runCase('3. Config and AIServiceClient align AI request/process timeouts with BullMQ lock duration', async () => {
  const baseProd = {
    NODE_ENV: 'production',
    MONGODB_URI: 'mongodb://mongodb:27017/docuwise',
    JWT_SECRET: 'prod-jwt-secret-key-at-least-32-chars!',
    JWT_REFRESH_SECRET: 'prod-refresh-secret-key-at-least-32-chars!',
    AI_SERVICE_API_KEY: 'prod-ai-service-secret-key-value',
    CORS_ORIGIN: 'https://staging.docuwise.example',
    QUEUE_DRIVER: 'bullmq',
    REDIS_URL: 'redis://redis:6379',
  };

  const defaults = buildServerConfig(baseProd);
  assert.equal(defaults.aiService.requestTimeoutMs, 90000);
  assert.equal(defaults.aiService.processTimeoutMs, 150000);
  assert.equal(defaults.ingestion.lockDurationMs, 180000);
  assert.ok(
    defaults.aiService.processTimeoutMs <= defaults.ingestion.lockDurationMs - 15000,
    'Default AI_PROCESS_TIMEOUT_MS must leave >=15s buffer below BullMQ lockDurationMs'
  );

  assert.throws(
    () => buildServerConfig({
      ...baseProd,
      AI_PROCESS_TIMEOUT_MS: '175000',
      INGESTION_LOCK_DURATION_MS: '180000',
    }),
    /AI_PROCESS_TIMEOUT_MS.*INGESTION_LOCK_DURATION_MS/
  );

  const clampedTest = buildServerConfig({
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/docuwise_test',
    JWT_SECRET: 'test-jwt',
    JWT_REFRESH_SECRET: 'test-refresh',
    QUEUE_DRIVER: 'bullmq',
    REDIS_URL: 'redis://127.0.0.1:6379',
    INGESTION_LOCK_DURATION_MS: '30000',
  });
  assert.equal(clampedTest.aiService.processTimeoutMs, 15000);

  // Verify AIServiceClient uses request vs process timeouts distinctly
  assert.equal(aiServiceClient.client.defaults.timeout, 90000);
  const origPost = aiServiceClient.client.post.bind(aiServiceClient.client);
  const calls = [];
  aiServiceClient.client.post = async (url, data, reqCfg = {}) => {
    calls.push({ url, timeout: reqCfg.timeout ?? aiServiceClient.client.defaults.timeout });
    return { data: { success: true } };
  };
  try {
    await aiServiceClient.processDocument({ document_id: 'd1' });
    await aiServiceClient.chat({ question: 'hi' });
    assert.deepEqual(calls, [
      { url: '/process', timeout: 150000 },
      { url: '/chat', timeout: 90000 },
    ]);
  } finally {
    aiServiceClient.client.post = origPost;
  }

  // Verify 409 overlapping-processing from FastAPI is retryable by BullMQ
  const overlapErr = classifyIngestionError({
    response: { status: 409, data: { error: 'Document processing is already in progress; retry shortly' } },
  });
  assert.equal(overlapErr.retryable, true);
  assert.equal(overlapErr.statusCode, 409);
});

await runCase('4. Compose env parity: worker webhook/verification config, overridable REDIS_URL & optional GEMINI_API_KEY interpolation', async () => {
  const composeRaw = fs.readFileSync(path.resolve('docker-compose.yml'), 'utf8');

  // Verify REDIS_URL is consistently overridable with default redis://redis:6379 across ai-service, api, worker
  const redisOverrideMatches = composeRaw.match(/REDIS_URL:\s*\$\{REDIS_URL:-redis:\/\/redis:6379\}/g) || [];
  assert.equal(redisOverrideMatches.length, 3, 'Expected REDIS_URL:-redis://redis:6379 across ai-service, api, and worker');

  // Verify GEMINI_API_KEY uses :- fallback in Compose so Ollama/Groq can start while FastAPI enforces Gemini fail-closed check
  assert.match(composeRaw, /GEMINI_API_KEY:\s*\$\{GEMINI_API_KEY:-\}/);

  // Extract worker environment block and verify email/verification vars are passed
  const workerBlockMatch = composeRaw.match(/\n  worker:\r?\n[\s\S]*?\nnetworks:/);
  assert.ok(workerBlockMatch, 'Expected worker service block in docker-compose.yml');
  const workerBlock = workerBlockMatch[0];
  for (const requiredVar of [
    'EMAIL_PROVIDER:',
    'EMAIL_FROM:',
    'EMAIL_WEBHOOK_URL:',
    'EMAIL_WEBHOOK_TOKEN:',
    'REQUIRE_EMAIL_VERIFICATION:',
  ]) {
    assert.ok(workerBlock.includes(requiredVar), `Worker service missing ${requiredVar} in docker-compose.yml`);
  }

  // Test actual worker module startup with EMAIL_PROVIDER=webhook + REQUIRE_EMAIL_VERIFICATION=true in production
  const baseProdWorkerEnv = {
    PATH: process.env.PATH,
    NODE_ENV: 'production',
    MONGODB_URI: 'mongodb://mongodb:27017/docuwise',
    REDIS_URL: 'redis://redis:6379',
    QUEUE_DRIVER: 'bullmq',
    JWT_SECRET: 'prod-worker-jwt-secret-at-least-32-chars!',
    JWT_REFRESH_SECRET: 'prod-worker-refresh-secret-32-plus-chars!',
    AI_SERVICE_API_KEY: 'prod-worker-internal-ai-key-secret',
    CORS_ORIGIN: 'https://staging.docuwise.example',
    EMAIL_PROVIDER: 'webhook',
    EMAIL_FROM: 'noreply@docuwise.example',
    EMAIL_WEBHOOK_URL: 'https://hooks.docuwise.example/email',
    EMAIL_WEBHOOK_TOKEN: 'webhook-bearer-token',
    REQUIRE_EMAIL_VERIFICATION: 'true',
  };

  const okOut = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "const mod = await import('./server/src/workers/documentIngestionWorker.js'); const fn = mod.createIngestionJobProcessor(); if (typeof fn !== 'function') process.exit(1); console.log('WORKER_STARTUP_OK');",
    ],
    { env: baseProdWorkerEnv, encoding: 'utf8' }
  );
  assert.ok(okOut.includes('WORKER_STARTUP_OK'));

  // Missing EMAIL_WEBHOOK_URL when EMAIL_PROVIDER=webhook must still fail closed on worker startup
  assert.throws(() => {
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "await import('./server/src/workers/documentIngestionWorker.js');",
      ],
      {
        env: { ...baseProdWorkerEnv, EMAIL_WEBHOOK_URL: '' },
        encoding: 'utf8',
        stdio: 'pipe',
      }
    );
  }, /EMAIL_WEBHOOK_URL/);
});

await runCase('5. seedAdmin marks new initial admin email-verified without modifying existing accounts', async () => {
  const { MongoMemoryServer } = await import('../server/node_modules/mongodb-memory-server/index.js');
  const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;
  const User = (await import('../server/src/models/User.js')).default;

  const mongod = await MongoMemoryServer.create();
  const memUri = mongod.getUri();
  try {
    const adminEmail = 'seeded.admin@docuwise.test';
    const seedOut = execFileSync(
      process.execPath,
      [path.resolve('server/src/cli/seedAdmin.js')],
      {
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'test',
          MONGODB_URI: memUri,
          JWT_SECRET: 'seed-test-jwt-secret-at-least-32-chars!',
          JWT_REFRESH_SECRET: 'seed-test-refresh-secret-at-least-32!',
          AI_SERVICE_API_KEY: 'seed-test-ai-key',
          SEED_ADMIN_EMAIL: adminEmail,
          SEED_ADMIN_PASSWORD: 'StrongSeedPassword!123',
        },
        encoding: 'utf8',
      }
    );
    assert.ok(seedOut.includes('Admin user created successfully'));

    await mongoose.connect(memUri);
    const createdAdmin = await User.findOne({ email: adminEmail });
    assert.ok(createdAdmin, 'Expected seeded admin in MongoDB');
    assert.equal(createdAdmin.role, 'admin');
    assert.equal(createdAdmin.isActive, true);
    assert.equal(createdAdmin.isEmailVerified, true);
    assert.ok(createdAdmin.emailVerifiedAt instanceof Date, 'Expected emailVerifiedAt Date on initial admin');

    // Create another pre-existing admin account with custom flag state and ensure seedAdmin preserves it untouched
    const existingEmail = 'existing.admin@docuwise.test';
    await User.create({
      name: 'Existing Admin Custom',
      email: existingEmail,
      passwordHash: 'ExistingPassword!123',
      role: 'admin',
      isActive: true,
      isEmailVerified: false,
      emailVerifiedAt: null,
    });
    await mongoose.disconnect();

    const preserveOut = execFileSync(
      process.execPath,
      [path.resolve('server/src/cli/seedAdmin.js')],
      {
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'test',
          MONGODB_URI: memUri,
          JWT_SECRET: 'seed-test-jwt-secret-at-least-32-chars!',
          JWT_REFRESH_SECRET: 'seed-test-refresh-secret-at-least-32!',
          AI_SERVICE_API_KEY: 'seed-test-ai-key',
          SEED_ADMIN_EMAIL: existingEmail,
          SEED_ADMIN_PASSWORD: 'DifferentPassword!123',
        },
        encoding: 'utf8',
      }
    );
    assert.ok(preserveOut.includes('preserving existing account'));

    await mongoose.connect(memUri);
    const unchanged = await User.findOne({ email: existingEmail });
    assert.equal(unchanged.name, 'Existing Admin Custom');
    assert.equal(unchanged.isEmailVerified, false);
    assert.equal(unchanged.emailVerifiedAt, null);
    await mongoose.disconnect();
  } finally {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    await mongod.stop();
  }
});

console.log('======================================================================');
console.log(`STAGE B TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('======================================================================');
if (failed > 0) process.exit(1);
