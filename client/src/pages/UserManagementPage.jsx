import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Search, Shield, ShieldCheck, UserX, UserCheck, Trash2, AlertTriangle } from 'lucide-react';
import { getUsers, updateUser, deleteUser, bulkDeleteUsers } from '../api/adminApi';
import { useAuth } from '../context/AuthContext';
import Button from '../components/common/Button';
import LoadingSpinner from '../components/common/LoadingSpinner';
import {
  isSelfUser as checkIsSelfUser,
  getSelectableUsers,
  pruneSelectedIds,
  getSelectionStats,
  toggleSelectAllIds,
  toggleSingleUserSelection,
  buildDeleteConfirmation,
  reconcileSelectionAfterBulkDelete,
} from '../utils/userManagementHelpers';
import toast from 'react-hot-toast';

const UserManagementPage = () => {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState([]);
  const [confirmAction, setConfirmAction] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const selectAllRef = useRef(null);
  const submitGuardRef = useRef(false);

  const isSelfUser = (u) => checkIsSelfUser(u, currentUser);

  const fetchUsers = async (query = searchQuery) => {
    try {
      const res = await getUsers({ search: query ? query.trim() : undefined });
      const fetched = res.data?.data || [];
      setUsers(fetched);
      setSelectedIds((prev) => pruneSelectedIds(prev, fetched, currentUser));
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load users');
    }
    setLoading(false);
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  const selectableUsers = useMemo(
    () => getSelectableUsers(users, currentUser),
    [users, currentUser]
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const { allSelected: allSelectableSelected, someSelected: someSelectableSelected } = useMemo(
    () => getSelectionStats(users, selectedIds, currentUser),
    [users, selectedIds, currentUser]
  );

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelectableSelected;
    }
  }, [someSelectableSelected]);

  const activeAdminCount = useMemo(
    () => users.filter((u) => u.role === 'admin' && u.isActive !== false).length,
    [users]
  );

  const handleSearch = (e) => {
    e.preventDefault();
    setLoading(true);
    fetchUsers(searchQuery);
  };

  const handleClearSearch = () => {
    setSearchQuery('');
    setLoading(true);
    fetchUsers('');
  };

  const toggleSelectAll = () => {
    if (isSubmitting) return;
    setSelectedIds((prev) => toggleSelectAllIds(users, prev, currentUser));
  };

  const toggleSelectUser = (userId, isSelf = false) => {
    if (isSubmitting) return;
    setSelectedIds((prev) => toggleSingleUserSelection(prev, userId, isSelf));
  };

  const closeConfirmModal = () => {
    if (isSubmitting) return;
    setConfirmAction(null);
  };

  const runGuardedAction = async (fn) => {
    if (submitGuardRef.current) return;
    submitGuardRef.current = true;
    setIsSubmitting(true);
    try {
      await fn();
    } finally {
      submitGuardRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleRoleChange = (userId, newRole) =>
    runGuardedAction(async () => {
      try {
        await updateUser(userId, { role: newRole });
        setUsers((prev) => prev.map((u) => (u._id === userId ? { ...u, role: newRole } : u)));
        toast.success(`Role updated to ${newRole}`);
      } catch (err) {
        toast.error(err.response?.data?.message || 'Failed to update role');
      }
      setConfirmAction(null);
    });

  const handleToggleActive = (userId, currentActive) =>
    runGuardedAction(async () => {
      try {
        await updateUser(userId, { isActive: !currentActive });
        setUsers((prev) => prev.map((u) => (u._id === userId ? { ...u, isActive: !currentActive } : u)));
        toast.success(currentActive ? 'User deactivated' : 'User activated');
      } catch (err) {
        toast.error(err.response?.data?.message || 'Failed to update user');
      }
      setConfirmAction(null);
    });

  const handleDeleteSingle = (userId, userName) =>
    runGuardedAction(async () => {
      try {
        await deleteUser(userId);
        setSelectedIds((prev) => prev.filter((id) => id !== userId));
        setConfirmAction(null);
        await fetchUsers();
        toast.success(`Permanently deleted ${userName}`);
      } catch (err) {
        toast.error(err.response?.data?.message || `Failed to delete ${userName}`);
        setConfirmAction(null);
        await fetchUsers();
      }
    });

  const handleBulkDelete = (userIds) =>
    runGuardedAction(async () => {
      try {
        const res = await bulkDeleteUsers(userIds);
        const result = res.data?.data || {};
        const deletedList = result.deleted || [];
        const failedList = result.failed || [];
        const deletedIdSet = new Set(deletedList.map((d) => d.userId));

        if (deletedList.length > 0 && failedList.length === 0) {
          setSelectedIds([]);
          setConfirmAction(null);
          await fetchUsers();
          toast.success(
            `Permanently deleted ${deletedList.length} user${deletedList.length === 1 ? '' : 's'}`
          );
          return;
        }

        // Partial bulk failure (e.g. HTTP 207): retain failed IDs selected, clear deleted ones, refresh list.
        setSelectedIds((prev) => reconcileSelectionAfterBulkDelete(prev, deletedList));
        setConfirmAction(null);
        await fetchUsers();

        if (deletedList.length > 0) {
          toast.success(
            `Deleted ${deletedList.length} user${deletedList.length === 1 ? '' : 's'}`
          );
        }
        if (failedList.length > 0) {
          const firstReason = failedList[0]?.message || 'Partial deletion failure';
          toast.error(
            `${failedList.length} deletion${failedList.length === 1 ? '' : 's'} failed: ${firstReason}`
          );
        }
      } catch (err) {
        const result = err.response?.data?.data;
        const firstReason = result?.failed?.[0]?.message || err.response?.data?.message || 'Bulk deletion failed';
        toast.error(firstReason);
        setConfirmAction(null);
        await fetchUsers();
      }
    });

  const openBulkDeleteModal = () => {
    if (selectedIds.length === 0 || isSubmitting) return;
    setConfirmAction(buildDeleteConfirmation(users, selectedIds));
  };

  const getInitials = (n) => (n ? n.split(' ').map((w) => w[0]).join('').toUpperCase().slice(0, 2) : 'U');

  const formatDate = (d) =>
    d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Never';

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <LoadingSpinner />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Users</h2>
          <p className="text-sm font-mono text-[#5E554A] dark:text-[#A5B1C2] mt-1 tabular-nums">
            {users.length} registered account{users.length !== 1 ? 's' : ''}
          </p>
        </div>

        {selectedIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-2.5 px-3.5 py-2 rounded-xl bg-[#FEF2F2]/80 dark:bg-[#2C1619]/70 border border-[#B91C1C]/20 dark:border-[#F87171]/25">
            <span className="text-xs font-medium text-[#B91C1C] dark:text-[#F88B8B] tabular-nums">
              {selectedIds.length} user{selectedIds.length !== 1 ? 's' : ''} selected
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={isSubmitting}
              onClick={() => setSelectedIds([])}
            >
              Clear
            </Button>
            <Button
              type="button"
              size="sm"
              variant="danger"
              disabled={isSubmitting}
              onClick={openBulkDeleteModal}
            >
              <Trash2 className="h-3.5 w-3.5 mr-1.5" strokeWidth={1.75} />
              Delete Selected ({selectedIds.length})
            </Button>
          </div>
        )}
      </div>

      {/* Search */}
      <form onSubmit={handleSearch} className="flex items-center gap-2 max-w-md">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by name or email"
            className="w-full h-9 pl-9 pr-3 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] placeholder:text-[#7B7266]/70 dark:placeholder:text-[#7D8A9C]/70 focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
          />
        </div>
        <Button type="submit" size="sm" variant="primary">
          Search
        </Button>
        {searchQuery && (
          <Button type="button" size="sm" variant="outline" onClick={handleClearSearch}>
            Clear
          </Button>
        )}
      </form>

      {/* Users Table */}
      <div className="bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 overflow-x-auto shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
        <table className="w-full min-w-[680px]">
          <thead>
            <tr className="border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#EFE9DF]/60 dark:bg-[#1C2533]">
              <th className="w-11 px-4 py-3 text-left">
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  aria-label="Select all users"
                  checked={allSelectableSelected}
                  disabled={selectableUsers.length === 0 || isSubmitting}
                  onChange={toggleSelectAll}
                  className="h-4 w-4 rounded border-[#1F1B16]/25 dark:border-[#E6EBF2]/25 text-[#1E40AF] focus:ring-[#1E40AF]/30 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                />
              </th>
              <th className="text-left px-5 py-3 text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2]">User</th>
              <th className="text-left px-5 py-3 text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2]">Role</th>
              <th className="text-left px-5 py-3 text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2]">Status</th>
              <th className="text-left px-5 py-3 text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2] hidden md:table-cell">Last login</th>
              <th className="text-right px-5 py-3 text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2]">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1F1B16]/8 dark:divide-[#E6EBF2]/10">
            {users.map((u) => {
              const isSelf = isSelfUser(u);
              const isSelected = selectedSet.has(u._id);
              const isOnlyVisibleActiveAdmin =
                !searchQuery && u.role === 'admin' && u.isActive !== false && activeAdminCount <= 1;
              return (
                <tr
                  key={u._id}
                  className={`transition-colors duration-150 ${isSelected
                    ? 'bg-[#EEF2FA]/60 dark:bg-[#1E2E4A]/40'
                    : 'hover:bg-[#EFE9DF]/35 dark:hover:bg-[#1C2533]/70'
                    }`}
                >
                  <td className="w-11 px-4 py-3.5">
                    <input
                      type="checkbox"
                      aria-label={`Select ${u.name}`}
                      checked={isSelected}
                      disabled={isSelf || isSubmitting}
                      title={isSelf ? 'Cannot select your own account for deletion' : undefined}
                      onChange={() => toggleSelectUser(u._id, isSelf)}
                      className="h-4 w-4 rounded border-[#1F1B16]/25 dark:border-[#E6EBF2]/25 text-[#1E40AF] focus:ring-[#1E40AF]/30 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                    />
                  </td>
                  <td className="px-5 py-3.5">
                    <div className="flex items-center gap-3">
                      <div className="h-9 w-9 rounded-lg bg-[#1F1B16] dark:bg-[#243248] flex items-center justify-center text-[#FDFBF7] dark:text-[#E8EDF4] text-xs font-medium flex-shrink-0">
                        {getInitials(u.name)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">{u.name}</p>
                          {isSelf && (
                            <span className="px-1.5 py-0.5 rounded-md text-xs font-mono bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25">
                              You
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C] truncate">{u.email}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-5 py-3.5">
                    <span
                      className={`px-2 py-0.5 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 ${u.role === 'admin'
                        ? 'bg-[#EEF2FA] text-[#1E40AF] border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25'
                        : 'bg-[#EFE9DF] text-[#5E554A] border-[#1F1B16]/10 dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/12'
                        }`}
                    >
                      {u.role === 'admin' ? (
                        <ShieldCheck className="h-3 w-3" strokeWidth={1.5} />
                      ) : (
                        <Shield className="h-3 w-3" strokeWidth={1.5} />
                      )}
                      {u.role === 'admin' ? 'Admin' : 'User'}
                    </span>
                  </td>
                  <td className="px-5 py-3.5">
                    <span
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-xs font-medium ${u.isActive !== false
                        ? 'bg-[#ECFDF3] text-[#15803D] border-[#15803D]/20 dark:bg-[#132920] dark:text-[#5CD693] dark:border-[#34D399]/25'
                        : 'bg-[#FEF2F2] text-[#B91C1C] border-[#B91C1C]/20 dark:bg-[#2C1619] dark:text-[#F88B8B] dark:border-[#F87171]/25'
                        }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${u.isActive !== false ? 'bg-[#16A34A] dark:bg-[#34D399]' : 'bg-[#DC2626] dark:bg-[#F87171]'
                          }`}
                      />
                      {u.isActive !== false ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="px-5 py-3.5 hidden md:table-cell text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                    {formatDate(u.lastLoginAt)}
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <select
                        value={u.role}
                        disabled={isSelf || isSubmitting}
                        onChange={(e) =>
                          setConfirmAction({ type: 'role', userId: u._id, value: e.target.value, name: u.name })
                        }
                        className={`h-8 px-2 text-xs border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg bg-[#FDFBF7] dark:bg-[#161D27] text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] ${isSelf ? 'opacity-50 cursor-not-allowed bg-[#EFE9DF] dark:bg-[#1C2533]' : ''
                          }`}
                        title={isSelf ? 'Cannot change your own role' : undefined}
                      >
                        <option value="user">User</option>
                        <option value="admin">Admin</option>
                      </select>
                      <button
                        type="button"
                        disabled={isSelf || isSubmitting}
                        onClick={() =>
                          setConfirmAction({
                            type: 'toggle',
                            userId: u._id,
                            active: u.isActive !== false,
                            name: u.name,
                          })
                        }
                        className={`p-1.5 rounded-lg text-xs transition-colors duration-150 ${isSelf
                          ? 'text-[#7B7266]/40 dark:text-[#7D8A9C]/40 cursor-not-allowed'
                          : u.isActive !== false
                            ? 'text-[#B91C1C] hover:bg-[#FEF2F2] dark:text-[#F88B8B] dark:hover:bg-[#2C1619]'
                            : 'text-[#15803D] hover:bg-[#ECFDF3] dark:text-[#5CD693] dark:hover:bg-[#132920]'
                          }`}
                        title={
                          isSelf
                            ? 'Cannot deactivate your own account'
                            : u.isActive !== false
                              ? 'Deactivate'
                              : 'Activate'
                        }
                        aria-label={u.isActive !== false ? `Deactivate ${u.name}` : `Activate ${u.name}`}
                      >
                        {u.isActive !== false ? (
                          <UserX className="h-4 w-4" strokeWidth={1.5} />
                        ) : (
                          <UserCheck className="h-4 w-4" strokeWidth={1.5} />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={isSelf || isOnlyVisibleActiveAdmin || isSubmitting}
                        onClick={() =>
                          setConfirmAction({
                            type: 'delete',
                            userId: u._id,
                            name: u.name,
                            email: u.email,
                          })
                        }
                        className={`p-1.5 rounded-lg text-xs transition-colors duration-150 ${isSelf || isOnlyVisibleActiveAdmin
                          ? 'text-[#7B7266]/40 dark:text-[#7D8A9C]/40 cursor-not-allowed'
                          : 'text-[#B91C1C] hover:bg-[#FEF2F2] dark:text-[#F88B8B] dark:hover:bg-[#2C1619]'
                          }`}
                        title={
                          isSelf
                            ? 'Cannot delete your own account'
                            : isOnlyVisibleActiveAdmin
                              ? 'Cannot delete the last active admin'
                              : 'Delete permanently'
                        }
                        aria-label={`Delete ${u.name}`}
                      >
                        <Trash2 className="h-4 w-4" strokeWidth={1.5} />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {users.length === 0 && (
          <div className="py-12 text-center text-sm text-[#7B7266] dark:text-[#7D8A9C]">No users found</div>
        )}
      </div>

      {/* Confirm Modal */}
      {confirmAction && (
        <div
          className="fixed inset-0 bg-[#1F1B16]/45 dark:bg-black/65 flex items-center justify-center z-50 p-4"
          onClick={closeConfirmModal}
        >
          <div
            className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl p-6 max-w-md w-full shadow-[0_8px_24px_rgba(31,27,22,0.12)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-action-title"
          >
            {(confirmAction.type === 'delete' || confirmAction.type === 'bulk-delete') ? (
              <>
                <div className="flex items-start gap-3">
                  <div className="flex-shrink-0 mt-0.5 h-9 w-9 rounded-lg bg-[#FEF2F2] border border-[#B91C1C]/20 dark:bg-[#2C1619] dark:border-[#F87171]/25 flex items-center justify-center">
                    <AlertTriangle className="h-4 w-4 text-[#B91C1C] dark:text-[#F88B8B]" strokeWidth={1.75} />
                  </div>
                  <div className="min-w-0">
                    <h3 id="confirm-action-title" className="text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                      {confirmAction.type === 'bulk-delete'
                        ? `Permanently delete ${confirmAction.userIds.length} user${confirmAction.userIds.length === 1 ? '' : 's'}?`
                        : `Permanently delete ${confirmAction.name}?`}
                    </h3>
                    <p className="text-xs font-mono text-[#B91C1C] dark:text-[#F88B8B] mt-1">
                      Affected accounts: {confirmAction.type === 'bulk-delete' ? confirmAction.userIds.length : 1}
                    </p>
                  </div>
                </div>
                <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-3 leading-relaxed">
                  Warning: Permanent deletion cannot be undone. All user records, uploaded documents and original files,
                  chat sessions and messages, notifications, feedback, and AI search/vector index entries for{' '}
                  {confirmAction.type === 'bulk-delete'
                    ? `these ${confirmAction.userIds.length} selected users`
                    : confirmAction.email || confirmAction.name}{' '}
                  will be permanently removed.
                </p>
                {confirmAction.type === 'bulk-delete' && confirmAction.users?.length > 0 && (
                  <ul className="mt-3 max-h-28 overflow-y-auto rounded-lg border border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 bg-[#EFE9DF]/40 dark:bg-[#1C2533]/60 px-3 py-2 space-y-1 text-xs text-[#5E554A] dark:text-[#A5B1C2]">
                    {confirmAction.users.slice(0, 5).map((u) => (
                      <li key={u._id} className="truncate">
                        {u.name} ({u.email})
                      </li>
                    ))}
                    {confirmAction.users.length > 5 && (
                      <li className="font-mono text-[#7B7266] dark:text-[#7D8A9C]">
                        + {confirmAction.users.length - 5} more
                      </li>
                    )}
                  </ul>
                )}
              </>
            ) : (
              <>
                <h3 id="confirm-action-title" className="text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                  {confirmAction.type === 'role'
                    ? 'Change role?'
                    : confirmAction.active
                      ? 'Deactivate user?'
                      : 'Activate user?'}
                </h3>
                <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-2 leading-relaxed">
                  {confirmAction.type === 'role'
                    ? `Change ${confirmAction.name}'s role to ${confirmAction.value}?`
                    : `${confirmAction.active ? 'Deactivate' : 'Activate'} ${confirmAction.name}?`}
                </p>
              </>
            )}

            <div className="flex gap-2.5 mt-5 justify-end">
              <Button variant="outline" size="sm" onClick={closeConfirmModal} disabled={isSubmitting}>
                Cancel
              </Button>
              <Button
                size="sm"
                variant={confirmAction.type === 'delete' || confirmAction.type === 'bulk-delete' ? 'danger' : 'primary'}
                isLoading={isSubmitting}
                disabled={isSubmitting}
                onClick={() => {
                  if (confirmAction.type === 'role') {
                    return handleRoleChange(confirmAction.userId, confirmAction.value);
                  }
                  if (confirmAction.type === 'toggle') {
                    return handleToggleActive(confirmAction.userId, confirmAction.active);
                  }
                  if (confirmAction.type === 'delete') {
                    return handleDeleteSingle(confirmAction.userId, confirmAction.name);
                  }
                  return handleBulkDelete(confirmAction.userIds);
                }}
              >
                {confirmAction.type === 'delete' || confirmAction.type === 'bulk-delete'
                  ? 'Delete permanently'
                  : 'Confirm'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default UserManagementPage;
