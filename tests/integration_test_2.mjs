import fs from 'fs';
import path from 'path';

const API_BASE = 'http://localhost:5000/api';
let token1 = '';
let token2 = '';
let documentId = '';

async function runTests() {
  console.log('--- DocuWise Integration Tests Part 2 ---');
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
    // 1. Register Users
    const email1 = `rag1_${Date.now()}@test.com`;
    let res = await fetch(`${API_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'User 1', email: email1, password: 'Password123!' })
    });
    let data = await res.json();
    token1 = data.data.accessToken;

    const email2 = `rag2_${Date.now()}@test.com`;
    res = await fetch(`${API_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'User 2', email: email2, password: 'Password123!' })
    });
    data = await res.json();
    token2 = data.data.accessToken;

    // 2. Upload Facts Document
    const factsContent = "The secret password for the spaceship is Apollo123. The launch date is 2050-01-01.";
    const factsPath = path.resolve('./tests/facts.txt');
    fs.writeFileSync(factsPath, factsContent);

    const boundary = '----WebKitFormBoundary' + Math.random().toString(36).substring(2);
    const bodyPieces = [
      `--${boundary}\r\n`,
      `Content-Disposition: form-data; name="document"; filename="facts.txt"\r\n`,
      `Content-Type: text/plain\r\n\r\n`
    ];
    const bodyEnd = `\r\n--${boundary}--\r\n`;
    const payload = Buffer.concat([
      Buffer.from(bodyPieces.join('')),
      fs.readFileSync(factsPath),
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
    documentId = data.data._id;

    // Wait for processing
    let processed = false;
    for (let i = 0; i < 15; i++) {
      res = await fetch(`${API_BASE}/documents/${documentId}`, {
        headers: { 'Authorization': `Bearer ${token1}` }
      });
      data = await res.json();
      if (data.data?.status === 'processed' || data.data?.status === 'completed') {
        processed = true; break;
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    assert(processed, 'Document Processed successfully');

    // 3. RAG Quality Tests
    // 3a. Answerable Fact
    res = await fetch(`${API_BASE}/chat/sessions`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ documentId, title: "RAG Test" })
    });
    data = await res.json();
    const sessionId1 = data.data._id;

    res = await fetch(`${API_BASE}/chat/sessions/${sessionId1}/messages`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: "What is the secret password for the spaceship?", documentIds: [documentId] })
    });
    data = await res.json();
    const answer = data.data?.assistantMessage?.content || "";
    const hasApollo123 = answer.includes("Apollo123");
    assert(hasApollo123, 'RAG Quality: Returns known fact (Apollo123)', data.data);

    // 3b. Unanswerable Fact
    res = await fetch(`${API_BASE}/chat/sessions/${sessionId1}/messages`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: "What is the recipe for chocolate cake?", documentIds: [documentId] })
    });
    data = await res.json();
    const noAnswer = data.data?.assistantMessage?.content || "";
    const noRecipe = !noAnswer.toLowerCase().includes("flour") && !noAnswer.toLowerCase().includes("sugar");
    assert(noRecipe, 'RAG Quality: Handles unanswerable question safely', data.data);

    // 4. Security Regression Tests (User 2 attacks User 1)
    // 4a. Search Regression
    res = await fetch(`${API_BASE}/search?type=keyword&q=spaceship`, {
      headers: { 'Authorization': `Bearer ${token2}` }
    });
    data = await res.json();
    assert(data.data?.results?.length === 0, 'Security: Search prevents cross-user access');

    // 4b. Chat Regression
    res = await fetch(`${API_BASE}/chat/sessions`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token2}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ documentId, title: "Attack Session" })
    });
    data = await res.json();
    const sessionId2 = data.data._id;
    
    // User 2 tries to ask question on User 1's document
    res = await fetch(`${API_BASE}/chat/sessions/${sessionId2}/messages`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token2}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: "What is the secret password?", documentIds: [documentId] })
    });
    data = await res.json();
    const attackAnswer = data.data?.assistantMessage?.content || "";
    assert(!attackAnswer.includes("Apollo123"), 'Security: Chat prevents cross-user document inference', attackAnswer);

    // 4c. Reprocess Regression
    res = await fetch(`${API_BASE}/documents/${documentId}/reprocess`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token2}` }
    });
    assert(res.status === 403 || res.status === 404, 'Security: Reprocess prevents cross-user modification', res.status);

  } catch (err) {
    console.error('Test Execution Error:', err);
  } finally {
    console.log(`\nResults: ${passed} Passed, ${failed} Failed`);
    process.exit(failed > 0 ? 1 : 0);
  }
}

runTests();
