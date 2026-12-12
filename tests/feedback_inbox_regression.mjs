import mongoose from '../server/node_modules/mongoose/index.js';
import User from '../server/src/models/User.js';
import Document from '../server/src/models/Document.js';
import Feedback from '../server/src/models/Feedback.js';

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
  console.log('RUNNING DOCUWISE FEEDBACK INBOX & PRIVACY REGRESSION SUITE');
  console.log('======================================================================\n');

  await mongoose.connect(MONGO_URI);

  const ts = Date.now();
  const userAEmail = `user_a_fb_${ts}@test.com`;
  const userBEmail = `user_b_fb_${ts}@test.com`;
  const adminEmail = `admin_fb_${ts}@test.com`;
  const password = 'Password123!';

  // --- 1. SETUP USERS ---
  console.log('1. Setting up User A, User B, and Admin...');

  // User A
  let res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Alice Feedback', email: userAEmail, password })
  });
  let data = await res.json();
  const tokenA = data.data?.accessToken;
  const userAId = data.data?.user?._id;
  assert(tokenA && userAId, 'User A registered successfully');

  // User B
  res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Bob Inactive', email: userBEmail, password })
  });
  data = await res.json();
  const tokenB = data.data?.accessToken;
  const userBId = data.data?.user?._id;
  assert(tokenB && userBId, 'User B registered successfully');

  // Admin
  res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin Triage', email: adminEmail, password })
  });
  data = await res.json();
  const adminToken = data.data?.accessToken;
  const adminId = data.data?.user?._id;
  await User.updateOne({ _id: adminId }, { role: 'admin' });
  assert(adminToken && adminId, 'Admin registered and elevated to admin role');

  // Create mock document owned by User A
  const docA = await Document.create({
    owner: userAId,
    originalFilename: `confidential_report_${ts}.pdf`,
    storedFilename: `stored_${ts}.pdf`,
    filePath: `server/uploads/stored_${ts}.pdf`,
    fileType: 'pdf',
    fileSize: 1048576,
    extractedText: 'CONFIDENTIAL_FINANCIAL_REVENUE_METRICS_DO_NOT_LEAK',
    status: 'processed',
    aiStatus: 'completed',
    ocrStatus: 'completed',
    isOcrProcessed: true,
    pageCount: 14,
    chunkCount: 22,
    metadata: { ocr_quality_warning: true }
  });
  assert(docA && docA._id, 'Mock document created for User A');

  // --- 2. AUTHENTICATION & INPUT VALIDATION GUARDS ---
  console.log('\n2. Testing Submission Validation & Security Controls...');

  // Unauthenticated submission
  res = await fetch(`${API_BASE}/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'bug', title: 'Test Bug', description: 'Testing bug description' })
  });
  assert(res.status === 401, 'Unauthenticated POST /feedback returns 401');

  // Title too short (< 3 chars)
  res = await fetch(`${API_BASE}/feedback`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'bug', title: 'ab', description: 'Testing bug description' })
  });
  assert(res.status === 400, 'POST /feedback rejects title < 3 chars with 400');

  // Description too short (< 5 chars)
  res = await fetch(`${API_BASE}/feedback`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'bug', title: 'Valid Title', description: '1234' })
  });
  assert(res.status === 400, 'POST /feedback rejects description < 5 chars with 400');

  // Invalid type
  res = await fetch(`${API_BASE}/feedback`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'arbitrary_exploit', title: 'Valid Title', description: 'Testing bug description' })
  });
  assert(res.status === 400, 'POST /feedback rejects invalid type enum with 400');

  // Client attempts to forge userId
  res = await fetch(`${API_BASE}/feedback`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userId: userBId.toString(),
      type: 'bug',
      title: 'Forged User Ticket',
      description: 'Attempting to submit as another user'
    })
  });
  assert(res.status === 400, 'POST /feedback rejects forged userId field with 400 Validation Error');

  // Client attempts to forge status
  res = await fetch(`${API_BASE}/feedback`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      status: 'resolved',
      type: 'bug',
      title: 'Forged Status Ticket',
      description: 'Attempting to create ticket directly as resolved'
    })
  });
  assert(res.status === 400, 'POST /feedback rejects client-supplied status with 400 Validation Error');

  // Client attempts to inject raw document text in metadata
  res = await fetch(`${API_BASE}/feedback`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'bug',
      title: 'Attempt Injection',
      description: 'Attempting to inject raw text',
      metadata: {
        extractedText: 'Injected confidential document body'
      }
    })
  });
  assert(res.status === 400, 'POST /feedback rejects metadata injection of extractedText with 400');

  // --- 3. DOCUMENT REFERENCE & CROSS-USER OWNERSHIP ISOLATION ---
  console.log('\n3. Testing Document Attachment & Cross-User Isolation...');

  // User B attempts to reference User A's document
  res = await fetch(`${API_BASE}/feedback`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${tokenB}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'ocr_issue',
      title: 'Cross Tenant Reference Attack',
      description: 'User B attempting to reference User A document',
      documentId: docA._id.toString()
    })
  });
  data = await res.json();
  assert(
    res.status === 403 && data.errorCode === 'FORBIDDEN_DOCUMENT_OWNERSHIP',
    'Cross-tenant document reference is rejected with 403 FORBIDDEN_DOCUMENT_OWNERSHIP'
  );

  // User A submits valid feedback referencing their own document
  res = await fetch(`${API_BASE}/feedback`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'ocr_issue',
      title: `OCR Misread on page 14 of receipt_${ts}`,
      description: 'The total amounts on page 14 have garbled characters after processing.',
      documentId: docA._id.toString()
    })
  });
  data = await res.json();
  const feedbackA = data.data;
  assert(res.status === 201 && feedbackA?._id, 'User A successfully submitted feedback with document reference');

  // Verify safe technical diagnostics stored in MongoDB
  const fbRecord = await Feedback.findById(feedbackA._id);
  assert(
    fbRecord.metadata?.fileType === 'pdf' &&
    fbRecord.metadata?.pageCount === 14 &&
    fbRecord.metadata?.ocrStatus === 'completed' &&
    fbRecord.metadata?.isOcrProcessed === true &&
    fbRecord.metadata?.ocrQualityWarning === true,
    'Feedback stores safe technical diagnostics (fileType, pageCount, ocrStatus, warning)'
  );

  // CRITICAL PRIVACY VERIFICATION: Raw text, file paths, and download links are NEVER stored
  assert(
    !fbRecord.metadata?.extractedText &&
    !fbRecord.metadata?.filePath &&
    !fbRecord.metadata?.storedFilename &&
    !fbRecord.metadata?.downloadUrl,
    'PRIVACY GUARANTEE: Raw document text, file paths, and download URLs are NEVER stored in feedback'
  );

  // User B submits general feedback without document
  res = await fetch(`${API_BASE}/feedback`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${tokenB}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'feature_request',
      title: 'Dark mode contrast enhancement',
      description: 'Please consider increasing contrast for tables in dark mode.'
    })
  });
  data = await res.json();
  const feedbackB = data.data;
  assert(res.status === 201 && feedbackB?._id, 'User B successfully submitted general feedback');

  // --- 4. USER FEEDBACK ISOLATION (GET /api/feedback/my) ---
  console.log('\n4. Testing User Isolation on GET /api/feedback/my...');

  // User A gets their own feedback
  res = await fetch(`${API_BASE}/feedback/my`, {
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  data = await res.json();
  const myItemsA = data.data?.feedback || [];
  assert(
    myItemsA.some(f => f._id === feedbackA._id) && !myItemsA.some(f => f._id === feedbackB._id),
    'User A only sees their own feedback ticket, never User B tickets'
  );

  // User B gets their own feedback
  res = await fetch(`${API_BASE}/feedback/my`, {
    headers: { 'Authorization': `Bearer ${tokenB}` }
  });
  data = await res.json();
  const myItemsB = data.data?.feedback || [];
  assert(
    myItemsB.some(f => f._id === feedbackB._id) && !myItemsB.some(f => f._id === feedbackA._id),
    'User B only sees their own feedback ticket, never User A tickets'
  );

  // Verify response payload does NOT leak private text
  const payloadItem = myItemsA.find(f => f._id === feedbackA._id);
  assert(
    !payloadItem?.metadata?.extractedText &&
    !payloadItem?.metadata?.filePath &&
    !payloadItem?.metadata?.downloadUrl,
    'User response payload contains zero private document contents or download links'
  );

  // --- 5. ADMIN FEEDBACK INBOX (GET /api/admin/feedback) ---
  console.log('\n5. Testing Admin Authorization & Feedback Inbox...');

  // Unauthenticated GET /api/admin/feedback
  res = await fetch(`${API_BASE}/admin/feedback`);
  assert(res.status === 401, 'Unauthenticated GET /admin/feedback returns 401');

  // Regular user GET /api/admin/feedback
  res = await fetch(`${API_BASE}/admin/feedback`, {
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  assert(res.status === 403, 'Regular user GET /admin/feedback returns 403 Forbidden');

  // Admin GET /api/admin/feedback
  res = await fetch(`${API_BASE}/admin/feedback`, {
    headers: { 'Authorization': `Bearer ${adminToken}` }
  });
  data = await res.json();
  const adminInbox = data.data?.feedback || [];
  assert(
    res.status === 200 &&
    adminInbox.some(f => f._id === feedbackA._id) &&
    adminInbox.some(f => f._id === feedbackB._id),
    'Admin successfully accesses inbox containing tickets from all users'
  );

  // Submitting user populated
  const populatedTicket = adminInbox.find(f => f._id === feedbackA._id);
  assert(
    populatedTicket?.userId?.name === 'Alice Feedback' &&
    populatedTicket?.userId?.email === userAEmail,
    'Admin inbox populates submitting user name and email'
  );

  // Search by keyword in title
  res = await fetch(`${API_BASE}/admin/feedback?search=receipt_${ts}`, {
    headers: { 'Authorization': `Bearer ${adminToken}` }
  });
  data = await res.json();
  const searchResults = data.data?.feedback || [];
  assert(
    searchResults.some(f => f._id === feedbackA._id) && !searchResults.some(f => f._id === feedbackB._id),
    'Admin search filters tickets by title and description keywords'
  );

  // Filter by status=open
  res = await fetch(`${API_BASE}/admin/feedback?status=open`, {
    headers: { 'Authorization': `Bearer ${adminToken}` }
  });
  data = await res.json();
  assert(data.data?.feedback?.every(f => f.status === 'open'), 'Admin inbox filters strictly by status=open');

  // --- 6. ADMIN TRIAGE & STATUS TRANSITIONS (PATCH /api/admin/feedback/:id) ---
  console.log('\n6. Testing Admin Triage & Status Workflow...');

  // Regular user attempts PATCH /admin/feedback/:id
  res = await fetch(`${API_BASE}/admin/feedback/${feedbackA._id}`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'resolved' })
  });
  assert(res.status === 403, 'Regular user PATCH /admin/feedback/:id returns 403 Forbidden');

  // Admin updates with invalid status
  res = await fetch(`${API_BASE}/admin/feedback/${feedbackA._id}`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'unsupported_status' })
  });
  assert(res.status === 400, 'Admin PATCH with invalid status returns 400 Validation Error');

  // Admin attempts self-duplicate
  res = await fetch(`${API_BASE}/admin/feedback/${feedbackA._id}`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ duplicateOf: feedbackA._id })
  });
  assert(res.status === 400, 'Admin PATCH cannot mark ticket as duplicate of itself (400)');

  // Admin updates status to 'under_review' with adminNotes
  const resolutionNote = 'Tesseract OCR confidence threshold adjusted. Scheduled for patch release.';
  res = await fetch(`${API_BASE}/admin/feedback/${feedbackA._id}`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      status: 'under_review',
      adminNotes: resolutionNote
    })
  });
  data = await res.json();
  assert(
    res.status === 200 && data.data?.status === 'under_review' && data.data?.adminNotes === resolutionNote,
    'Admin updates ticket to under_review with resolution adminNotes'
  );

  // User A views updated ticket in /feedback/my
  res = await fetch(`${API_BASE}/feedback/my`, {
    headers: { 'Authorization': `Bearer ${tokenA}` }
  });
  data = await res.json();
  const updatedTicketForUser = data.data?.feedback?.find(f => f._id === feedbackA._id);
  assert(
    updatedTicketForUser?.status === 'under_review' &&
    updatedTicketForUser?.adminNotes === resolutionNote,
    'Submitting user sees updated status and admin resolution notes'
  );

  // Admin transitions status to 'resolved'
  res = await fetch(`${API_BASE}/admin/feedback/${feedbackA._id}`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'resolved' })
  });
  data = await res.json();
  assert(res.status === 200 && data.data?.status === 'resolved', 'Admin marks ticket as resolved');

  // --- 7. CLEANUP ---
  console.log('\n7. Cleaning up test data...');
  await Feedback.deleteMany({ _id: { $in: [feedbackA._id, feedbackB._id] } });
  await Document.deleteOne({ _id: docA._id });
  await User.deleteMany({ _id: { $in: [userAId, userBId, adminId] } });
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
