/**
 * Targeted frontend tests for SearchPage fixes:
 * 1. Pagination (32 results -> 2 pages)
 * 2. URL state parsing / building for back/forward & refresh
 * 3. Word-boundary search highlighting (case-insensitive, punctuation-safe)
 * 4. 0 ms response time formatting & score labels
 * 5. Accessible input attributes & SSR rendering via Vite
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

try {
  const searchMod = await vite.ssrLoadModule('/src/pages/SearchPage.jsx');
  const PaginationMod = await vite.ssrLoadModule('/src/components/common/Pagination.jsx');
  const SearchPage = searchMod.default;
  const Pagination = PaginationMod.default;
  const {
    SEARCH_PAGE_SIZE,
    formatSearchTimeSuffix,
    formatScoreLabel,
    parseSearchUrlState,
    buildSearchUrlParams,
    splitHighlightSegments,
  } = searchMod;

  // 1. Pagination math & UI for 32 results
  assert.equal(SEARCH_PAGE_SIZE, 20);
  const totalPages32 = Math.ceil(32 / SEARCH_PAGE_SIZE);
  assert.equal(totalPages32, 2);
  const React = reactMod.default;
  const page1Html = reactDomServer.renderToStaticMarkup(
    React.createElement(Pagination, { currentPage: 1, totalPages: totalPages32, onPageChange: () => {} })
  );
  assert.ok(page1Html.includes('Page ') && page1Html.includes('>1<') && page1Html.includes('>2<'), 'Pagination renders Page 1 of 2');
  const page2Html = reactDomServer.renderToStaticMarkup(
    React.createElement(Pagination, { currentPage: 2, totalPages: totalPages32, onPageChange: () => {} })
  );
  assert.ok(page2Html.includes('>2<'), 'Pagination renders Page 2 of 2');

  // 2. URL state parsing & building
  const pDefault = parseSearchUrlState(new URLSearchParams(''));
  assert.deepEqual(pDefault, { q: '', type: 'hybrid', page: 1 });

  const pRestored = parseSearchUrlState(new URLSearchParams('q=Reciprocal+Rank+Fusion&type=keyword&page=2'));
  assert.deepEqual(pRestored, { q: 'Reciprocal Rank Fusion', type: 'keyword', page: 2 });

  const pInvalid = parseSearchUrlState(new URLSearchParams('q=%20MongoDB%20&type=bogus&page=-5'));
  assert.deepEqual(pInvalid, { q: 'MongoDB', type: 'hybrid', page: 1 });

  assert.equal(buildSearchUrlParams('MongoDB', 'semantic', 1).toString(), 'q=MongoDB&type=semantic');
  assert.equal(buildSearchUrlParams('MongoDB', 'hybrid', 2).toString(), 'q=MongoDB&type=hybrid&page=2');
  assert.equal(buildSearchUrlParams('   ', 'hybrid', 2).toString(), '');

  // 3. Word-boundary search highlighting (no partial substring leaks)
  const ragNoLeak = splitHighlightSegments('This encouragement helps rag-free search for RAG systems.', 'How does RAG prevent hallucinations?');
  const ragMatches = ragNoLeak.filter((s) => s.match).map((s) => s.text);
  assert.deepEqual(ragMatches, ['rag', 'RAG'], `Expected only standalone rag/RAG highlighted, got ${JSON.stringify(ragMatches)}`);
  assert.equal(
    ragNoLeak.map((s) => s.text).join(''),
    'This encouragement helps rag-free search for RAG systems.'
  );

  const rankNoLeak = splitHighlightSegments('Reranking top-ranked Reciprocal Rank Fusion (RRF) results.', 'Reciprocal Rank Fusion');
  assert.deepEqual(rankNoLeak.filter((s) => s.match).map((s) => s.text), ['Reciprocal Rank Fusion']);

  const punctSafe = splitHighlightSegments('MongoDB, MongoDB. (mongodb) NoSQLMongoDB', 'MongoDB');
  assert.deepEqual(punctSafe.filter((s) => s.match).map((s) => s.text), ['MongoDB', 'MongoDB', 'mongodb']);

  const codeSafe = splitHighlightSegments("Code reference: 'KNIT/CSE/2026/01' and TEST-9900-0001.", 'KNIT/CSE/2026/01');
  assert.deepEqual(codeSafe.filter((s) => s.match).map((s) => s.text), ['KNIT/CSE/2026/01']);

  const hyphenSafe = splitHighlightSegments('Directive TEST-9900-0001 supersedes test-9900-0001 and plain test text.', 'TEST-9900-0001');
  assert.deepEqual(hyphenSafe.filter((s) => s.match).map((s) => s.text), ['TEST-9900-0001', 'test-9900-0001']);

  const metaSafe = splitHighlightSegments('Check v1.2+3, arr[0]x, obj{k}v, and (a+b) in ordinary text.', 'v1.2+3 arr[0]x obj{k}v ordinary');
  assert.deepEqual(metaSafe.filter((s) => s.match).map((s) => s.text), ['v1.2+3', 'arr[0]x', 'obj{k}v', 'ordinary']);

  // 4. 0 ms response time & score labels
  assert.equal(formatSearchTimeSuffix(0), ' · 0 ms');
  assert.equal(formatSearchTimeSuffix(24), ' · 24 ms');
  assert.equal(formatSearchTimeSuffix(undefined), '');
  assert.equal(formatSearchTimeSuffix(null), '');
  assert.equal(formatScoreLabel(4.6139, 'keyword'), 'BM25 Score: 4.61');
  assert.equal(formatScoreLabel(0.0328, 'hybrid'), 'RRF Score: 0.0328');
  assert.equal(formatScoreLabel(0.74, 'semantic'), 'Similarity: 74%');

  // 5. SSR render of SearchPage inside MemoryRouter with accessible input & initial URL state
  const { MemoryRouter } = routerMod;
  const emptySsr = reactDomServer.renderToStaticMarkup(
    React.createElement(MemoryRouter, { initialEntries: ['/search'] }, React.createElement(SearchPage))
  );
  assert.ok(emptySsr.includes('id="search-query-input"'), 'Search input has id');
  assert.ok(emptySsr.includes('name="q"'), 'Search input has name="q"');
  assert.ok(emptySsr.includes('aria-label="Search documents"'), 'Search input has aria-label');
  assert.ok(emptySsr.includes('for="search-query-input"'), 'Label associated with search input');
  assert.ok(emptySsr.includes('Enter a query'), 'Initial empty state rendered');

  const restoredSsr = reactDomServer.renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: ['/search?q=MongoDB&type=keyword&page=2'] },
      React.createElement(SearchPage)
    )
  );
  assert.ok(restoredSsr.includes('value="MongoDB"'), 'Restores query value from URL');
  assert.ok(!restoredSsr.includes('Enter a query'), 'Restored URL search marks searched=true');
} finally {
  await vite.close();
}

console.log('PASS: SearchPage pagination, URL sync, highlighting, 0 ms timing, accessibility, and SSR checks');
