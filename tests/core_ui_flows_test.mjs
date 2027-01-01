/**
 * Isolated frontend SSR smoke tests across core authenticated, document, feedback,
 * and admin pages via Vite SSR (Phase 4, P1-4).
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const viteMod = await import(pathToFileURL(path.resolve('client/node_modules/vite/dist/node/index.js')).href);
const reactMod = await import(pathToFileURL(path.resolve('client/node_modules/react/index.js')).href);
const reactDomServer = await import(pathToFileURL(path.resolve('client/node_modules/react-dom/server.js')).href);
const routerMod = await import(pathToFileURL(path.resolve('client/node_modules/react-router-dom/dist/index.js')).href);

const vite = await viteMod.createServer({
  root: path.resolve('client'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'silent',
});

let passed = 0;
let failed = 0;

try {
  const React = reactMod.default;
  const { MemoryRouter } = routerMod;
  const authContextMod = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { AuthProvider } = authContextMod;

  const pageChecks = [
    { path: '/src/pages/LoginPage.jsx', route: '/login', expectText: 'Sign in' },
    { path: '/src/pages/RegisterPage.jsx', route: '/register', expectText: 'Create' },
    { path: '/src/pages/UploadPage.jsx', route: '/upload', expectText: 'PDF' },
    { path: '/src/pages/DocumentsPage.jsx', route: '/documents', expectText: '' },
    { path: '/src/pages/DocumentStudioPage.jsx', route: '/studio/new', expectText: 'DocuWise Writing Studio' },
    { path: '/src/pages/DocumentDetailPage.jsx', route: '/documents/6b11049cd89c9b2b70ef9981', expectText: '' },
    { path: '/src/pages/ProfilePage.jsx', route: '/profile', expectText: 'Profile' },
    { path: '/src/pages/FeedbackPage.jsx', route: '/feedback', expectText: 'Feedback' },
    { path: '/src/pages/AdminDashboardPage.jsx', route: '/admin', expectText: '' },
    { path: '/src/pages/AdminFeedbackPage.jsx', route: '/admin/feedback', expectText: 'Feedback' },
    { path: '/src/pages/UserManagementPage.jsx', route: '/admin/users', expectText: '' },
  ];

  for (const check of pageChecks) {
    try {
      const mod = await vite.ssrLoadModule(check.path);
      const PageComp = mod.default;
      const html = reactDomServer.renderToStaticMarkup(
        React.createElement(
          AuthProvider,
          null,
          React.createElement(
            MemoryRouter,
            { initialEntries: [check.route] },
            React.createElement(PageComp)
          )
        )
      );
      assert.ok(typeof html === 'string' && html.length > 0, `Empty SSR markup for ${check.path}`);
      if (check.expectText) {
        assert.ok(
          html.toLowerCase().includes(check.expectText.toLowerCase()),
          `Expected "${check.expectText}" in SSR markup of ${check.path}`
        );
      }
      console.log(`PASS: SSR render ${check.path}`);
      passed += 1;
    } catch (err) {
      console.error(`FAIL: SSR render ${check.path}`);
      console.error(err);
      failed += 1;
    }
  }
} finally {
  await vite.close();
}

console.log(`\nCore UI Flows SSR Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
