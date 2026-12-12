import assert from 'assert';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../server/.env') });

const express = (await import('../server/node_modules/express/index.js')).default;
const rateLimit = (await import('../server/node_modules/express-rate-limit/dist/index.mjs')).default;
const { getRefreshUrl } = await import('../client/src/api/axiosClient.js');
const config = (await import('../server/src/config/index.js')).default;

const BACKEND_URL = 'http://localhost:5000';

let passed = 0;
let failed = 0;

function report(testName, fn) {
  try {
    fn();
    console.log(`  PASSED: ${testName}`);
    passed++;
  } catch (err) {
    console.error(`  FAILED: ${testName}`);
    console.error(`    Error: ${err.message}`);
    failed++;
  }
}

async function reportAsync(testName, fn) {
  try {
    await fn();
    console.log(`  PASSED: ${testName}`);
    passed++;
  } catch (err) {
    console.error(`  FAILED: ${testName}`);
    console.error(`    Error: ${err.message}`);
    failed++;
  }
}

console.log('='.repeat(70));
console.log('RUNNING DEPLOYMENT HARDENING REGRESSION TEST SUITE');
console.log('='.repeat(70));

// ============================================================================
// 1. Token Refresh URL Construction
// ============================================================================
console.log('\n--- 1. Token Refresh URL Construction ---');

report('Local dev without VITE_API_URL defaults to /api/auth/refresh', () => {
  assert.strictEqual(getRefreshUrl(undefined), '/api/auth/refresh');
  assert.strictEqual(getRefreshUrl(''), '/api/auth/refresh');
  assert.strictEqual(getRefreshUrl(null), '/api/auth/refresh');
});

report('Local dev with relative /api avoids duplicating /api', () => {
  assert.strictEqual(getRefreshUrl('/api'), '/api/auth/refresh');
  assert.strictEqual(getRefreshUrl('/api/'), '/api/auth/refresh');
});

report('Full URL with /api avoids duplicating /api (e.g. http://localhost:5000/api)', () => {
  assert.strictEqual(getRefreshUrl('http://localhost:5000/api'), 'http://localhost:5000/api/auth/refresh');
  assert.strictEqual(getRefreshUrl('http://localhost:5000/api/'), 'http://localhost:5000/api/auth/refresh');
  assert.strictEqual(getRefreshUrl('https://api.docuwise.com/api'), 'https://api.docuwise.com/api/auth/refresh');
  assert.strictEqual(getRefreshUrl('https://api.docuwise.com/api/'), 'https://api.docuwise.com/api/auth/refresh');
});

report('Full URL without /api correctly appends /api/auth/refresh (e.g. http://localhost:5000)', () => {
  assert.strictEqual(getRefreshUrl('http://localhost:5000'), 'http://localhost:5000/api/auth/refresh');
  assert.strictEqual(getRefreshUrl('http://localhost:5000/'), 'http://localhost:5000/api/auth/refresh');
  assert.strictEqual(getRefreshUrl('https://api.docuwise.com'), 'https://api.docuwise.com/api/auth/refresh');
  assert.strictEqual(getRefreshUrl('https://api.docuwise.com/'), 'https://api.docuwise.com/api/auth/refresh');
});

// ============================================================================
// 2. CORS Preflight (OPTIONS) and PATCH Verification
// ============================================================================
console.log('\n--- 2. CORS Preflight & PATCH Verification ---');

await reportAsync('OPTIONS preflight allows PATCH for configured origin', async () => {
  const res = await fetch(`${BACKEND_URL}/api/admin/feedback/6add7243e78ea10d4a272b55`, {
    method: 'OPTIONS',
    headers: {
      'Origin': 'http://localhost:5173',
      'Access-Control-Request-Method': 'PATCH',
      'Access-Control-Request-Headers': 'Content-Type, Authorization',
    },
  });

  assert.ok(res.status === 200 || res.status === 204, `Expected 200 or 204 status, got ${res.status}`);
  const allowMethods = res.headers.get('access-control-allow-methods') || '';
  assert.ok(allowMethods.includes('PATCH'), `Expected PATCH in allowed methods, got: ${allowMethods}`);
  assert.ok(allowMethods.includes('GET') && allowMethods.includes('POST'), `Expected standard methods in: ${allowMethods}`);

  const allowOrigin = res.headers.get('access-control-allow-origin');
  assert.strictEqual(allowOrigin, 'http://localhost:5173');

  const allowCredentials = res.headers.get('access-control-allow-credentials');
  assert.strictEqual(allowCredentials, 'true');
});

