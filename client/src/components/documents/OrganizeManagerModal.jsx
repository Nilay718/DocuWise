import { useEffect, useState } from 'react';
import { X, Folder, Tag as TagIcon, Plus, Pencil, Trash2, Check, Loader } from 'lucide-react';
import * as collectionApi from '../../api/collectionApi';
import * as tagApi from '../../api/tagApi';
import Button from '../common/Button';
import { LABEL_COLOR_OPTIONS, getLabelColorStyle } from '../../utils/organizationColors';
import toast from 'react-hot-toast';

const OrganizeManagerModal = ({
  isOpen,
  onClose,
  initialTab = 'folders',
  folders = [],
  unfiledCount = 0,
  tags = [],
  onChanged,
}) => {
  const [activeTab, setActiveTab] = useState(initialTab);
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState('blue');
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState(null);
  const [editingName, setEditingName] = useState('');
  const [editingColor, setEditingColor] = useState('blue');
  const [savingId, setSavingId] = useState(null);

  const [confirmDelete, setConfirmDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab(initialTab);
    setNewName('');
    setNewColor(initialTab === 'folders' ? 'blue' : 'slate');
    setEditingId(null);
    setConfirmDelete(null);
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (confirmDelete) setConfirmDelete(null);
        else if (editingId) setEditingId(null);
        else onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, confirmDelete, editingId, onClose]);

  if (!isOpen) return null;

  const switchTab = (tab) => {
    setActiveTab(tab);
    setNewName('');
    setNewColor(tab === 'folders' ? 'blue' : 'slate');
    setEditingId(null);
    setConfirmDelete(null);
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    try {
      if (activeTab === 'folders') {
        await collectionApi.createCollection({ name: trimmed, color: newColor });
        toast.success(`Folder "${trimmed}" created`);
      } else {
        await tagApi.createTag({ name: trimmed, color: newColor });
        toast.success(`Tag "${trimmed}" created`);
      }
      setNewName('');
      await onChanged?.();
    } catch (err) {
      toast.error(err?.response?.data?.message || `Failed to create ${activeTab === 'folders' ? 'folder' : 'tag'}`);
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (item) => {
    setEditingId(item._id);
    setEditingName(item.name);
    setEditingColor(item.color || (activeTab === 'folders' ? 'blue' : 'slate'));
  };

  const handleSaveEdit = async (item) => {
    const trimmed = editingName.trim();
    if (!trimmed) {
      toast.error('Name cannot be empty');
      return;
    }
    setSavingId(item._id);
    try {
      if (activeTab === 'folders') {
        await collectionApi.updateCollection(item._id, { name: trimmed, color: editingColor });
        toast.success('Folder updated');
      } else {
        await tagApi.updateTag(item._id, { name: trimmed, color: editingColor });
        toast.success('Tag updated');
      }
      setEditingId(null);
      await onChanged?.();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Update failed');
    } finally {
      setSavingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDelete || deleting) return;
    setDeleting(true);
    try {
      if (activeTab === 'folders') {
        const res = await collectionApi.deleteCollection(confirmDelete._id);
        const moved = res.data?.data?.unfiledDocumentsCount || 0;
        toast.success(
          moved > 0
            ? `Folder deleted; ${moved} document${moved !== 1 ? 's' : ''} moved to Unfiled`
            : 'Folder deleted'
        );
      } else {
        await tagApi.deleteTag(confirmDelete._id);
        toast.success('Tag deleted and detached from documents');
      }
      setConfirmDelete(null);
      await onChanged?.();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Delete failed');
    } finally {
      setDeleting(false);
    }
  };

  const items = activeTab === 'folders' ? folders : tags;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#1F1B16]/45 dark:bg-black/65 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Manage folders and tags"
        onClick={(e) => e.stopPropagation()}
        className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl max-w-lg w-full shadow-[0_8px_24px_rgba(31,27,22,0.12)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)] overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#F7F4EE] dark:bg-[#141B24]">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => switchTab('folders')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors duration-150 ${
                activeTab === 'folders'
                  ? 'bg-[#FDFBF7] text-[#1F1B16] border border-[#1F1B16]/12 dark:bg-[#1C2533] dark:text-[#E8EDF4] dark:border-[#E6EBF2]/15'
                  : 'text-[#5E554A] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4]'
              }`}
            >
              <Folder className="h-3.5 w-3.5" strokeWidth={1.5} />
              Folders ({folders.length})
            </button>
            <button
              type="button"
              onClick={() => switchTab('tags')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors duration-150 ${
                activeTab === 'tags'
                  ? 'bg-[#FDFBF7] text-[#1F1B16] border border-[#1F1B16]/12 dark:bg-[#1C2533] dark:text-[#E8EDF4] dark:border-[#E6EBF2]/15'
                  : 'text-[#5E554A] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4]'
              }`}
            >
              <TagIcon className="h-3.5 w-3.5" strokeWidth={1.5} />
              Tags ({tags.length})
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close organize dialog"
            className="p-1.5 rounded-lg text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {activeTab === 'folders' && (
            <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2]">
              Documents without a folder stay in <span className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Unfiled</span> ({unfiledCount}).
            </p>
          )}

          {/* Create form */}
          <form onSubmit={handleCreate} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <input
              id="organize-new-name"
              name="organizeNewName"
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={activeTab === 'folders' ? 'New folder name' : 'New tag name'}
              maxLength={activeTab === 'folders' ? 80 : 50}
              aria-label={activeTab === 'folders' ? 'New folder name' : 'New tag name'}
              className="flex-1 min-w-0 h-9 px-3 rounded-lg bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA]"
            />
            <select
              id="organize-new-color"
              name="organizeNewColor"
              value={newColor}
              onChange={(e) => setNewColor(e.target.value)}
              aria-label="Color"
              className="h-9 px-2.5 rounded-lg bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 text-xs text-[#1F1B16] dark:text-[#E8EDF4]"
            >
              {LABEL_COLOR_OPTIONS.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
            <Button
              type="submit"
              size="sm"
              disabled={!newName.trim() || creating}
              leftIcon={creating ? <Loader className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
            >
              Add
            </Button>
          </form>

          {/* Items list */}
          <div className="max-h-64 overflow-y-auto divide-y divide-[#1F1B16]/8 dark:divide-[#E6EBF2]/10 border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 rounded-xl">
            {items.length === 0 ? (
              <p className="text-xs text-center text-[#7B7266] dark:text-[#7D8A9C] py-8">
                No {activeTab === 'folders' ? 'folders' : 'tags'} created in this workspace yet.
              </p>
            ) : (
              items.map((item) => {
                const style = getLabelColorStyle(item.color);
                const isEditing = editingId === item._id;
                return (
                  <div key={item._id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                    {isEditing ? (
                      <div className="flex items-center gap-2 flex-1 min-w-0">
                        <input
                          id={`edit-org-${item._id}`}
                          name="editOrgName"
                          type="text"
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleSaveEdit(item);
                            } else if (e.key === 'Escape') {
                              setEditingId(null);
                            }
                          }}
                          className="flex-1 min-w-0 h-8 px-2.5 rounded bg-[#FDFBF7] dark:bg-[#1C2533] border border-[#1E40AF]/40 text-xs text-[#1F1B16] dark:text-[#E8EDF4]"
                        />
                        <select
                          value={editingColor}
                          onChange={(e) => setEditingColor(e.target.value)}
                          aria-label="Edit color"
                          className="h-8 px-2 rounded bg-[#FDFBF7] dark:bg-[#1C2533] border border-[#1F1B16]/15 text-xs text-[#1F1B16] dark:text-[#E8EDF4]"
                        >
                          {LABEL_COLOR_OPTIONS.map((c) => (
                            <option key={c.id} value={c.id}>{c.label}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(item)}
                          disabled={savingId === item._id}
                          aria-label="Save changes"
                          className="p-1.5 text-[#15803D] dark:text-[#5CD693] rounded hover:bg-[#ECFDF3] dark:hover:bg-[#132920]"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          aria-label="Cancel edit"
                          className="p-1.5 text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className={`h-2.5 w-2.5 rounded-full flex-shrink-0 ${style.dot}`} />
                          <span className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">
                            {item.name}
                          </span>
                          <span className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                            {item.documentCount || 0} doc{(item.documentCount || 0) === 1 ? '' : 's'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          <button
                            type="button"
                            onClick={() => startEdit(item)}
                            aria-label={`Rename ${item.name}`}
                            className="p-1.5 rounded text-[#7B7266] hover:text-[#1E40AF] dark:text-[#7D8A9C] dark:hover:text-[#7FA4F0]"
                          >
                            <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDelete(item)}
                            aria-label={`Delete ${item.name}`}
                            className="p-1.5 rounded text-[#7B7266] hover:text-[#B91C1C] dark:text-[#7D8A9C] dark:hover:text-[#F88B8B]"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {confirmDelete && (
            <div className="rounded-xl border border-[#B91C1C]/25 bg-[#FEF2F2] dark:border-[#F87171]/25 dark:bg-[#2C1619] p-3.5 space-y-2.5">
              <p className="text-xs font-medium text-[#991B1B] dark:text-[#FCA5A5]">
                Delete {activeTab === 'folders' ? 'folder' : 'tag'} &quot;{confirmDelete.name}&quot;?
              </p>
              <p className="text-xs text-[#7F1D1D] dark:text-[#FECACA]/90">
                {activeTab === 'folders'
                  ? `Safe delete: ${confirmDelete.documentCount || 0} document${(confirmDelete.documentCount || 0) === 1 ? '' : 's'} inside will move to Unfiled and will NOT be deleted.`
                  : 'This tag will be detached from all documents without deleting any documents.'}
              </p>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setConfirmDelete(null)} disabled={deleting}>
                  Cancel
                </Button>
                <Button type="button" variant="danger" size="sm" onClick={handleConfirmDelete} disabled={deleting}>
                  {deleting ? 'Deleting...' : 'Confirm delete'}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default OrganizeManagerModal;
