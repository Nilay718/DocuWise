import mongoose from '../server/node_modules/mongoose/index.js';
import User from '../server/src/models/User.js';
import Document from '../server/src/models/Document.js';

const API_BASE = 'http://localhost:5000/api';
const MONGO_URI = 'mongodb://127.0.0.1:27017/docuwise';

let passed = 0;
let failed = 0;

function assert(condition, testName, details = '') {
  if (condition) {
    console.log(`  ✅ PASS: ${testName}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${testName} - Details:`, details);
    failed++;
  }
}

async function run() {
  console.log('======================================================================');
  console.log('RUNNING DOCUWISE ADMIN SIMPLIFICATION & HARDENING REGRESSION SUITE');
  console.log('======================================================================\n');

  await mongoose.connect(MONGO_URI);

  const ts = Date.now();
  const adminEmail = `admin_simp_${ts}@test.com`;
  const regularEmail = `user_simp_${ts}@test.com`;
  const searchAliceEmail = `alice_search_${ts}@test.com`;
  const searchBobEmail = `bob_search_${ts}@test.com`;
  const password = 'Password123!';

  // --- 1. SETUP USERS ---
  console.log('1. Setting up Test Users (Admin, Regular User, Search User Alice, Search User Bob)...');

  // Register Admin User
  let res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin Simplified', email: adminEmail, password })
  });
  let data = await res.json();
  const adminToken = data.data?.accessToken;
  const adminId = data.data?.user?._id;
  assert(adminToken && adminId, 'Admin registered successfully');

  // Elevate to admin role in DB
  await User.updateOne({ _id: adminId }, { role: 'admin' });
  const adminDoc = await User.findById(adminId);
  assert(adminDoc.role === 'admin', 'Admin role verified in DB');

  // Register Regular User
  res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Regular User', email: regularEmail, password })
  });
  data = await res.json();
  const regularToken = data.data?.accessToken;
  const regularId = data.data?.user?._id;
  assert(regularToken && regularId, 'Regular user registered successfully');

  // Register Alice (for search testing)
  res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: `Alice Searcher ${ts}`, email: searchAliceEmail, password })
  });
  data = await res.json();
  const aliceId = data.data?.user?._id;

  // Register Bob (for search testing)
  res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: `Bob Analyzer ${ts}`, email: searchBobEmail, password })
  });
  data = await res.json();
  const bobId = data.data?.user?._id;
  assert(aliceId && bobId, 'Search test users registered');

  // --- 2. AUTHENTICATION & AUTHORIZATION GUARDS ---
  console.log('\n2. Testing Authentication and Authorization Controls...');

  // Unauthenticated request
  res = await fetch(`${API_BASE}/admin/users`);
  assert(res.status === 401, 'Unauthenticated GET /admin/users returns 401');

  res = await fetch(`${API_BASE}/admin/stats`);
  assert(res.status === 401, 'Unauthenticated GET /admin/stats returns 401');

  // Non-admin token request
  res = await fetch(`${API_BASE}/admin/users`, {
    headers: { 'Authorization': `Bearer ${regularToken}` }
  });
  assert(res.status === 403, 'Regular user GET /admin/users returns 403 Forbidden');

  res = await fetch(`${API_BASE}/admin/stats`, {
    headers: { 'Authorization': `Bearer ${regularToken}` }
  });
  assert(res.status === 403, 'Regular user GET /admin/stats returns 403 Forbidden');

  res = await fetch(`${API_BASE}/admin/users/${aliceId}`, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${regularToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ role: 'admin' })
  });
  assert(res.status === 403, 'Regular user PUT /admin/users/:id returns 403 Forbidden');

  // --- 3. VERIFY DEAD ROUTE REMOVAL (PHASE 1) ---
  console.log('\n3. Verifying Dead Routes Are Removed (HTTP 404)...');

  // Global documents route
  res = await fetch(`${API_BASE}/admin/documents`, {
    headers: { 'Authorization': `Bearer ${adminToken}` }
  });
  assert(res.status === 404, 'GET /api/admin/documents returns 404 (Endpoint eliminated)');

  // Category routes
  res = await fetch(`${API_BASE}/admin/categories`, {
    headers: { 'Authorization': `Bearer ${adminToken}` }
  });
  assert(res.status === 404, 'GET /api/admin/categories returns 404 (Endpoint eliminated)');

  res = await fetch(`${API_BASE}/admin/categories`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${adminToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ name: 'Finance' })
  });
  assert(res.status === 404, 'POST /api/admin/categories returns 404 (Endpoint eliminated)');

  res = await fetch(`${API_BASE}/admin/categories/123`, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${adminToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ name: 'Finance Updated' })
  });
  assert(res.status === 404, 'PUT /api/admin/categories/:id returns 404 (Endpoint eliminated)');

  res = await fetch(`${API_BASE}/admin/categories/123`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${adminToken}` }
  });
  assert(res.status === 404, 'DELETE /api/admin/categories/:id returns 404 (Endpoint eliminated)');

  // --- 4. VERIFY ACTIVE ADMIN STATS ---
  console.log('\n4. Verifying Active Admin Stats Endpoint...');
  res = await fetch(`${API_BASE}/admin/stats`, {
    headers: { 'Authorization': `Bearer ${adminToken}` }
  });
  data = await res.json();
  assert(res.ok && typeof data.data?.totalUsers === 'number', 'GET /api/admin/stats returns valid aggregate statistics');

  // --- 5. SERVER-SIDE USER SEARCH (PHASE 2) ---
  console.log('\n5. Testing Server-Side User Search by Name and Email...');

  // Search by Alice's name
  res = await fetch(`${API_BASE}/admin/users?search=Alice%20Searcher`, {
    headers: { 'Authorization': `Bearer ${adminToken}` }
  });
  data = await res.json();
  const searchByName = data.data || [];
  assert(
    searchByName.some(u => u._id === aliceId) && !searchByName.some(u => u._id === bobId),
    'Search by name returns Alice and excludes Bob'
  );

  // Search by Bob's email
  res = await fetch(`${API_BASE}/admin/users?search=${encodeURIComponent(searchBobEmail)}`, {
    headers: { 'Authorization': `Bearer ${adminToken}` }
  });
  data = await res.json();
  const searchByEmail = data.data || [];
  assert(
    searchByEmail.some(u => u._id === bobId) && !searchByEmail.some(u => u._id === aliceId),
    'Search by email returns Bob and excludes Alice'
  );

  // Search with no matches
  res = await fetch(`${API_BASE}/admin/users?search=NonExistentUser_${ts}`, {
    headers: { 'Authorization': `Bearer ${adminToken}` }
  });
  data = await res.json();
  assert(Array.isArray(data.data) && data.data.length === 0, 'Search with no matches returns empty array []');

  // Search with regex special characters (safe escaping test)
  res = await fetch(`${API_BASE}/admin/users?search=${encodeURIComponent('test+name[1].*')}`, {
    headers: { 'Authorization': `Bearer ${adminToken}` }
  });
  assert(res.status === 200, 'Search with regex special characters handles input safely without 500 error');

  // Verify passwordHash is NOT returned in users list
  assert(!searchByName[0]?.passwordHash && !searchByName[0]?.password, 'User password hashes are stripped from response');

  // --- 6. FIELD WHITELISTING & ROLE VALIDATION (PHASE 2) ---
  console.log('\n6. Testing Field Whitelisting & Input Validation on User Updates...');

  // Reject unexpected fields
  res = await fetch(`${API_BASE}/admin/users/${aliceId}`, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${adminToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ role: 'admin', maliciousField: 'injected_value' })
  });
  assert(res.status === 400, 'PUT /admin/users rejects unpermitted fields with 400 Validation Error');

  // Reject attempting to update email
  res = await fetch(`${API_BASE}/admin/users/${aliceId}`, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${adminToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ email: 'hacked_email@test.com' })
  });
  assert(res.status === 400, 'PUT /admin/users rejects email field with 400 Validation Error');

  // Reject empty payload
  res = await fetch(`${API_BASE}/admin/users/${aliceId}`, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${adminToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({})
  });
  assert(res.status === 400, 'PUT /admin/users rejects empty object with 400 Validation Error');

  // Reject invalid role value
  res = await fetch(`${API_BASE}/admin/users/${aliceId}`, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${adminToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ role: 'superadmin' })
  });
  assert(res.status === 400, 'PUT /admin/users rejects invalid role value with 400 Validation Error');

  // Valid role update on another user
  res = await fetch(`${API_BASE}/admin/users/${aliceId}`, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${adminToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ role: 'admin' })
  });
  data = await res.json();
  assert(res.status === 200 && data.data?.role === 'admin', 'PUT /admin/users successfully updates role to admin');

  // Valid deactivation of another user
  res = await fetch(`${API_BASE}/admin/users/${aliceId}`, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${adminToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ isActive: false })
  });
  data = await res.json();
  assert(res.status === 200 && data.data?.isActive === false, 'PUT /admin/users successfully deactivates target user');

  // --- 7. ADMIN SELF-LOCKOUT PREVENTION (PHASE 2) ---
  console.log('\n7. Testing Admin Self-Lockout Prevention...');

  // Admin attempts self-demotion
  res = await fetch(`${API_BASE}/admin/users/${adminId}`, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${adminToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ role: 'user' })
  });
  data = await res.json();
  assert(
    res.status === 400 && data.errorCode === 'SELF_DEMOTION_FORBIDDEN',
    'Admin self-demotion is rejected with 400 SELF_DEMOTION_FORBIDDEN',
    data
  );

  // Admin attempts self-deactivation via PUT
  res = await fetch(`${API_BASE}/admin/users/${adminId}`, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${adminToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ isActive: false })
  });
  data = await res.json();
  assert(
    res.status === 400 && data.errorCode === 'SELF_DEACTIVATION_FORBIDDEN',
    'Admin self-deactivation via PUT is rejected with 400 SELF_DEACTIVATION_FORBIDDEN',
    data
  );

  // Admin attempts self-deactivation via DELETE /users/:id
  res = await fetch(`${API_BASE}/admin/users/${adminId}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${adminToken}` }
  });
  data = await res.json();
  assert(
    res.status === 400 && data.errorCode === 'SELF_DEACTIVATION_FORBIDDEN',
    'Admin self-deactivation via DELETE is rejected with 400 SELF_DEACTIVATION_FORBIDDEN',
    data
  );

  // Verify admin account remains admin and active in MongoDB
  const verifiedAdmin = await User.findById(adminId);
  assert(
    verifiedAdmin.role === 'admin' && verifiedAdmin.isActive === true,
    'Admin account remains admin and active in DB after lockout attempts'
  );

  // --- 8. CLEANUP ---
  console.log('\n8. Cleaning up test users...');
  await User.deleteMany({ _id: { $in: [adminId, regularId, aliceId, bobId] } });
  await mongoose.disconnect();

  console.log('\n======================================================================');
  console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

run().catch(err => {
  console.error('Test execution failed:', err);
  process.exit(1);
});
