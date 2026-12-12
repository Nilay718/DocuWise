/**
 * Pure state & selection helpers for Admin User Management deletion flows.
 */

export const isSelfUser = (user, currentUser) =>
  Boolean(user && currentUser && (user._id === currentUser._id || user._id === currentUser.id));

export const getSelectableUsers = (users = [], currentUser = null) =>
  users.filter((u) => !isSelfUser(u, currentUser));

export const pruneSelectedIds = (selectedIds = [], users = [], currentUser = null) => {
  const validIds = new Set(getSelectableUsers(users, currentUser).map((u) => u._id));
  return selectedIds.filter((id) => validIds.has(id));
};

export const getSelectionStats = (users = [], selectedIds = [], currentUser = null) => {
  const selectable = getSelectableUsers(users, currentUser);
  const selectedSet = new Set(selectedIds);
  const selectedSelectableCount = selectable.filter((u) => selectedSet.has(u._id)).length;
  const allSelected = selectable.length > 0 && selectedSelectableCount === selectable.length;
  const someSelected = selectedSelectableCount > 0 && !allSelected;
  return {
    selectableCount: selectable.length,
    selectedCount: selectedSelectableCount,
    allSelected,
    someSelected,
  };
};

export const toggleSelectAllIds = (users = [], selectedIds = [], currentUser = null) => {
  const selectable = getSelectableUsers(users, currentUser);
  const { allSelected } = getSelectionStats(users, selectedIds, currentUser);
  if (allSelected) {
    return [];
  }
  return selectable.map((u) => u._id);
};

export const toggleSingleUserSelection = (selectedIds = [], userId, isSelf = false) => {
  if (isSelf || !userId) return selectedIds;
  return selectedIds.includes(userId)
    ? selectedIds.filter((id) => id !== userId)
    : [...selectedIds, userId];
};

export const buildDeleteConfirmation = (users = [], selectedIds = []) => {
  const selectedSet = new Set(selectedIds);
  const affectedUsers = users.filter((u) => selectedSet.has(u._id));
  return {
    type: 'bulk-delete',
    userIds: affectedUsers.map((u) => u._id),
    users: affectedUsers,
    affectedCount: affectedUsers.length,
  };
};

export const reconcileSelectionAfterBulkDelete = (selectedIds = [], deletedList = []) => {
  const deletedIdSet = new Set((deletedList || []).map((d) => d.userId));
  return selectedIds.filter((id) => !deletedIdSet.has(id));
};