await reportAsync('OPTIONS preflight rejects unconfigured malicious origin', async () => {
  const res = await fetch(`${BACKEND_URL}/api/admin/feedback/6add7243e78ea10d4a272b55`, {
    method: 'OPTIONS',
    headers: {
      'Origin': 'http://malicious-attacker.com',
      'Access-Control-Request-Method': 'PATCH',
      'Access-Control-Request-Headers': 'Content-Type, Authorization',
    },
  });

  const allowOrigin = res.headers.get('access-control-allow-origin');
  assert.ok(
    !allowOrigin || allowOrigin !== 'http://malicious-attacker.com',
    `Malicious origin was improperly allowed: ${allowOrigin}`
  );
});

await reportAsync('PATCH request includes CORS headers for configured origin', async () => {
  const res = await fetch(`${BACKEND_URL}/api/admin/feedback/6add7243e78ea10d4a272b55`, {
    method: 'PATCH',
    headers: {
      'Origin': 'http://localhost:5173',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ status: 'resolved' }),
  });

  const allowOrigin = res.headers.get('access-control-allow-origin');
  assert.strictEqual(allowOrigin, 'http://localhost:5173');
  // Endpoint should be protected (401 without auth), but CORS headers must be present
  assert.strictEqual(res.status, 401);
});

// ============================================================================
// 3. Rate Limiter JSON Format & Config Verification
// ============================================================================
console.log('\n--- 3. Rate Limiter JSON Format & Configuration ---');

report('Rate limiter configuration is driven by environment variables with safe defaults', () => {
  assert.ok(config.rateLimit, 'config.rateLimit should exist');
  assert.strictEqual(typeof config.rateLimit.authMax, 'number');
  assert.strictEqual(config.rateLimit.authMax, Number(process.env.AUTH_RATE_LIMIT_MAX || 20));
  assert.strictEqual(typeof config.rateLimit.authWindowMs, 'number');
  assert.strictEqual(config.rateLimit.authWindowMs, Number(process.env.AUTH_RATE_LIMIT_WINDOW_MS || 900000));
});

await reportAsync('HTTP 429 returns consistent JSON error response structure', async () => {
  const testApp = express();
  const { errorResponse } = await import('../server/src/utils/responseHelper.js');

  const testLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 2,
    message: 'Too many authentication attempts, please try again later',
    handler: (req, res, next, options) => {
      res.status(options.statusCode).json(
        errorResponse(options.message || 'Too many authentication attempts, please try again later', 'RATE_LIMIT_EXCEEDED')
      );
    },
    standardHeaders: true,
    legacyHeaders: false,
  });

  testApp.post('/test-auth', testLimiter, (req, res) => {
    res.json({ success: true });
  });

  const server = http.createServer(testApp);
  await new Promise((resolve) => server.listen(0, resolve));
  const testPort = server.address().port;

  try {
    // Request 1: 200 OK
    const res1 = await fetch(`http://localhost:${testPort}/test-auth`, { method: 'POST' });
    assert.strictEqual(res1.status, 200);

    // Request 2: 200 OK
    const res2 = await fetch(`http://localhost:${testPort}/test-auth`, { method: 'POST' });
    assert.strictEqual(res2.status, 200);

    // Request 3: 429 Too Many Requests
    const res3 = await fetch(`http://localhost:${testPort}/test-auth`, { method: 'POST' });
    assert.strictEqual(res3.status, 429);
    assert.ok(res3.headers.get('content-type')?.includes('application/json'), '429 response must be JSON');

    const body = await res3.json();
    assert.strictEqual(body.success, false);
    assert.strictEqual(body.message, 'Too many authentication attempts, please try again later');
    assert.strictEqual(body.errorCode, 'RATE_LIMIT_EXCEEDED');
    assert.strictEqual(body.stack, undefined, 'Stack trace must not be exposed');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ============================================================================
// Summary
// ============================================================================
console.log('\n' + '='.repeat(70));
console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
console.log('='.repeat(70));

if (failed > 0) {
  process.exit(1);
}
