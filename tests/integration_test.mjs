import fs from 'fs';
import path from 'path';

const API_BASE = 'http://localhost:5000/api';
let token1 = '';
let token2 = '';
let documentId = '';

async function runTests() {
  console.log('--- DocuWise Integration Tests ---');
  let passed = 0;
  let failed = 0;

  const assert = (condition, name, details) => {
    if (condition) {
      console.log(`✅ PASS: ${name}`);
      passed++;
    } else {
      console.error(`❌ FAIL: ${name}`, details || '');
      failed++;
    }
  };

  try {
    // 1. Register User 1
    const email1 = `test1_${Date.now()}@test.com`;
    let res = await fetch(`${API_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test User 1', email: email1, password: 'Password123!' })
    });
    let data = await res.json();
    assert(res.ok && data.data?.accessToken, 'Registration (User 1)', data);
    token1 = data.data.accessToken;

    // 2. Login User 1
    res = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email1, password: 'Password123!' })
    });
    data = await res.json();
    assert(res.ok && data.data?.accessToken, 'Login (User 1)', data);

    // 3. Invalid Token Rejection
    res = await fetch(`${API_BASE}/documents`, {
      headers: { 'Authorization': 'Bearer invalid_token' }
    });
    assert(res.status === 401, 'Invalid Token Rejection', res.status);

    // 4. Authenticated Document Upload
    const pdfPath = path.resolve('./tests/test_document.pdf');
    const pdfStats = fs.statSync(pdfPath);
    
    // Manual multipart/form-data for Node.js fetch without external libraries
    const boundary = '----WebKitFormBoundary' + Math.random().toString(36).substring(2);
    const pdfContent = fs.readFileSync(pdfPath);
    
    const bodyPieces = [
      `--${boundary}\r\n`,
      `Content-Disposition: form-data; name="document"; filename="test_document.pdf"\r\n`,
      `Content-Type: application/pdf\r\n\r\n`
    ];
    
    const bodyEnd = `\r\n--${boundary}--\r\n`;
    const payload = Buffer.concat([
      Buffer.from(bodyPieces.join('')),
      pdfContent,
      Buffer.from(bodyEnd)
    ]);

    res = await fetch(`${API_BASE}/documents`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token1}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': payload.length
      },
      body: payload
    });
    data = await res.json();
    assert(res.ok && data.data?._id, 'Authenticated Document Upload', data);
    documentId = data.data._id;

    // 5. Unsupported File Rejection
    const badPayload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="test.xyz"\r\nContent-Type: text/xyz\r\n\r\n`),
      Buffer.from('fake data'),
      Buffer.from(bodyEnd)
    ]);
    res = await fetch(`${API_BASE}/documents`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token1}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`
      },
      body: badPayload
    });
    assert(res.status === 400 || res.status === 500, 'Unsupported File Rejection', await res.text());

    // 6. Processing Status Polling
    console.log('Waiting for document to process...');
    let processed = false;
    for (let i = 0; i < 15; i++) {
      res = await fetch(`${API_BASE}/documents/${documentId}`, {
        headers: { 'Authorization': `Bearer ${token1}` }
      });
      data = await res.json();
      if (data.data?.status === 'processed' || data.data?.status === 'completed') {
        processed = true;
        assert(true, 'Document Processing Successful', data.data.status);
        break;
      } else if (data.data?.status === 'failed') {
        assert(false, 'Document Processing Failed', data.data.error);
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    if (!processed) assert(false, 'Document Processing Timeout');

    // 7. Search (Keyword)
    res = await fetch(`${API_BASE}/search?type=keyword&q=test`, {
      headers: { 'Authorization': `Bearer ${token1}` }
    });
    data = await res.json();
    assert(res.ok && data.data?.results, 'Keyword Search', data.data);

    // 7a. Empty Search Results
    res = await fetch(`${API_BASE}/search?type=keyword&q=supercalifragilisticexpialidocious`, {
      headers: { 'Authorization': `Bearer ${token1}` }
    });
    data = await res.json();
    assert(res.ok && data.data?.results?.length === 0, 'Empty Search Results', data.data);

    // 8. AI Chat / RAG
    // 8a. Create Session
    res = await fetch(`${API_BASE}/chat/sessions`, {
      method: 'POST',
      headers: { 
        'Authorization': `Bearer ${token1}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ documentId, title: "Integration Test Session" })
    });
    data = await res.json();
    assert(res.ok && data.data?._id, 'Create Chat Session', data.data);
    const sessionId = data.data._id;

    // 8b. Send Message
    res = await fetch(`${API_BASE}/chat/sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: { 
        'Authorization': `Bearer ${token1}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ question: "What is this document about?", documentIds: [documentId] })
    });
    data = await res.json();
    assert(res.ok && data.data?.assistantMessage?.content, 'AI Chat (RAG)', data.data);

    // 9. Download
    res = await fetch(`${API_BASE}/documents/${documentId}/download`, {
      headers: { 'Authorization': `Bearer ${token1}` }
    });
    assert(res.ok && res.headers.get('content-type') === 'application/pdf', 'Document Download', res.status);

    // 10. Cross-User Isolation
    const email2 = `test2_${Date.now()}@test.com`;
    res = await fetch(`${API_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test User 2', email: email2, password: 'Password123!' })
    });
    data = await res.json();
    token2 = data.data.accessToken;

    res = await fetch(`${API_BASE}/documents/${documentId}`, {
      headers: { 'Authorization': `Bearer ${token2}` }
    });
    assert(res.status === 403 || res.status === 404, 'Cross-User Document Isolation', res.status);

    // 11. Deletion
    res = await fetch(`${API_BASE}/documents/${documentId}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${token1}` }
    });
    assert(res.ok, 'Document Deletion', res.status);

    // Verify deletion
    res = await fetch(`${API_BASE}/documents/${documentId}`, {
      headers: { 'Authorization': `Bearer ${token1}` }
    });
    assert(res.status === 404, 'Verify Deletion', res.status);

  } catch (err) {
    console.error('Test Execution Error:', err);
  } finally {
    console.log(`\nResults: ${passed} Passed, ${failed} Failed`);
    process.exit(failed > 0 ? 1 : 0);
  }
}

runTests();
