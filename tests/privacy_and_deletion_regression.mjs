import fs from 'fs';
import path from 'path';
import mongoose from '../server/node_modules/mongoose/index.js';
import User from '../server/src/models/User.js';
import Document from '../server/src/models/Document.js';

const API_BASE = 'http://localhost:5000/api';
const AI_BASE = 'http://localhost:8000';
const MONGO_URI = 'mongodb://127.0.0.1:27017/docuwise';
const aiHeaders = {
  'Content-Type': 'application/json',
  ...(process.env.AI_SERVICE_API_KEY ? { 'X-Internal-API-Key': process.env.AI_SERVICE_API_KEY } : {})
};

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
  console.log('RUNNING DOCUWISE PRIVACY & DATA INTEGRITY REGRESSION SUITE');
  console.log('======================================================================\n');

  await mongoose.connect(MONGO_URI);

  const ts = Date.now();
  const userAEmail = `user_a_${ts}@test.com`;
  const adminEmail = `admin_b_${ts}@test.com`;
  const password = 'Password123!';

  // --- 1. SETUP USERS ---
  console.log('1. Setting up User A (regular) and User B (admin)...');
  
  // Register User A
  let res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Regular User A', email: userAEmail, password })
  });
  let data = await res.json();
  const tokenA = data.data?.accessToken;
  const userAId = data.data?.user?._id;
  assert(tokenA && userAId, 'User A registered successfully');

  // Register User B
  res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin User B', email: adminEmail, password })
  });
  data = await res.json();
  const tokenB = data.data?.accessToken;
  const userBId = data.data?.user?._id;
  assert(tokenB && userBId, 'User B registered successfully');

  // Elevate User B to 'admin' in MongoDB
  await User.updateOne({ _id: userBId }, { role: 'admin' });
  const updatedUserB = await User.findById(userBId);
  assert(updatedUserB.role === 'admin', 'User B elevated to admin role');

  // --- 2. UPLOAD USER A PRIVATE DOCUMENT ---
  console.log('\n2. Uploading confidential document owned by User A...');
  const canaryText = `CONFIDENTIAL_FINANCIAL_REPORT_KEY_${ts}: Project Delta net revenue is $9,876,543 USD.`;
  const uploadDir = (await import('os')).default.tmpdir();
  const tempDocPath = path.join(uploadDir, `temp_doc_a_${ts}.txt`);
  fs.writeFileSync(tempDocPath, canaryText, 'utf-8');

  // Create multipart payload
  const boundary = '----Boundary' + Math.random().toString(36).substring(2);
  const fileBuffer = fs.readFileSync(tempDocPath);
  const multipartBody = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="confidential_doc_a_${ts}.txt"\r\nContent-Type: text/plain\r\n\r\n`),
    fileBuffer,
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ]);

  res = await fetch(`${API_BASE}/documents`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${tokenA}`,
      'Content-Type': `multipart/form-data; boundary=${boundary}`
    },
    body: multipartBody
  });
  data = await res.json();
  const docAId = data.data?._id;
  assert(res.ok && docAId, 'User A uploaded private document', data);

  // Clean up temp file created for upload
  if (fs.existsSync(tempDocPath)) fs.unlinkSync(tempDocPath);

  // Poll until processing complete
  console.log('   Waiting for AI processing of User A document...');
  let isReady = false;
  for (let i = 0; i < 35; i++) {
    res = await fetch(`${API_BASE}/documents/${docAId}/status`, {
      headers: { 'Authorization': `Bearer ${tokenA}` }
    });
    const s = await res.json();
    if (s.data?.status === 'processed' || s.data?.status === 'completed') {
      isReady = true;
      break;
    }
    if (s.data?.status === 'failed') {
      console.error('Processing failed for doc:', s.data?.processingError);
      break;
    }
    await new Promise(r => setTimeout(r, 1000));
  }
  assert(isReady, 'User A document processed and indexed successfully');

  // --- 3. VERIFY ADMIN BYPASS ELIMINATION (OWNERSHIP ISOLATION) ---
  console.log('\n3. Testing Admin vs User Ownership Isolation...');

  // 3a. Admin list documents should NOT include docAId
  res = await fetch(`${API_BASE}/documents`, {
    headers: { 'Authorization': `Bearer ${tokenB}` }
  });
  data = await res.json();
  const adminDocs = data.data?.documents || data.data || [];
  const foundInAdminList = adminDocs.some(d => d._id === docAId);
  assert(!foundInAdminList, 'Admin GET /documents does NOT list User A document');

  // 3b. Admin GET /documents/:id must return 403 Forbidden
  res = await fetch(`${API_BASE}/documents/${docAId}`, {
    headers: { 'Authorization': `Bearer ${tokenB}` }
  });
  assert(res.status === 403, 'Admin GET /documents/:id returns 403 Forbidden', res.status);

  // 3c. Admin download must return 403 Forbidden
  res = await fetch(`${API_BASE}/documents/${docAId}/download`, {
    headers: { 'Authorization': `Bearer ${tokenB}` }
  });
  assert(res.status === 403, 'Admin GET /documents/:id/download returns 403 Forbidden', res.status);

  // 3d. Admin update must return 403 Forbidden
  res = await fetch(`${API_BASE}/documents/${docAId}`, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${tokenB}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ title: 'Hacked by Admin' })
  });
  assert(res.status === 403, 'Admin PUT /documents/:id returns 403 Forbidden', res.status);

  // 3e. Admin delete must return 403 Forbidden
  res = await fetch(`${API_BASE}/documents/${docAId}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${tokenB}` }
  });
  assert(res.status === 403, 'Admin DELETE /documents/:id returns 403 Forbidden', res.status);

  // 3f. Admin search must NOT retrieve User A's document
  res = await fetch(`${API_BASE}/search?q=CONFIDENTIAL_FINANCIAL_REPORT_KEY_${ts}`, {
    headers: { 'Authorization': `Bearer ${tokenB}` }
  });
  data = await res.json();
  const adminSearchResults = data.data?.results || [];
  assert(adminSearchResults.length === 0, 'Admin search query returns 0 results for User A content');

  // 3g. User A search DOES find their own document
  res = await fetch(`${API_BASE}/search?q=CONFIDENTIAL_FINANCIAL_REPORT_KEY_${ts}`, {
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  data = await res.json();
  const userASearchResults = data.data?.results || [];
  assert(userASearchResults.length > 0 && userASearchResults[0].document_id === docAId, 'User A search successfully retrieves their own document');

  // --- 4. VERIFY DOCUMENT DELETION CONSISTENCY (QDRANT, BM25, DISK, MONGO) ---
  console.log('\n4. Testing Document Deletion Consistency across all stores...');

  // Verify file on disk exists before delete
  const docBeforeDelete = await Document.findById(docAId);
  const diskPath = path.resolve(docBeforeDelete.filePath);
  assert(fs.existsSync(diskPath), 'Document file exists on disk before delete');

  // Verify document is in BM25 before delete
  res = await fetch(`${AI_BASE}/search`, {
    method: 'POST',
    headers: aiHeaders,
    body: JSON.stringify({
      query: `CONFIDENTIAL_FINANCIAL_REPORT_KEY_${ts}`,
      search_type: 'keyword',
      allowed_document_ids: [docAId]
    })
  });
  data = await res.json();
  assert(data.results && data.results.length > 0, 'Document is indexed in BM25 before delete');

  // User A calls DELETE /api/documents/:id
  res = await fetch(`${API_BASE}/documents/${docAId}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  assert(res.ok, 'User A deleted document successfully (HTTP 200)');

  // Verify MongoDB document is removed
  const docAfterDelete = await Document.findById(docAId);
  assert(docAfterDelete === null, 'Document removed from MongoDB');

  // Verify file on disk is removed
  assert(!fs.existsSync(diskPath), 'Document file removed from disk storage');

  // Verify Qdrant points count for document is 0
  res = await fetch(`${AI_BASE}/search`, {
    method: 'POST',
    headers: aiHeaders,
    body: JSON.stringify({
      query: `CONFIDENTIAL_FINANCIAL_REPORT_KEY_${ts}`,
      search_type: 'semantic',
      allowed_document_ids: [docAId]
    })
  });
  data = await res.json();
  assert(!data.results || data.results.length === 0, 'Vector search in Qdrant returns 0 results after delete');

  // Verify BM25 returns 0 after delete
  res = await fetch(`${AI_BASE}/search`, {
    method: 'POST',
    headers: aiHeaders,
    body: JSON.stringify({
      query: `CONFIDENTIAL_FINANCIAL_REPORT_KEY_${ts}`,
      search_type: 'keyword',
      allowed_document_ids: [docAId]
    })
  });
  data = await res.json();
  assert(!data.results || data.results.length === 0, 'Keyword search in BM25 returns 0 results after delete');

  // Verify searching through public search API returns 0
  res = await fetch(`${API_BASE}/search?q=CONFIDENTIAL_FINANCIAL_REPORT_KEY_${ts}`, {
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  data = await res.json();
  assert(!data.data?.results || data.data.results.length === 0, 'User search API returns 0 results after delete');

  // --- 5. PARTIAL FAILURE RESILIENCE ---
  console.log('\n5. Testing Partial Failure Resilience on Deletion...');
  
  // Upload a second document
  const tempDocPath2 = path.join(uploadDir, `temp_doc_resilience_${ts}.txt`);
  fs.writeFileSync(tempDocPath2, 'Resilience test content', 'utf-8');
  const multipartBody2 = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="resilience_${ts}.txt"\r\nContent-Type: text/plain\r\n\r\n`),
    fs.readFileSync(tempDocPath2),
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ]);
  res = await fetch(`${API_BASE}/documents`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${tokenA}`,
      'Content-Type': `multipart/form-data; boundary=${boundary}`
    },
    body: multipartBody2
  });
  data = await res.json();
  const doc2Id = data.data?._id;
  const doc2Record = await Document.findById(doc2Id);
  const diskPath2 = path.resolve(doc2Record.filePath);

  // Wait for processing to finish so file handle is released on Windows
  for (let i = 0; i < 20; i++) {
    const stRes = await fetch(`${API_BASE}/documents/${doc2Id}/status`, {
      headers: { 'Authorization': `Bearer ${tokenA}` }
    });
    const stData = await stRes.json();
    if (stData.data?.status === 'processed' || stData.data?.status === 'completed' || stData.data?.status === 'failed') break;
    await new Promise(r => setTimeout(r, 500));
  }

  // Manually delete the file from disk first to simulate missing file
  for (let retry = 0; retry < 5; retry++) {
    try {
      if (fs.existsSync(diskPath2)) fs.unlinkSync(diskPath2);
      break;
    } catch {
      await new Promise(r => setTimeout(r, 500));
    }
  }
  assert(!fs.existsSync(diskPath2), 'File pre-deleted from disk to simulate partial failure');

  // Now delete via API: should still succeed and clean up MongoDB and AI service
  res = await fetch(`${API_BASE}/documents/${doc2Id}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  assert(res.ok, 'deleteDocument handles missing disk file without throwing 500 error');
  const doc2After = await Document.findById(doc2Id);
  assert(doc2After === null, 'MongoDB record cleanly removed even when disk file was missing');

  // --- 6. SEARCH RERANKING CANDIDATE RETENTION FIX ---
  console.log('\n6. Testing Search Reranking Candidate Retention Fix...');
  res = await fetch(`${AI_BASE}/search`, {
    method: 'POST',
    headers: aiHeaders,
    body: JSON.stringify({
      query: 'test document search',
      search_type: 'hybrid',
      top_k: 10
    })
  });
  data = await res.json();
  assert(data.success === true, 'Hybrid search executes successfully through reranker');

  // --- 7. ADMIN STATS & HEALTH CHECK VERIFICATION ---
  console.log('\n7. Testing Admin Dashboard Stats & Health Parsing...');
  
  // Health check endpoint
  res = await fetch(`${API_BASE}/health`);
  data = await res.json();
  const aiStatus = data.data?.aiService?.status;
  assert(aiStatus === 'ok' || aiStatus === 'connected', 'Health endpoint reports aiService status: ok');

  // Admin stats endpoint
  res = await fetch(`${API_BASE}/admin/stats`, {
    headers: { 'Authorization': `Bearer ${tokenB}` }
  });
  data = await res.json();
  const stats = data.data || {};
  assert(
    typeof stats.totalUsers === 'number' &&
    typeof stats.totalDocuments === 'number' &&
    typeof stats.processedDocuments === 'number' &&
    typeof stats.failedDocuments === 'number' &&
    typeof stats.pendingDocuments === 'number' &&
    typeof stats.byFileType === 'object' &&
    Array.isArray(stats.categories),
    'Admin stats endpoint returns complete metrics for all cards and charts',
    stats
  );

  // Cleanup test users from DB
  await User.deleteMany({ _id: { $in: [userAId, userBId] } });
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
