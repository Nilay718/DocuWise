import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../server/.env') });

const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;
const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const documentService = (await import('../server/src/services/documentService.js')).default;

const API_BASE = 'http://localhost:5000/api';
const AI_BASE = 'http://localhost:8000';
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
  console.log('RUNNING BROWSER QA FIXES REGRESSION TEST SUITE');
  console.log('======================================================================\n');

  await mongoose.connect(MONGO_URI);

  const ts = Date.now();
  const userAEmail = `browser_qa_a_${ts}@test.com`;
  const userBEmail = `browser_qa_b_${ts}@test.com`;
  const password = 'Password123!';

  // --- 1. SETUP USERS ---
  console.log('1. Setting up Test Users A and B...');
  let res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'User A', email: userAEmail, password })
  });
  let data = await res.json();
  const tokenA = data.data?.accessToken;
  const userAId = data.data?.user?._id;
  assert(tokenA && userAId, 'User A registered successfully');

  res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'User B', email: userBEmail, password })
  });
  data = await res.json();
  const tokenB = data.data?.accessToken;
  const userBId = data.data?.user?._id;
  assert(tokenB && userBId, 'User B registered successfully');

  // --- 2. ISSUE 1: AUTOMATIC STATUS POLLING & STATE SYNCHRONIZATION ---
  console.log('\n2. Testing Automatic Status Updates & State Synchronization...');

  // Create a document for User A in 'processing' status
  const uploadsDir = path.resolve('server/uploads');
  if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

  const filePath1 = path.join(uploadsDir, `test_doc1_${ts}.txt`);
  fs.writeFileSync(filePath1, 'Status sync test content 1', 'utf-8');

  const doc1 = await Document.create({
    title: `Doc 1 ${ts}`,
    originalFilename: `doc1_${ts}.txt`,
    storedFilename: `test_doc1_${ts}.txt`,
    filePath: filePath1,
    fileSize: 26,
    fileType: 'txt',
    mimeType: 'text/plain',
    owner: userAId,
    status: 'processing',
    aiStatus: 'extracting',
  });

  // Verify list documents reflects active status
  res = await fetch(`${API_BASE}/documents`, {
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  data = await res.json();
  let foundDoc1 = data.data?.documents?.find(d => d._id === doc1._id.toString()) ||
                  data.data?.find(d => d._id === doc1._id.toString());
  assert(foundDoc1?.status === 'processing', 'Documents list reflects processing status on initial fetch');

  // Update status to 'processed' (completed) authoritatively
  await documentService.updateDocumentStatus(doc1._id, 'processed', 'completed', {
    pageCount: 1,
    chunkCount: 2,
    extractedText: 'Status sync test content 1',
  });

  // Fetch list again simulating silent background poll
  res = await fetch(`${API_BASE}/documents`, {
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  data = await res.json();
  foundDoc1 = data.data?.documents?.find(d => d._id === doc1._id.toString()) ||
              data.data?.find(d => d._id === doc1._id.toString());
  assert(foundDoc1?.status === 'processed', 'Authoritative background poll returns updated processed status');
  assert(foundDoc1?.chunkCount === 2, 'Authoritative background poll returns updated chunk count');

  // Transition another document to 'failed'
  const filePath2 = path.join(uploadsDir, `test_doc2_${ts}.txt`);
  fs.writeFileSync(filePath2, 'Status sync test content 2', 'utf-8');

  const doc2 = await Document.create({
    title: `Doc 2 ${ts}`,
    originalFilename: `doc2_${ts}.txt`,
    storedFilename: `test_doc2_${ts}.txt`,
    filePath: filePath2,
    fileSize: 26,
    fileType: 'txt',
    mimeType: 'text/plain',
    owner: userAId,
    status: 'processing',
    aiStatus: 'extracting',
  });

  await documentService.updateDocumentStatus(doc2._id, 'failed', 'failed', {
    processingError: 'Failed to extract text from corrupted file',
  });

  res = await fetch(`${API_BASE}/documents/${doc2._id}/status`, {
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  data = await res.json();
  assert(data.data?.status === 'failed', 'Document status endpoint reports failed status');
  assert(data.data?.processingError?.includes('Failed to extract'), 'Document status endpoint reports processingError');

  // --- 3. ISSUE 2: PREVIEW MODAL ROUTING & CITATION PRESERVATION ---
  console.log('\n3. Testing Preview Modal In-Place Streaming & Citation Context...');

  // In-app streaming endpoint checks
  res = await fetch(`${API_BASE}/documents/${doc1._id}/view`, {
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  assert(res.status === 200, 'GET /documents/:id/view returns 200 for document owner');
  assert(res.headers.get('content-disposition')?.includes('inline'), 'Content-Disposition specifies inline streaming');
  assert(res.headers.get('x-content-type-options') === 'nosniff', 'X-Content-Type-Options: nosniff header enforced');

  // Verify detail page endpoint works seamlessly with query parameters (e.g. ?page=3)
  res = await fetch(`${API_BASE}/documents/${doc1._id}?page=3`, {
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  data = await res.json();
  assert(res.status === 200 && data.data?._id === doc1._id.toString(), 'GET /documents/:id preserves detail route with page query parameter');

  // --- 4. ISSUE 3: BULK DELETION & COMPLETE DATA CLEANUP ---
  console.log('\n4. Testing Bulk Document Deletion, Ownership & Cleanup...');

  // Create third document for User A
  const filePath3 = path.join(uploadsDir, `test_doc3_${ts}.txt`);
  fs.writeFileSync(filePath3, 'Doc 3 content for deletion', 'utf-8');
  const doc3 = await Document.create({
    title: `Doc 3 ${ts}`,
    originalFilename: `doc3_${ts}.txt`,
    storedFilename: `test_doc3_${ts}.txt`,
    filePath: filePath3,
    fileSize: 25,
    fileType: 'txt',
    mimeType: 'text/plain',
    owner: userAId,
    status: 'processed',
  });

  // Create a document owned by User B
  const filePathB = path.join(uploadsDir, `test_doc_b_${ts}.txt`);
  fs.writeFileSync(filePathB, 'User B private content', 'utf-8');
  const docB = await Document.create({
    title: `Doc B ${ts}`,
    originalFilename: `doc_b_${ts}.txt`,
    storedFilename: `test_doc_b_${ts}.txt`,
    filePath: filePathB,
    fileSize: 22,
    fileType: 'txt',
    mimeType: 'text/plain',
    owner: userBId,
    status: 'processed',
  });

  // 4a. Cross-user bulk deletion attempt: User A attempts to delete User B's docB
  res = await fetch(`${API_BASE}/documents/${docB._id}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  assert(res.status === 403, 'Cross-user deletion attempt returns 403 Forbidden');

  // Verify User B document is still in MongoDB and on disk
  const checkDocB = await Document.findById(docB._id);
  assert(checkDocB !== null, 'User B document remains safe in MongoDB after cross-user delete attempt');
  assert(fs.existsSync(filePathB), 'User B document file remains on disk');

  // 4b. User A bulk deletes doc1 and doc2
  const bulkSelected = [doc1._id.toString(), doc2._id.toString()];
  let successCount = 0;
  for (const id of bulkSelected) {
    const delRes = await fetch(`${API_BASE}/documents/${id}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${tokenA}` }
    });
    if (delRes.status === 200) successCount++;
  }
  assert(successCount === 2, 'Bulk deletion sequentially deleted all 2 selected documents');

  // Verify both documents are gone from MongoDB
  const checkDoc1 = await Document.findById(doc1._id);
  const checkDoc2 = await Document.findById(doc2._id);
  assert(checkDoc1 === null && checkDoc2 === null, 'Bulk-deleted documents removed from MongoDB');

  // Verify both files are gone from disk
  assert(!fs.existsSync(filePath1), 'Bulk-deleted document 1 file removed from disk');
  assert(!fs.existsSync(filePath2), 'Bulk-deleted document 2 file removed from disk');

  // 4c. Partial Failure Resilience: Simulating disk file already removed before deletion
  if (fs.existsSync(filePath3)) fs.unlinkSync(filePath3);
  res = await fetch(`${API_BASE}/documents/${doc3._id}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  assert(res.status === 200, 'Deletion succeeds gracefully when disk file is already missing');
  const checkDoc3 = await Document.findById(doc3._id);
  assert(checkDoc3 === null, 'Document cleanly removed from MongoDB despite missing disk file');

  // 4d. Idempotent / Repeated deletion returns 404
  res = await fetch(`${API_BASE}/documents/${doc1._id}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  assert(res.status === 404, 'Deleting already-deleted document returns 404 (handled gracefully by frontend)');

  // Clean up User B fixture
  await fetch(`${API_BASE}/documents/${docB._id}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${tokenB}` }
  });
  if (fs.existsSync(filePathB)) fs.unlinkSync(filePathB);

  // Clean up users
  await User.deleteMany({ email: { $in: [userAEmail, userBEmail] } });

  await mongoose.disconnect();

  console.log('\n======================================================================');
  console.log(`TOTAL TESTS: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error('Test run failed with error:', err);
  process.exit(1);
});
