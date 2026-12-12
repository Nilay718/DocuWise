const API_BASE = 'http://localhost:5000/api';

async function run() {
  // Login with QA Tester account
  const email = 'qa_test1@docuwise.com';
  const password = 'Password123!';
  
  let res = await fetch(`${API_BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  let data = await res.json();
  const token = data.data?.accessToken;

  if (!token) {
    console.error('Failed to log in:', data);
    process.exit(1);
  }

  // The IDs from the error screenshots/logs + one english document
  const docsToReprocess = [
    '6aca49f52cb3c8f2f220f7b3', // Hindi Image
    '6aca4a2a2cb3c8f2f220f7fe', // Handwritten English
    '6aba6f8e3dfe609725eec59f'  // English Document (PDF)
  ];
  
  for (const id of docsToReprocess) {
    res = await fetch(`${API_BASE}/documents/${id}/reprocess`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (res.ok) {
      console.log(`Reprocess triggered for ${id}`);
    } else {
      console.error(`Failed to trigger reprocess for ${id}`, await res.text());
    }
  }

  // Poll for status
  let allDone = false;
  for (let i = 0; i < 20; i++) {
    allDone = true;
    for (const id of docsToReprocess) {
      res = await fetch(`${API_BASE}/documents/${id}/status`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) {
        data = await res.json();
        const status = data.data.status;
        if (status !== 'processed' && status !== 'completed' && status !== 'failed') {
          allDone = false;
        }
        console.log(`Status of ${id}: ${status}`);
      } else {
        console.log(`Could not get status for ${id}`);
      }
    }
    if (allDone) break;
    await new Promise(r => setTimeout(r, 3000));
  }

  // Get full document text
  for (const id of docsToReprocess) {
    res = await fetch(`${API_BASE}/documents/${id}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (res.ok) {
      data = await res.json();
      console.log(`\nDocument ${id} Result:`);
      console.log(`Status: ${data.data.status}`);
      console.log(`Language: ${data.data.metadata?.detected_language || 'not found'}`);
      console.log(`Text preview: ${data.data.extractedText?.substring(0, 100).replace(/\n/g, ' ')}...`);
    }
  }
}
run();
