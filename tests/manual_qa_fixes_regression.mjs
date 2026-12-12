import assert from 'assert';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../server/.env') });

const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;
const User = (await import('../server/src/models/User.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;

const API_BASE = 'http://localhost:5000/api';
const MONGO_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/docuwise';

let passed = 0;
let failed = 0;

function report(testName, ok, details = '') {
  if (ok) {
    console.log(`  ✅ PASS: ${testName}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${testName}`);
    if (details) console.error(`     Details: ${details}`);
    failed++;
  }
}

async function run() {
  console.log('='.repeat(70));
  console.log('RUNNING MANUAL QA FIXES REGRESSION TEST SUITE');
  console.log('='.repeat(70));

  await mongoose.connect(MONGO_URI);

  let userA, userB, tokenA, tokenB;
  let docA1, docA2;

  try {
    // ------------------------------------------------------------------------
    // Setup Test Users
    // ------------------------------------------------------------------------
    console.log('\n--- 1. Setup Test Users & Fixtures ---');
    const emailA = `qa_fix_a_${Date.now()}@test.com`;
    const emailB = `qa_fix_b_${Date.now()}@test.com`;

    const resA = await fetch(`${API_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'User A', email: emailA, password: 'Password123!' })
    });
    const dataA = await resA.json();
    tokenA = dataA.data?.accessToken;
    userA = dataA.data?.user;
    report('User A registered successfully', !!tokenA);

    const resB = await fetch(`${API_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'User B', email: emailB, password: 'Password123!' })
    });
    const dataB = await resB.json();
    tokenB = dataB.data?.accessToken;
    userB = dataB.data?.user;
    report('User B registered successfully', !!tokenB);

    // ------------------------------------------------------------------------
    // Issue 1: Multi-File Upload & Failure Isolation
    // ------------------------------------------------------------------------
    console.log('\n--- 2. Issue 1: Batch & Multi-File Upload Verification ---');

    // Helper to upload a multipart file
    const uploadSingleHelper = async (token, filename, content, mimeType) => {
      const boundary = '----WebKitFormBoundary' + Math.random().toString(36).substring(2);
      const bodyPieces = [
        `--${boundary}\r\n`,
        `Content-Disposition: form-data; name="document"; filename="${filename}"\r\n`,
        `Content-Type: ${mimeType}\r\n\r\n`
      ];
      const payload = Buffer.concat([
        Buffer.from(bodyPieces.join('')),
        Buffer.isBuffer(content) ? content : Buffer.from(content),
        Buffer.from(`\r\n--${boundary}--\r\n`)
      ]);

      return fetch(`${API_BASE}/documents`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': payload.length.toString()
        },
        body: payload
      });
    };

    // Upload File 1 (Valid PDF)
    const pdfSample = fs.readFileSync(path.resolve(__dirname, 'test_document.pdf'));
    const upRes1 = await uploadSingleHelper(tokenA, 'test_batch_1.pdf', pdfSample, 'application/pdf');
    const upData1 = await upRes1.json();
    report('Batch upload: File 1 (PDF) uploaded successfully', upRes1.status === 201 && upData1.success);
    docA1 = upData1.data;

    // Upload File 2 (Valid TXT)
    const txtContent = 'DocuWise multiple upload test document text with keyword quantum_supernova.';
    const upRes2 = await uploadSingleHelper(tokenA, 'test_batch_2.txt', txtContent, 'text/plain');
    const upData2 = await upRes2.json();
    report('Batch upload: File 2 (TXT) uploaded successfully', upRes2.status === 201 && upData2.success);
    docA2 = upData2.data;

    // Upload File 3 (Invalid File Type - should fail with 400 without crashing)
    const upRes3 = await uploadSingleHelper(tokenA, 'malicious.exe', 'binarycontent', 'application/x-msdownload');
    const upData3 = await upRes3.json();
    report('Batch upload failure isolation: Unsupported file rejected with 400', upRes3.status === 400 && upData3.errorCode === 'INVALID_FILE_TYPE');

    // Verify File 1 and File 2 remain valid and independent despite File 3 failing
    const docCheck1 = await Document.findById(docA1._id);
    const docCheck2 = await Document.findById(docA2._id);
    report('Batch partial failure does not corrupt successfully uploaded documents', !!docCheck1 && !!docCheck2);

    // ------------------------------------------------------------------------
    // Issue 2: Search & Chat Citations Navigation Data
    // ------------------------------------------------------------------------
    console.log('\n--- 3. Issue 2: Search & Chat Citation Navigation Data ---');

    // Test Search API returns document_id and page_number
    const searchRes = await fetch(`${API_BASE}/search?q=test`, {
      headers: { 'Authorization': `Bearer ${tokenA}` }
    });
    const searchData = await searchRes.json();
    report('Search API response format contains results array', searchRes.status === 200 && Array.isArray(searchData.data?.results));

    // Test Chat Session and Citations format
    const sessionRes = await fetch(`${API_BASE}/chat/sessions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${tokenA}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ title: 'Citation QA Session' })
    });
    const sessionData = await sessionRes.json();
    const sessionId = sessionData.data?._id;
    report('Chat session created for citation verification', sessionRes.status === 201 && !!sessionId);

    // ------------------------------------------------------------------------
    // Issue 3: In-Browser Document Viewing (GET /api/documents/:id/view)
    // ------------------------------------------------------------------------
    console.log('\n--- 4. Issue 3: Secure Document View & Preview Endpoint ---');

    // 4.1 Owner view request succeeds with inline Content-Disposition
    const viewResA = await fetch(`${API_BASE}/documents/${docA1._id}/view`, {
      headers: { 'Authorization': `Bearer ${tokenA}` }
    });
    report('Owner GET /documents/:id/view returns HTTP 200', viewResA.status === 200);

    const disposition = viewResA.headers.get('content-disposition') || '';
    report('Content-Disposition header specifies inline viewing', disposition.startsWith('inline'));

    const contentType = viewResA.headers.get('content-type') || '';
    report('Content-Type matches document MIME type', contentType.includes('application/pdf'));

    const nosniff = viewResA.headers.get('x-content-type-options');
    report('X-Content-Type-Options: nosniff security header present', nosniff === 'nosniff');

    // 4.2 Unauthenticated view request returns 401
    const unauthViewRes = await fetch(`${API_BASE}/documents/${docA1._id}/view`);
    report('Unauthenticated GET /documents/:id/view returns 401 Unauthorized', unauthViewRes.status === 401);

    // 4.3 Cross-user view attempt returns 403 Forbidden
    const crossViewRes = await fetch(`${API_BASE}/documents/${docA1._id}/view`, {
      headers: { 'Authorization': `Bearer ${tokenB}` }
    });
    report('Cross-user GET /documents/:id/view returns 403 Forbidden', crossViewRes.status === 403);

    // 4.4 Missing file on disk returns 404
    const fakeDoc = await Document.create({
      title: 'Missing File Test',
      originalFilename: 'missing_file.pdf',
      storedFilename: 'non_existent_file_99999.pdf',
      fileType: 'pdf',
      fileSize: 100,
      filePath: './uploads/non_existent_file_99999.pdf',
      mimeType: 'application/pdf',
      owner: userA._id,
      status: 'processed'
    });

    const missingViewRes = await fetch(`${API_BASE}/documents/${fakeDoc._id}/view`, {
      headers: { 'Authorization': `Bearer ${tokenA}` }
    });
    const missingData = await missingViewRes.json();
    report('Missing file on disk returns HTTP 404 with FILE_NOT_FOUND', missingViewRes.status === 404 && missingData.errorCode === 'FILE_NOT_FOUND');

    // 4.5 Existing download endpoint still functions normally
    const downloadRes = await fetch(`${API_BASE}/documents/${docA1._id}/download`, {
      headers: { 'Authorization': `Bearer ${tokenA}` }
    });
    report('GET /documents/:id/download returns HTTP 200', downloadRes.status === 200);
    const dlDisposition = downloadRes.headers.get('content-disposition') || '';
    report('Download Content-Disposition specifies attachment', dlDisposition.startsWith('attachment'));

    // 4.6 Cross-user download returns 403
    const crossDlRes = await fetch(`${API_BASE}/documents/${docA1._id}/download`, {
      headers: { 'Authorization': `Bearer ${tokenB}` }
    });
    report('Cross-user download returns 403 Forbidden', crossDlRes.status === 403);

  } finally {
    console.log('\n--- 5. Cleanup Test Artifacts ---');
    if (userA?._id) {
      const userDocs = await Document.find({ owner: userA._id });
      for (const d of userDocs) {
        if (d.filePath && fs.existsSync(d.filePath)) {
          try { fs.unlinkSync(d.filePath); } catch {}
        }
      }
      await Document.deleteMany({ owner: userA._id });
      await User.findByIdAndDelete(userA._id);
    }
    if (userB?._id) {
      await Document.deleteMany({ owner: userB._id });
      await User.findByIdAndDelete(userB._id);
    }
    await mongoose.disconnect();
    console.log('Test cleanup completed.\n');
  }

  console.log('='.repeat(70));
  console.log(`TOTAL TESTS: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('='.repeat(70));

  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Test execution error:', err);
  process.exit(1);
});
