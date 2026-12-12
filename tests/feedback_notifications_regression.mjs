import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../server/.env') });

const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;
const User = (await import('../server/src/models/User.js')).default;
const Feedback = (await import('../server/src/models/Feedback.js')).default;
const Document = (await import('../server/src/models/Document.js')).default;
const Notification = (await import('../server/src/models/Notification.js')).default;
const notificationService = (await import('../server/src/services/notificationService.js')).default;

const API_BASE = 'http://localhost:5000/api';
const MONGO_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/docuwise';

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
  console.log('RUNNING FEEDBACK & ROLE-AWARE NOTIFICATIONS REGRESSION SUITE');
  console.log('======================================================================\n');

  await mongoose.connect(MONGO_URI);

  const ts = Date.now();
  const admin1Email = `notif_admin1_${ts}@test.com`;
  const admin2Email = `notif_admin2_${ts}@test.com`;
  const userAEmail = `notif_usera_${ts}@test.com`;
  const userBEmail = `notif_userb_${ts}@test.com`;
  const password = 'Password123!';

  // --- 1. SETUP USERS (2 Admins, 2 Regular Users) ---
  console.log('1. Setting up Test Users (2 Admins, 2 Regular Users)...');
  
  // Register Admin 1
  let res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin One', email: admin1Email, password })
  });
  let data = await res.json();
  const tokenAdmin1 = data.data?.accessToken;
  const admin1Id = data.data?.user?._id;
  await User.updateOne({ _id: admin1Id }, { role: 'admin' });

  // Register Admin 2
  res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin Two', email: admin2Email, password })
  });
  data = await res.json();
  const tokenAdmin2 = data.data?.accessToken;
  const admin2Id = data.data?.user?._id;
  await User.updateOne({ _id: admin2Id }, { role: 'admin' });

  // Register User A
  res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'User Alice', email: userAEmail, password })
  });
  data = await res.json();
  const tokenUserA = data.data?.accessToken;
  const userAId = data.data?.user?._id;

  // Register User B
  res = await fetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'User Bob', email: userBEmail, password })
  });
  data = await res.json();
  const tokenUserB = data.data?.accessToken;
  const userBId = data.data?.user?._id;

  assert(tokenAdmin1 && tokenAdmin2 && tokenUserA && tokenUserB, 'All 4 test users registered and tokens acquired');

  // --- 2. USER SUBMITS FEEDBACK -> ADMINS RECEIVE NOTIFICATIONS ---
  console.log('\n2. Testing Feedback Submission -> Multi-Admin Notification Delivery...');
  
  const feedbackTitle = `OCR misreads table on invoice ${ts}`;
  res = await fetch(`${API_BASE}/feedback`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${tokenUserA}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      type: 'ocr_issue',
      title: feedbackTitle,
      description: 'The second column amounts are offset by one row.'
    })
  });
  data = await res.json();
  const feedbackId = data.data?._id;
  assert(res.status === 201 && feedbackId, 'User A submitted feedback ticket successfully');

  // Admin 1 checks notifications
  res = await fetch(`${API_BASE}/notifications`, {
    headers: { 'Authorization': `Bearer ${tokenAdmin1}` }
  });
  data = await res.json();
  const admin1Notifs = data.data?.notifications || [];
  const admin1TicketNotif = admin1Notifs.find(n => n.referenceId === feedbackId);
  assert(admin1TicketNotif !== undefined, 'Admin 1 received persistent notification for submitted feedback');
  assert(admin1TicketNotif?.type === 'feedback_submitted', 'Admin notification type is feedback_submitted');
  assert(admin1TicketNotif?.link === '/admin/feedback', 'Admin notification links to /admin/feedback');
  assert(data.data?.unreadCount >= 1, 'Admin 1 unreadCount reflects unread notification');

  // Admin 2 checks notifications (Multiple admins verification)
  res = await fetch(`${API_BASE}/notifications`, {
    headers: { 'Authorization': `Bearer ${tokenAdmin2}` }
  });
  data = await res.json();
  const admin2Notifs = data.data?.notifications || [];
  const admin2TicketNotif = admin2Notifs.find(n => n.referenceId === feedbackId);
  assert(admin2TicketNotif !== undefined, 'Admin 2 also received notification without missing recipients');

  // User A should NOT have received an admin notification
  res = await fetch(`${API_BASE}/notifications`, {
    headers: { 'Authorization': `Bearer ${tokenUserA}` }
  });
  data = await res.json();
  const userANotifs = data.data?.notifications || [];
  const falseUserNotif = userANotifs.find(n => n.referenceId === feedbackId && n.type === 'feedback_submitted');
  assert(falseUserNotif === undefined, 'Submitting user did NOT receive admin submission notification');

  // --- 3. DEDUPLICATION: REPEATING SUBMISSION NOTIFICATION EVENT ---
  console.log('\n3. Testing Deduplication on Repeated / Retried Events...');
  const feedbackDoc = await Feedback.findById(feedbackId);
  await notificationService.notifyAdminsOnNewFeedback(feedbackDoc);
  
  res = await fetch(`${API_BASE}/notifications`, {
    headers: { 'Authorization': `Bearer ${tokenAdmin1}` }
  });
  data = await res.json();
  const matchingNotifs = (data.data?.notifications || []).filter(n => n.referenceId === feedbackId);
  assert(matchingNotifs.length === 1, 'Duplicate notifications prevented for same recipient and eventKey');

  // --- 4. ADMIN RESPONDS TO FEEDBACK -> USER NOTIFIED ---
  console.log('\n4. Testing Admin Triage -> Submitting User Notification...');

  // 4a. Status change + notes
  res = await fetch(`${API_BASE}/admin/feedback/${feedbackId}`, {
    method: 'PATCH',
    headers: {
      'Authorization': `Bearer ${tokenAdmin1}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      status: 'under_review',
      adminNotes: 'We are reproducing the table parsing issue now.'
    })
  });
  assert(res.status === 200, 'Admin 1 updated feedback to under_review with notes');

  // User A checks notifications
  res = await fetch(`${API_BASE}/notifications`, {
    headers: { 'Authorization': `Bearer ${tokenUserA}` }
  });
  data = await res.json();
  const userTicketNotifs = (data.data?.notifications || []).filter(n => n.referenceId === feedbackId);
  assert(userTicketNotifs.length === 1, 'User A received notification on status change and notes update');
  assert(userTicketNotifs[0]?.type === 'feedback_status_changed', 'Notification type is feedback_status_changed');
  assert(userTicketNotifs[0]?.link === '/feedback', 'Notification links to /feedback');
  assert(userTicketNotifs[0]?.message.includes('under review'), 'Notification message specifies updated status');

  // 4b. Notes update without status change
  res = await fetch(`${API_BASE}/admin/feedback/${feedbackId}`, {
    method: 'PATCH',
    headers: {
      'Authorization': `Bearer ${tokenAdmin1}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      status: 'under_review', // unchanged status
      adminNotes: 'A hotfix has been pushed to preprocessing parser.'
    })
  });
  assert(res.status === 200, 'Admin 1 added new resolution reply with unchanged status');

  res = await fetch(`${API_BASE}/notifications`, {
    headers: { 'Authorization': `Bearer ${tokenUserA}` }
  });
  data = await res.json();
  const replyNotif = (data.data?.notifications || []).find(n => n.type === 'feedback_replied');
  assert(replyNotif !== undefined, 'User A received feedback_replied notification for new admin notes');

  // 4c. Idempotent / unchanged update does NOT generate duplicate notifications
  res = await fetch(`${API_BASE}/admin/feedback/${feedbackId}`, {
    method: 'PATCH',
    headers: {
      'Authorization': `Bearer ${tokenAdmin1}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      status: 'under_review',
      adminNotes: 'A hotfix has been pushed to preprocessing parser.'
    })
  });
  assert(res.status === 200, 'Admin submitted identical update payload');

  res = await fetch(`${API_BASE}/notifications`, {
    headers: { 'Authorization': `Bearer ${tokenUserA}` }
  });
  data = await res.json();
  const currentCount = (data.data?.notifications || []).length;
  assert(currentCount === 2, 'No new notification generated when status and notes are unchanged');

  // --- 5. NOTIFICATION MANAGEMENT & READ / UNREAD STATE ---
  console.log('\n5. Testing Notification Read/Unread and Management Actions...');

  // User A has 2 unread notifications
  assert(data.data?.unreadCount === 2, 'User A initial unread count is 2');
  const notif1 = data.data?.notifications[0];
  const notif2 = data.data?.notifications[1];

  // Mark single notification as read
  res = await fetch(`${API_BASE}/notifications/${notif1._id}/read`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${tokenUserA}` }
  });
  data = await res.json();
  assert(res.status === 200 && data.data?.notification?.isRead === true, 'Mark individual notification as read');
  assert(data.data?.unreadCount === 1, 'Unread count updated to 1 after marking individual read');

  // Mark all as read
  res = await fetch(`${API_BASE}/notifications/read-all`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${tokenUserA}` }
  });
  data = await res.json();
  assert(res.status === 200 && data.data?.unreadCount === 0, 'Mark all notifications as read updates unreadCount to 0');

  // Fetch to verify persistence after refresh
  res = await fetch(`${API_BASE}/notifications`, {
    headers: { 'Authorization': `Bearer ${tokenUserA}` }
  });
  data = await res.json();
  assert(data.data?.unreadCount === 0 && data.data?.notifications.every(n => n.isRead), 'Read state persists across queries');

  // --- 6. AUTHORIZATION & CROSS-USER ISOLATION ---
  console.log('\n6. Testing Authorization and Cross-User Isolation...');

  // Unauthenticated access
  res = await fetch(`${API_BASE}/notifications`);
  assert(res.status === 401, 'Unauthenticated GET /notifications returns 401');

  res = await fetch(`${API_BASE}/notifications/${notif1._id}/read`, { method: 'PATCH' });
  assert(res.status === 401, 'Unauthenticated PATCH /notifications/:id/read returns 401');

  // User B tries to read User A's notification
  res = await fetch(`${API_BASE}/notifications/${notif1._id}/read`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${tokenUserB}` }
  });
  assert(res.status === 403, 'Cross-user mark as read returns 403 Forbidden');

  // User B tries to delete User A's notification
  res = await fetch(`${API_BASE}/notifications/${notif1._id}/`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${tokenUserB}` }
  });
  assert(res.status === 403, 'Cross-user delete returns 403 Forbidden');

  // Non-existent notification ID
  const fakeId = new mongoose.Types.ObjectId();
  res = await fetch(`${API_BASE}/notifications/${fakeId}/read`, {
    method: 'PATCH',
    headers: { 'Authorization': `Bearer ${tokenUserA}` }
  });
  assert(res.status === 404, 'Non-existent notification returns 404 Not Found');

  // --- 7. DELETION ACTIONS & INTEGRITY PRESERVATION ---
  console.log('\n7. Testing Deletion Actions & Integrity Preservation...');

  // Delete individual notification
  res = await fetch(`${API_BASE}/notifications/${notif1._id}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${tokenUserA}` }
  });
  assert(res.status === 200, 'Delete individual notification returns 200');

  // Verify notif1 is removed from DB
  const checkNotif1 = await Notification.findById(notif1._id);
  assert(checkNotif1 === null, 'Deleted notification cleanly removed from MongoDB');

  // Verify referenced feedback ticket was NOT deleted!
  const checkFeedback = await Feedback.findById(feedbackId);
  assert(checkFeedback !== null, 'Deleting notification DOES NOT delete associated feedback ticket');

  // Delete read notifications
  res = await fetch(`${API_BASE}/notifications/read`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${tokenUserA}` }
  });
  assert(res.status === 200, 'Delete read notifications returns 200');

  // Create another notification for User A and test Delete All
  await notificationService.createNotification({
    recipient: userAId,
    type: 'general',
    title: 'Test Notification',
    message: 'Testing delete all',
    link: '/dashboard'
  });

  res = await fetch(`${API_BASE}/notifications/all`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${tokenUserA}` }
  });
  data = await res.json();
  assert(res.status === 200 && data.data?.deletedCount >= 1, 'Delete all notifications returns 200 and deletedCount');

  res = await fetch(`${API_BASE}/notifications`, {
    headers: { 'Authorization': `Bearer ${tokenUserA}` }
  });
  data = await res.json();
  assert(data.data?.notifications?.length === 0, 'User A notification list is now empty');

  // Verify feedback ticket STILL exists after delete-all
  const finalCheckFeedback = await Feedback.findById(feedbackId);
  assert(finalCheckFeedback !== null, 'Feedback ticket remains intact after bulk notification deletion');

  // --- 8. CLEANUP FIXTURES ---
  console.log('\n8. Cleaning up test fixtures...');
  await Notification.deleteMany({ recipient: { $in: [admin1Id, admin2Id, userAId, userBId] } });
  await Feedback.deleteMany({ _id: feedbackId });
  await User.deleteMany({ email: { $in: [admin1Email, admin2Email, userAEmail, userBEmail] } });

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
