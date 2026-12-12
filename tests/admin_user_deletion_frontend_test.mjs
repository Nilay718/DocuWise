/**
 * Targeted frontend tests for Admin User Management selection, confirmation,
 * reconciliation, API client calls, and React/Vite SSR rendering.
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  isSelfUser,
  getSelectableUsers,
  pruneSelectedIds,
  getSelectionStats,
  toggleSelectAllIds,
  toggleSingleUserSelection,
  buildDeleteConfirmation,
  reconcileSelectionAfterBulkDelete,
} from '../client/src/utils/userManagementHelpers.js';

const adminSelf = { _id: 'u0', name: 'Admin Self', email: 'admin@test.local', role: 'admin', isActive: true };
const alice = { _id: 'u1', name: 'Alice', email: 'alice@test.local', role: 'user', isActive: true };
const bob = { _id: 'u2', name: 'Bob', email: 'bob@test.local', role: 'user', isActive: true };
const charlie = { _id: 'u3', name: 'Charlie', email: 'charlie@test.local', role: 'user', isActive: false };
const initialUsers = [adminSelf, alice, bob, charlie];

// 1. Self exclusion & Select All
assert.equal(isSelfUser(adminSelf, adminSelf), true);
assert.equal(isSelfUser(alice, adminSelf), false);
assert.deepEqual(getSelectableUsers(initialUsers, adminSelf).map((u) => u._id), ['u1', 'u2', 'u3']);

let selected = toggleSelectAllIds(initialUsers, [], adminSelf);
assert.deepEqual(selected, ['u1', 'u2', 'u3'], 'Select All must select all non-self users');
assert.deepEqual(getSelectionStats(initialUsers, selected, adminSelf), {
  selectableCount: 3,
  selectedCount: 3,
  allSelected: true,
  someSelected: false,
});

// 2. Unselecting one row transitions to indeterminate (someSelected)
selected = toggleSingleUserSelection(selected, 'u3', false);
assert.deepEqual(selected, ['u1', 'u2']);
assert.deepEqual(getSelectionStats(initialUsers, selected, adminSelf), {
  selectableCount: 3,
  selectedCount: 2,
  allSelected: false,
  someSelected: true,
});

// Self cannot be toggled into selection
selected = toggleSingleUserSelection(selected, 'u0', true);
assert.deepEqual(selected, ['u1', 'u2']);

// 3. Confirmation modal payload reflects affected count & user records
const confirmPayload = buildDeleteConfirmation(initialUsers, selected);
assert.equal(confirmPayload.type, 'bulk-delete');
assert.equal(confirmPayload.affectedCount, 2);
assert.deepEqual(confirmPayload.userIds, ['u1', 'u2']);

// 4. List refresh prunes deleted users & partial bulk failure retains only failed IDs
const reconciledPartial = reconcileSelectionAfterBulkDelete(['u1', 'u2', 'u3'], [{ userId: 'u1' }, { userId: 'u2' }]);
assert.deepEqual(reconciledPartial, ['u3'], 'Partial bulk delete should retain only failed ID selected');

const usersAfterRefresh = [adminSelf, charlie];
assert.deepEqual(pruneSelectedIds(['u1', 'u3'], usersAfterRefresh, adminSelf), ['u3']);
assert.deepEqual(toggleSelectAllIds(initialUsers, ['u1', 'u2', 'u3'], adminSelf), [], 'Second Select All clears all');

// 5. Verify Vite SSR loads UserManagementPage & adminApi cleanly without JSX/import errors
const viteMod = await import(pathToFileURL(path.resolve('client/node_modules/vite/dist/node/index.js')).href);
const reactMod = await import(pathToFileURL(path.resolve('client/node_modules/react/index.js')).href);
const reactDomServer = await import(pathToFileURL(path.resolve('client/node_modules/react-dom/server.js')).href);

const vite = await viteMod.createServer({
  root: path.resolve('client'),
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'silent',
});

try {
  const adminApi = await vite.ssrLoadModule('/src/api/adminApi.js');
  assert.equal(typeof adminApi.deleteUser, 'function');
  assert.equal(typeof adminApi.bulkDeleteUsers, 'function');

  const { AuthProvider } = await vite.ssrLoadModule('/src/context/AuthContext.jsx');
  const { default: UserManagementPage } = await vite.ssrLoadModule('/src/pages/UserManagementPage.jsx');

  const React = reactMod.default;
  const html = reactDomServer.renderToStaticMarkup(
    React.createElement(AuthProvider, null, React.createElement(UserManagementPage))
  );
  assert.ok(html.includes('animate-spin') || html.includes('Users'), 'Should render UserManagementPage cleanly');
} finally {
  await vite.close();
}

console.log('PASS: Frontend selection, confirmation, reconciliation, adminApi, and UserManagementPage SSR checks');
