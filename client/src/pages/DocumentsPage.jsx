import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Plus, Search, Grid3X3, List, FileText, File,
  Loader, Trash2, Eye, MessageSquare, Folder, Tag as TagIcon,
  FolderInput, X, Edit3,
} from 'lucide-react';
import {
  getDocuments, deleteDocument, bulkMoveDocuments, bulkTagDocuments,
} from '../api/documentApi';
import * as collectionApi from '../api/collectionApi';
import * as tagApi from '../api/tagApi';
import DocumentPreviewModal from '../components/documents/DocumentPreviewModal';
import OrganizeManagerModal from '../components/documents/OrganizeManagerModal';
import NewDocumentModal from '../components/studio/NewDocumentModal';
import Button from '../components/common/Button';
import EmptyState from '../components/common/EmptyState';
import LoadingSpinner from '../components/common/LoadingSpinner';
import StatusBadge from '../components/common/StatusBadge';
import { getLabelColorStyle } from '../utils/organizationColors';
import { getFileIconComponent } from '../utils/fileFormatUtils';
import toast from 'react-hot-toast';

const parseDocsUrlFilters = (searchParams) => {
  const folderRaw = (searchParams.get('folder') || '').trim();
  const folder =
    folderRaw === 'unfiled' || /^[0-9a-fA-F]{24}$/.test(folderRaw)
      ? folderRaw
      : '';
  const tagsRaw = (searchParams.get('tags') || '').trim();
  const tagIds = tagsRaw
    ? [...new Set(tagsRaw.split(',').map((t) => t.trim()).filter((t) => /^[0-9a-fA-F]{24}$/.test(t)))]
    : [];
  const fileType = (searchParams.get('fileType') || '').trim();
  const sort = (searchParams.get('sort') || '-createdAt').trim() || '-createdAt';
  const search = searchParams.get('search') || '';
  return { folder, tagIds, fileType, sort, search };
};

const buildDocsUrlParams = ({
  search = '',
  fileType = '',
  folder = '',
  tagIds = [],
  sort = '-createdAt',
} = {}) => {
  const next = new URLSearchParams();
  if (search.trim()) next.set('search', search.trim());
  if (fileType) next.set('fileType', fileType);
  if (folder) next.set('folder', folder);
  if (Array.isArray(tagIds) && tagIds.length > 0) next.set('tags', tagIds.join(','));
  if (sort && sort !== '-createdAt') next.set('sort', sort);
  return next;
};

const DocumentsPage = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialFilters = parseDocsUrlFilters(searchParams);

  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState('grid');
  const [searchQuery, setSearchQuery] = useState(initialFilters.search);
  const [fileTypeFilter, setFileTypeFilter] = useState(initialFilters.fileType);
  const [folderFilter, setFolderFilter] = useState(initialFilters.folder);
  const [selectedTagIds, setSelectedTagIds] = useState(initialFilters.tagIds);
  const [sortBy, setSortBy] = useState(initialFilters.sort);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0 });
  const [deleteId, setDeleteId] = useState(null);
  const [previewDoc, setPreviewDoc] = useState(null);
  const [newDocOpen, setNewDocOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);

  const [folders, setFolders] = useState([]);
  const [unfiledCount, setUnfiledCount] = useState(0);
  const [tags, setTags] = useState([]);
  const [organizeOpen, setOrganizeOpen] = useState(false);
  const [organizeTab, setOrganizeTab] = useState('folders');

  const [showBulkMoveModal, setShowBulkMoveModal] = useState(false);
  const [bulkMoveTarget, setBulkMoveTarget] = useState('');
  const [isBulkMoving, setIsBulkMoving] = useState(false);

  const [showBulkTagModal, setShowBulkTagModal] = useState(false);
  const [bulkAddTagIds, setBulkAddTagIds] = useState([]);
  const [bulkRemoveTagIds, setBulkRemoveTagIds] = useState([]);
  const [isBulkTagging, setIsBulkTagging] = useState(false);

  const isPollingRef = useRef(false);
  const prevDocumentsRef = useRef(documents);

  useEffect(() => {
    prevDocumentsRef.current = documents;
  }, [documents]);

  const loadOrganizationMeta = useCallback(async () => {
    try {
      const [colRes, tagRes] = await Promise.all([
        collectionApi.getCollections(),
        tagApi.getTags(),
      ]);
      const colData = colRes.data?.data || {};
      setFolders(colData.collections || []);
      setUnfiledCount(colData.unfiledCount || 0);
      setTags(tagRes.data?.data || []);
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    loadOrganizationMeta();
  }, [loadOrganizationMeta]);

  const isPendingStatus = (status, aiStatus) => {
    return (
      ['uploaded', 'processing', 'pending'].includes(status) ||
      ['extracting', 'pending'].includes(aiStatus)
    );
  };

  const fetchDocuments = async (page = 1, silent = false, overrides = {}) => {
    if (!silent) setLoading(true);
    try {
      const q = overrides.search !== undefined ? overrides.search : searchQuery;
      const ft = overrides.fileType !== undefined ? overrides.fileType : fileTypeFilter;
      const fl = overrides.folder !== undefined ? overrides.folder : folderFilter;
      const tg = overrides.tagIds !== undefined ? overrides.tagIds : selectedTagIds;
      const st = overrides.sort !== undefined ? overrides.sort : sortBy;

      const params = { page, limit: 12, sort: st };
      if (q) params.search = q;
      if (ft) params.fileType = ft;
      if (fl) params.folder = fl;
      if (Array.isArray(tg) && tg.length > 0) params.tags = tg.join(',');
      const res = await getDocuments(params);
      const data = res.data;
      const newDocs = data.data || [];

      if (silent) {
        const prevDocsMap = new Map((prevDocumentsRef.current || []).map(d => [d._id, d]));
        for (const doc of newDocs) {
          const prev = prevDocsMap.get(doc._id);
          if (prev && isPendingStatus(prev.status, prev.aiStatus)) {
            if (doc.status === 'processed' || doc.status === 'completed') {
              toast.success(`"${doc.title || doc.originalFilename}" processed`);
            } else if (doc.status === 'failed') {
              toast.error(`"${doc.title || doc.originalFilename}" processing failed`);
            }
          }
        }
      }

      setDocuments(newDocs);
      setPagination({
        page: data.meta?.page || page,
        totalPages: data.meta?.totalPages || 1,
        total: data.meta?.total || 0,
      });
    } catch {
      if (!silent) toast.error('Failed to load documents');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  const tagKey = selectedTagIds.join(',');

  useEffect(() => {
    setSelectedIds(new Set());
    fetchDocuments(1);
  }, [sortBy, fileTypeFilter, folderFilter, tagKey]);

  const hasPendingDocuments = documents.some(d => isPendingStatus(d.status, d.aiStatus));

  useEffect(() => {
    if (!hasPendingDocuments) return;

    const intervalId = setInterval(async () => {
      if (isPollingRef.current) return;
      isPollingRef.current = true;
      try {
        await fetchDocuments(pagination.page, true);
      } finally {
        isPollingRef.current = false;
      }
    }, 3500);

    return () => {
      clearInterval(intervalId);
      isPollingRef.current = false;
    };
  }, [hasPendingDocuments, pagination.page, sortBy, searchQuery, fileTypeFilter, folderFilter, tagKey]);

  const handleSearch = (e) => {
    e.preventDefault();
    setSelectedIds(new Set());
    setSearchParams(buildDocsUrlParams({
      search: searchQuery,
      fileType: fileTypeFilter,
      folder: folderFilter,
      tagIds: selectedTagIds,
      sort: sortBy,
    }), { replace: true });
    fetchDocuments(1);
  };

  const handleToggleTagFilter = (tagId) => {
    const nextTags = selectedTagIds.includes(tagId)
      ? selectedTagIds.filter((id) => id !== tagId)
      : [...selectedTagIds, tagId];
    setSelectedTagIds(nextTags);
    setSearchParams(buildDocsUrlParams({
      search: searchQuery,
      fileType: fileTypeFilter,
      folder: folderFilter,
      tagIds: nextTags,
      sort: sortBy,
    }), { replace: true });
  };

  const handleResetFilters = () => {
    setSearchQuery('');
    setFileTypeFilter('');
    setFolderFilter('');
    setSelectedTagIds([]);
    setSortBy('-createdAt');
    setSearchParams(new URLSearchParams(), { replace: true });
    if (!fileTypeFilter && !folderFilter && selectedTagIds.length === 0 && sortBy === '-createdAt') {
      fetchDocuments(1, false, { search: '', fileType: '', folder: '', tagIds: [], sort: '-createdAt' });
    }
  };

  const handleBulkMoveSubmit = async () => {
    if (selectedIds.size === 0 || isBulkMoving) return;
    setIsBulkMoving(true);
    try {
      const targetFolderId = bulkMoveTarget === '' ? null : bulkMoveTarget;
      const res = await bulkMoveDocuments(Array.from(selectedIds), targetFolderId);
      const data = res.data?.data || {};
      const failedCount = Array.isArray(data.failedIds) ? data.failedIds.length : 0;
      if (failedCount > 0) {
        toast.success(`Moved ${data.updatedCount} document(s); ${failedCount} unavailable`);
      } else {
        toast.success(`Moved ${data.updatedCount} document${data.updatedCount !== 1 ? 's' : ''}`);
      }
      setShowBulkMoveModal(false);
      await Promise.all([fetchDocuments(pagination.page), loadOrganizationMeta()]);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to move documents');
    } finally {
      setIsBulkMoving(false);
    }
  };

  const handleBulkTagsSubmit = async () => {
    if (selectedIds.size === 0 || isBulkTagging) return;
    if (bulkAddTagIds.length === 0 && bulkRemoveTagIds.length === 0) {
      toast.error('Select at least one tag to add or remove');
      return;
    }
    setIsBulkTagging(true);
    try {
      const res = await bulkTagDocuments(Array.from(selectedIds), {
        addTagIds: bulkAddTagIds,
        removeTagIds: bulkRemoveTagIds,
      });
      const data = res.data?.data || {};
      const failedCount = Array.isArray(data.failedIds) ? data.failedIds.length : 0;
      if (failedCount > 0) {
        toast.success(`Updated tags on ${data.updatedCount} document(s); ${failedCount} skipped`);
      } else {
        toast.success(`Updated tags on ${data.updatedCount} document${data.updatedCount !== 1 ? 's' : ''}`);
      }
      setShowBulkTagModal(false);
      setBulkAddTagIds([]);
      setBulkRemoveTagIds([]);
      await Promise.all([fetchDocuments(pagination.page), loadOrganizationMeta()]);
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to update tags');
    } finally {
      setIsBulkTagging(false);
    }
  };

  const handleToggleSelectDoc = (id, e) => {
    if (e) e.stopPropagation();
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const isAllSelected = documents.length > 0 && documents.every(d => selectedIds.has(d._id));

  const handleToggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedIds(prev => {
        const next = new Set(prev);
        documents.forEach(d => next.delete(d._id));
        return next;
      });
    } else {
      setSelectedIds(prev => {
        const next = new Set(prev);
        documents.forEach(d => next.add(d._id));
        return next;
      });
    }
  };

  const handleClearSelection = () => {
    setSelectedIds(new Set());
  };

  const handleChatWithSelected = () => {
    const selectedDocs = documents.filter((d) => selectedIds.has(d._id));
    const processedDocs = selectedDocs.filter(
      (d) => d.status === 'processed' || d.status === 'completed'
    );
    if (processedDocs.length === 0) {
      toast.error('Select at least one processed document to start a scoped chat');
      return;
    }
    if (processedDocs.length < selectedDocs.length) {
      toast(`Included ${processedDocs.length} processed document${processedDocs.length !== 1 ? 's' : ''}`);
    }
    const queryIds = processedDocs.map((d) => d._id).join(',');
    navigate(`/chat?docs=${encodeURIComponent(queryIds)}`);
  };

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0 || isBulkDeleting) return;
    setIsBulkDeleting(true);

    const idsToDelete = Array.from(selectedIds);
    let successCount = 0;
    let failCount = 0;
    const remainingSelected = new Set(selectedIds);

    for (const id of idsToDelete) {
      try {
        await deleteDocument(id);
        successCount++;
        remainingSelected.delete(id);
      } catch (err) {
        failCount++;
        if (err.response?.status === 404) {
          remainingSelected.delete(id);
        }
      }
    }

    setSelectedIds(remainingSelected);
    setIsBulkDeleting(false);
    setShowBulkDeleteConfirm(false);

    if (failCount === 0) {
      toast.success(`Deleted ${successCount} document${successCount !== 1 ? 's' : ''}`);
    } else if (successCount > 0) {
      toast.error(`Deleted ${successCount} document${successCount !== 1 ? 's' : ''}, failed to delete ${failCount}`);
    } else {
      toast.error('Failed to delete selected documents');
    }

    const remainingOnPage = documents.filter(d => !idsToDelete.includes(d._id)).length;
    const targetPage = remainingOnPage === 0 && pagination.page > 1 ? pagination.page - 1 : pagination.page;
    fetchDocuments(targetPage);
    loadOrganizationMeta();
  };

  const handleDelete = async () => {
    if (!deleteId) return;
    try {
      await deleteDocument(deleteId);
      toast.success('Document deleted');
      setSelectedIds(prev => {
        const next = new Set(prev);
        next.delete(deleteId);
        return next;
      });
      setDeleteId(null);
      const remainingOnPage = documents.filter(d => d._id !== deleteId).length;
      const targetPage = remainingOnPage === 0 && pagination.page > 1 ? pagination.page - 1 : pagination.page;
      fetchDocuments(targetPage);
      loadOrganizationMeta();
    } catch {
      toast.error('Failed to delete');
    }
  };

  const formatSize = (bytes) => {
    if (!bytes) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const formatDate = (d) =>
    d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';

  const hasActiveFilters = Boolean(
    searchQuery.trim() || fileTypeFilter || folderFilter || selectedTagIds.length > 0 || sortBy !== '-createdAt'
  );
  const activeFolderObj = folders.find((f) => f._id === folderFilter);

  const toggleBulkAddTag = (tagId) => {
    setBulkAddTagIds((prev) => (prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId]));
    setBulkRemoveTagIds((prev) => prev.filter((id) => id !== tagId));
  };

  const toggleBulkRemoveTag = (tagId) => {
    setBulkRemoveTagIds((prev) => (prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId]));
    setBulkAddTagIds((prev) => prev.filter((id) => id !== tagId));
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Documents</h2>
          <p className="text-sm font-mono text-[#5E554A] dark:text-[#A5B1C2] mt-1 tabular-nums">
            {pagination.total} file{pagination.total !== 1 ? 's' : ''}
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <Button
            variant="outline"
            onClick={() => {
              setOrganizeTab('folders');
              setOrganizeOpen(true);
            }}
            leftIcon={<Folder className="h-4 w-4" strokeWidth={1.5} />}
          >
            Folders & tags
          </Button>
          <Button
            variant="outline"
            onClick={() => setNewDocOpen(true)}
            leftIcon={<Edit3 className="h-4 w-4" strokeWidth={1.5} />}
          >
            New document
          </Button>
          <Button
            onClick={() => navigate('/upload')}
            leftIcon={<Plus className="h-4 w-4" strokeWidth={1.5} />}
          >
            Upload document
          </Button>
        </div>
      </div>

      {/* Toolbar */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row gap-3">
          <form onSubmit={handleSearch} className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter by title"
              className="w-full h-10 pl-9 pr-4 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] placeholder:text-[#7B7266]/70 dark:placeholder:text-[#7D8A9C]/70 focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
            />
          </form>
          <select
            value={folderFilter}
            onChange={(e) => {
              const nextFolder = e.target.value;
              setFolderFilter(nextFolder);
              setSearchParams(buildDocsUrlParams({
                search: searchQuery,
                fileType: fileTypeFilter,
                folder: nextFolder,
                tagIds: selectedTagIds,
                sort: sortBy,
              }), { replace: true });
            }}
            aria-label="Filter by folder"
            className="h-10 px-3 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
          >
            <option value="">All folders</option>
            <option value="unfiled">Unfiled ({unfiledCount})</option>
            {folders.map((f) => (
              <option key={f._id} value={f._id}>
                {f.name} ({f.documentCount ?? 0})
              </option>
            ))}
          </select>
          <select
            value={fileTypeFilter}
            onChange={(e) => {
              const nextFileType = e.target.value;
              setFileTypeFilter(nextFileType);
              setSearchParams(buildDocsUrlParams({
                search: searchQuery,
                fileType: nextFileType,
                folder: folderFilter,
                tagIds: selectedTagIds,
                sort: sortBy,
              }), { replace: true });
            }}
            aria-label="Filter by file type"
            className="h-10 px-3 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
          >
            <option value="">All types</option>
            <option value="pdf">PDF</option>
            <option value="docx">DOCX</option>
            <option value="xlsx">XLSX</option>
            <option value="pptx">PPTX</option>
            <option value="md">Markdown</option>
            <option value="csv">CSV</option>
            <option value="txt">TXT</option>
            <option value="jpg,jpeg,png">Images</option>
          </select>
          <select
            value={sortBy}
            onChange={(e) => {
              const nextSort = e.target.value;
              setSortBy(nextSort);
              setSearchParams(buildDocsUrlParams({
                search: searchQuery,
                fileType: fileTypeFilter,
                folder: folderFilter,
                tagIds: selectedTagIds,
                sort: nextSort,
              }), { replace: true });
            }}
            aria-label="Sort documents"
            className="h-10 px-3 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
          >
            <option value="-createdAt">Newest first</option>
            <option value="createdAt">Oldest first</option>
            <option value="title">Name A–Z</option>
            <option value="-fileSize">Largest first</option>
          </select>
          <div className="inline-flex h-10 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg overflow-hidden p-0.5 self-start">
            <button
              onClick={() => setView('grid')}
              className={`px-2.5 rounded-md inline-flex items-center justify-center transition-colors duration-150 ${
                view === 'grid' ? 'bg-[#EFE9DF] text-[#1F1B16] dark:bg-[#1C2533] dark:text-[#E8EDF4]' : 'text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4]'
              }`}
              aria-label="Grid view"
            >
              <Grid3X3 className="h-4 w-4" strokeWidth={1.5} />
            </button>
            <button
              onClick={() => setView('list')}
              className={`px-2.5 rounded-md inline-flex items-center justify-center transition-colors duration-150 ${
                view === 'list' ? 'bg-[#EFE9DF] text-[#1F1B16] dark:bg-[#1C2533] dark:text-[#E8EDF4]' : 'text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4]'
              }`}
              aria-label="List view"
            >
              <List className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {/* Tag pills + active filter bar */}
        {(tags.length > 0 || hasActiveFilters) && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {tags.length > 0 && (
                <>
                  <span className="text-xs font-medium text-[#7B7266] dark:text-[#7D8A9C] mr-1 inline-flex items-center gap-1">
                    <TagIcon className="h-3 w-3" strokeWidth={1.5} /> Tags:
                  </span>
                  {tags.map((t) => {
                    const active = selectedTagIds.includes(t._id);
                    const colorStyle = getLabelColorStyle(t.color);
                    return (
                      <button
                        key={t._id}
                        type="button"
                        onClick={() => handleToggleTagFilter(t._id)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs border transition-colors duration-150 ${
                          active
                            ? `${colorStyle.pill} font-medium ring-1 ring-current`
                            : 'bg-[#FDFBF7] dark:bg-[#161D27] text-[#5E554A] dark:text-[#A5B1C2] border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 hover:bg-[#EFE9DF] dark:hover:bg-[#1C2533]'
                        }`}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${colorStyle.dot}`} />
                        <span>{t.name}</span>
                        <span className="font-mono text-[10px] opacity-75">{t.documentCount ?? 0}</span>
                      </button>
                    );
                  })}
                </>
              )}
              {activeFolderObj && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25">
                  <Folder className="h-3 w-3" strokeWidth={1.5} />
                  {activeFolderObj.name}
                  <button
                    type="button"
                    onClick={() => {
                      setFolderFilter('');
                      setSearchParams(buildDocsUrlParams({
                        search: searchQuery,
                        fileType: fileTypeFilter,
                        folder: '',
                        tagIds: selectedTagIds,
                        sort: sortBy,
                      }), { replace: true });
                    }}
                    aria-label="Clear folder filter"
                    className="ml-0.5 hover:opacity-75"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
            </div>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="text-xs font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5] transition-colors duration-150"
              >
                Reset filters
              </button>
            )}
          </div>
        )}
      </div>

      {/* Bulk Selection Action Bar */}
      {selectedIds.size > 0 && (
        <div className="bg-[#EEF2FA] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:border-[#7FA4F0]/25 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] font-mono tabular-nums">
              {selectedIds.size} selected
            </span>
            <button
              onClick={handleToggleSelectAll}
              className="text-xs font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5] underline transition-colors duration-150"
            >
              {isAllSelected ? 'Deselect page' : `Select all ${documents.length} on page`}
            </button>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              variant="primary"
              size="sm"
              onClick={handleChatWithSelected}
              disabled={isBulkDeleting || isBulkMoving || isBulkTagging}
              leftIcon={<MessageSquare className="h-3.5 w-3.5" strokeWidth={1.5} />}
            >
              Chat with selected
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setBulkMoveTarget('');
                setShowBulkMoveModal(true);
              }}
              disabled={isBulkDeleting || isBulkMoving || isBulkTagging}
              leftIcon={<FolderInput className="h-3.5 w-3.5" strokeWidth={1.5} />}
            >
              Move to folder
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setBulkAddTagIds([]);
                setBulkRemoveTagIds([]);
                setShowBulkTagModal(true);
              }}
              disabled={isBulkDeleting || isBulkMoving || isBulkTagging}
              leftIcon={<TagIcon className="h-3.5 w-3.5" strokeWidth={1.5} />}
            >
              Manage tags
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleClearSelection}
              disabled={isBulkDeleting || isBulkMoving || isBulkTagging}
            >
              Clear selection
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => setShowBulkDeleteConfirm(true)}
              disabled={isBulkDeleting || isBulkMoving || isBulkTagging}
              leftIcon={<Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />}
            >
              Delete selected ({selectedIds.size})
            </Button>
          </div>
        </div>
      )}

      {/* Content */}
      {loading ? (
        <div className="flex items-center justify-center py-20">
          <LoadingSpinner />
        </div>
      ) : documents.length === 0 ? (
        <EmptyState
          icon={<FileText className="h-5 w-5" strokeWidth={1.5} />}
          title="No documents found"
          description={
            searchQuery
              ? 'Try different search terms or clear your filters.'
              : 'Upload your first document to add it to your archive.'
          }
          action={
            !searchQuery && (
              <Button
                onClick={() => navigate('/upload')}
                leftIcon={<Plus className="h-4 w-4" strokeWidth={1.5} />}
              >
                Upload document
              </Button>
            )
          }
        />
      ) : view === 'grid' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {documents.map((doc) => {
            const Icon = getFileIconComponent(doc.fileType) || File;
            const isSelected = selectedIds.has(doc._id);
            return (
              <div
                key={doc._id}
                onClick={() => navigate(`/documents/${doc._id}`)}
                className={`bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border p-5 cursor-pointer transition-[border-color,background-color] duration-150 group relative shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)] ${
                  isSelected
                    ? 'border-[#1E40AF] ring-2 ring-[#1E40AF]/15 bg-[#EEF2FA]/30 dark:border-[#7FA4F0] dark:ring-[#7FA4F0]/25 dark:bg-[#1E2E4A]/45'
                    : 'border-[#1F1B16]/10 hover:border-[#1E40AF]/35 dark:border-[#E6EBF2]/12 dark:hover:border-[#7FA4F0]/40'
                }`}
              >
                <div className="flex items-start justify-between mb-3">
                  <div className="flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={(e) => handleToggleSelectDoc(doc._id, e)}
                      onClick={(e) => e.stopPropagation()}
                      aria-label={`Select ${doc.title || doc.originalFilename}`}
                      className="h-4 w-4 rounded border-[#1F1B16]/25 dark:border-[#E6EBF2]/25 text-[#1E40AF] dark:text-[#3B63B8] focus:ring-[#1E40AF] dark:focus:ring-[#6B93EA] dark:bg-[#1C2533] cursor-pointer"
                    />
                    <div className="h-9 w-9 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center text-[#5E554A] dark:text-[#A5B1C2]">
                      <Icon className="h-4 w-4" strokeWidth={1.5} />
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <StatusBadge status={doc.status} />
                    {isPendingStatus(doc.status, doc.aiStatus) && (
                      <Loader className="h-3.5 w-3.5 animate-spin text-[#1E40AF] dark:text-[#7FA4F0]" strokeWidth={1.5} />
                    )}
                  </div>
                </div>
                <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate(`/documents/${doc._id}`);
                    }}
                    className="w-full text-left truncate hover:text-[#1E40AF] dark:hover:text-[#7FA4F0] focus:outline-none focus-visible:underline transition-colors duration-150"
                  >
                    {doc.title || doc.originalFilename}
                  </button>
                </h3>
                <div className="flex items-center gap-2 mt-2 text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                  <span>{doc.fileType?.toUpperCase()}</span>
                  <span>·</span>
                  <span>{formatSize(doc.fileSize)}</span>
                  <span>·</span>
                  <span>{formatDate(doc.createdAt)}</span>
                </div>
                {(doc.predictedCategory || doc.folder || (Array.isArray(doc.tags) && doc.tags.length > 0)) && (
                  <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
                    {doc.folder && (
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded-md border ${getLabelColorStyle(doc.folder.color).pill}`}
                      >
                        <Folder className="h-3 w-3" strokeWidth={1.5} />
                        {doc.folder.name}
                      </span>
                    )}
                    {Array.isArray(doc.tags) && doc.tags.slice(0, 3).map((t) => (
                      <span
                        key={t._id || t.name}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded-full border ${getLabelColorStyle(t.color).pill}`}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${getLabelColorStyle(t.color).dot}`} />
                        {t.name}
                      </span>
                    ))}
                    {Array.isArray(doc.tags) && doc.tags.length > 3 && (
                      <span className="text-[11px] font-mono text-[#7B7266] dark:text-[#7D8A9C]">
                        +{doc.tags.length - 3}
                      </span>
                    )}
                    {doc.predictedCategory && (
                      <span className="inline-block px-2 py-0.5 bg-[#EFE9DF] text-[#5E554A] border border-[#1F1B16]/8 dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/10 text-xs rounded-md">
                        {doc.predictedCategory}
                      </span>
                    )}
                  </div>
                )}
                <div className="mt-4 pt-3 border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setPreviewDoc(doc);
                      }}
                      className="text-xs font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5] flex items-center gap-1.5 transition-colors duration-150"
                      title="View or open document"
                    >
                      <Eye className="h-3.5 w-3.5" strokeWidth={1.5} /> Preview
                    </button>
                    {['docx', 'md', 'txt', 'csv', 'xlsx', 'pdf'].includes(String(doc.fileType || '').toLowerCase()) && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/documents/${doc._id}/edit`);
                        }}
                        className="text-xs font-medium text-[#5E554A] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4] flex items-center gap-1 transition-colors duration-150"
                        title={doc.fileType === 'pdf' ? 'Annotate PDF in Studio' : 'Edit in Studio'}
                      >
                        <Edit3 className="h-3.5 w-3.5" strokeWidth={1.5} />
                        {doc.fileType === 'pdf' ? 'Annotate' : 'Edit'}
                      </button>
                    )}
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeleteId(doc._id);
                    }}
                    className="p-1.5 text-[#7B7266] hover:text-[#B91C1C] rounded-md hover:bg-[#FEF2F2] dark:text-[#7D8A9C] dark:hover:text-[#F88B8B] dark:hover:bg-[#2C1619] transition-colors duration-150"
                    title="Delete document"
                    aria-label="Delete document"
                  >
                    <Trash2 className="h-4 w-4" strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 overflow-x-auto shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
          <table className="w-full min-w-[640px]">
            <thead>
              <tr className="border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#EFE9DF]/60 dark:bg-[#1C2533]">
                <th className="px-4 py-3 w-10">
                  <input
                    type="checkbox"
                    checked={isAllSelected}
                    onChange={handleToggleSelectAll}
                    aria-label="Select all documents on this page"
                    className="h-4 w-4 rounded border-[#1F1B16]/25 dark:border-[#E6EBF2]/25 text-[#1E40AF] dark:text-[#3B63B8] focus:ring-[#1E40AF] dark:focus:ring-[#6B93EA] dark:bg-[#161D27] cursor-pointer"
                  />
                </th>
                <th className="text-left px-4 py-3 text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2]">Name</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2] hidden sm:table-cell">Type</th>
                <th className="text-right px-4 py-3 text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2] hidden md:table-cell">Size</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2]">Status</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2] hidden md:table-cell">Date</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2]">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1F1B16]/8 dark:divide-[#E6EBF2]/10">
              {documents.map((doc) => {
                const Icon = getFileIconComponent(doc.fileType) || File;
                const isSelected = selectedIds.has(doc._id);
                return (
                  <tr
                    key={doc._id}
                    onClick={() => navigate(`/documents/${doc._id}`)}
                    className={`hover:bg-[#EFE9DF]/40 dark:hover:bg-[#1C2533]/70 cursor-pointer transition-colors duration-150 ${
                      isSelected ? 'bg-[#EEF2FA]/50 dark:bg-[#1E2E4A]/45' : ''
                    }`}
                  >
                    <td className="px-4 py-3 w-10" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={(e) => handleToggleSelectDoc(doc._id, e)}
                        aria-label={`Select ${doc.title || doc.originalFilename}`}
                        className="h-4 w-4 rounded border-[#1F1B16]/25 dark:border-[#E6EBF2]/25 text-[#1E40AF] dark:text-[#3B63B8] focus:ring-[#1E40AF] dark:focus:ring-[#6B93EA] dark:bg-[#161D27] cursor-pointer"
                      />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <Icon className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C] flex-shrink-0" strokeWidth={1.5} />
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate(`/documents/${doc._id}`);
                            }}
                            className="block text-left text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] hover:text-[#1E40AF] dark:hover:text-[#7FA4F0] truncate max-w-[240px] focus:outline-none focus-visible:underline"
                          >
                            {doc.title || doc.originalFilename}
                          </button>
                          {(doc.folder || (Array.isArray(doc.tags) && doc.tags.length > 0)) && (
                            <div className="flex flex-wrap items-center gap-1 mt-1">
                              {doc.folder && (
                                <span className={`inline-flex items-center gap-1 px-1.5 py-0 text-[11px] rounded border ${getLabelColorStyle(doc.folder.color).pill}`}>
                                  <Folder className="h-2.5 w-2.5" strokeWidth={1.5} />
                                  {doc.folder.name}
                                </span>
                              )}
                              {Array.isArray(doc.tags) && doc.tags.slice(0, 2).map((t) => (
                                <span key={t._id || t.name} className={`inline-flex items-center gap-1 px-1.5 py-0 text-[11px] rounded-full border ${getLabelColorStyle(t.color).pill}`}>
                                  {t.name}
                                </span>
                              ))}
                              {Array.isArray(doc.tags) && doc.tags.length > 2 && (
                                <span className="text-[10px] font-mono text-[#7B7266] dark:text-[#7D8A9C]">+{doc.tags.length - 2}</span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 hidden sm:table-cell">
                      <span className="text-xs font-mono text-[#5E554A] dark:text-[#A5B1C2]">
                        {doc.fileType?.toUpperCase()}
                      </span>
                    </td>
                    <td className="px-4 py-3 hidden md:table-cell text-right text-xs font-mono text-[#5E554A] dark:text-[#A5B1C2] tabular-nums">
                      {formatSize(doc.fileSize)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <StatusBadge status={doc.status} />
                        {isPendingStatus(doc.status, doc.aiStatus) && (
                          <Loader className="h-3.5 w-3.5 animate-spin text-[#1E40AF] dark:text-[#7FA4F0]" strokeWidth={1.5} />
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 hidden md:table-cell text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                      {formatDate(doc.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setPreviewDoc(doc);
                          }}
                          className="p-1.5 text-[#7B7266] hover:text-[#1E40AF] hover:bg-[#EEF2FA] dark:text-[#7D8A9C] dark:hover:text-[#7FA4F0] dark:hover:bg-[#1E2E4A] rounded-md transition-colors duration-150"
                          title="Preview document"
                          aria-label="Preview document"
                        >
                          <Eye className="h-4 w-4" strokeWidth={1.5} />
                        </button>
                        {['docx', 'md', 'txt', 'csv', 'xlsx', 'pdf'].includes(String(doc.fileType || '').toLowerCase()) && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate(`/documents/${doc._id}/edit`);
                            }}
                            className="p-1.5 text-[#7B7266] hover:text-[#1E40AF] hover:bg-[#EEF2FA] dark:text-[#7D8A9C] dark:hover:text-[#7FA4F0] dark:hover:bg-[#1E2E4A] rounded-md transition-colors duration-150"
                            title={doc.fileType === 'pdf' ? 'Annotate PDF in Studio' : 'Edit in Studio'}
                            aria-label={doc.fileType === 'pdf' ? 'Annotate PDF in Studio' : 'Edit in Studio'}
                          >
                            <Edit3 className="h-4 w-4" strokeWidth={1.5} />
                          </button>
                        )}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeleteId(doc._id);
                          }}
                          className="p-1.5 text-[#7B7266] hover:text-[#B91C1C] hover:bg-[#FEF2F2] dark:text-[#7D8A9C] dark:hover:text-[#F88B8B] dark:hover:bg-[#2C1619] rounded-md transition-colors duration-150"
                          title="Delete document"
                          aria-label="Delete document"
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
        </div>
      )}

      {/* Pagination */}
      {pagination.totalPages > 1 && (
        <div className="flex items-center justify-center gap-1.5">
          {Array.from({ length: pagination.totalPages }, (_, i) => i + 1).map(p => (
            <button
              key={p}
              onClick={() => fetchDocuments(p)}
              className={`h-8 min-w-8 px-2.5 rounded-lg text-xs font-mono tabular-nums transition-colors duration-150 ${
                p === pagination.page
                  ? 'bg-[#1E40AF] text-[#FDFBF7] dark:bg-[#3B63B8]'
                  : 'bg-[#FDFBF7] text-[#5E554A] border border-[#1F1B16]/12 hover:bg-[#EFE9DF] dark:bg-[#161D27] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/12 dark:hover:bg-[#1C2533]'
              }`}
            >
              {p}
            </button>
          ))}
        </div>
      )}

      {/* Single Delete Confirm */}
      {deleteId && (
        <div
          className="fixed inset-0 bg-[#1F1B16]/45 dark:bg-black/65 flex items-center justify-center z-50 p-4"
          onClick={() => setDeleteId(null)}
        >
          <div
            className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl p-6 max-w-sm w-full shadow-[0_8px_24px_rgba(31,27,22,0.12)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Delete document?</h3>
            <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-2 leading-relaxed">
              This permanently removes the document and its indexed data.
            </p>
            <div className="flex gap-2.5 mt-5 justify-end">
              <Button variant="outline" size="sm" onClick={() => setDeleteId(null)}>
                Cancel
              </Button>
              <Button variant="danger" size="sm" onClick={handleDelete}>
                Delete
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Delete Confirm Modal */}
      {showBulkDeleteConfirm && (
        <div
          className="fixed inset-0 bg-[#1F1B16]/45 dark:bg-black/65 flex items-center justify-center z-50 p-4"
          onClick={() => !isBulkDeleting && setShowBulkDeleteConfirm(false)}
        >
          <div
            className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl p-6 max-w-md w-full shadow-[0_8px_24px_rgba(31,27,22,0.12)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 mb-2">
              <div className="h-9 w-9 rounded-lg bg-[#FEF2F2] border border-[#B91C1C]/20 dark:bg-[#2C1619] dark:border-[#F87171]/25 flex items-center justify-center flex-shrink-0 text-[#B91C1C] dark:text-[#F88B8B]">
                <Trash2 className="h-4 w-4" strokeWidth={1.5} />
              </div>
              <div>
                <h3 className="text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                  Delete {selectedIds.size} document{selectedIds.size !== 1 ? 's' : ''}?
                </h3>
                <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C]">This action cannot be undone</p>
              </div>
            </div>
            <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-2 leading-relaxed">
              All associated vector embeddings, search indexes, and stored files for{' '}
              <span className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]">{selectedIds.size} selected file{selectedIds.size !== 1 ? 's' : ''}</span>{' '}
              will be permanently deleted.
            </p>
            <div className="flex gap-2.5 mt-6 justify-end">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowBulkDeleteConfirm(false)}
                disabled={isBulkDeleting}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={handleBulkDelete}
                isLoading={isBulkDeleting}
              >
                Delete {selectedIds.size} document{selectedIds.size !== 1 ? 's' : ''}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Move to Folder Modal */}
      {showBulkMoveModal && (
        <div
          className="fixed inset-0 bg-[#1F1B16]/45 dark:bg-black/65 flex items-center justify-center z-50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Move selected documents to folder"
          onClick={() => !isBulkMoving && setShowBulkMoveModal(false)}
        >
          <div
            className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl p-6 max-w-sm w-full shadow-[0_8px_24px_rgba(31,27,22,0.12)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
              Move {selectedIds.size} document{selectedIds.size !== 1 ? 's' : ''}
            </h3>
            <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] mt-1">
              Choose a destination folder or move to Unfiled.
            </p>
            <div className="mt-4">
              <label className="block text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2] mb-1.5">
                Destination folder
              </label>
              <select
                value={bulkMoveTarget}
                onChange={(e) => setBulkMoveTarget(e.target.value)}
                className="w-full h-10 px-3 bg-[#F7F4EE] dark:bg-[#0F141B] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA]"
              >
                <option value="">Unfiled (no folder)</option>
                {folders.map((f) => (
                  <option key={f._id} value={f._id}>{f.name}</option>
                ))}
              </select>
            </div>
            <div className="flex gap-2.5 mt-5 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowBulkMoveModal(false)} disabled={isBulkMoving}>
                Cancel
              </Button>
              <Button size="sm" onClick={handleBulkMoveSubmit} isLoading={isBulkMoving}>
                Move documents
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Manage Tags Modal */}
      {showBulkTagModal && (
        <div
          className="fixed inset-0 bg-[#1F1B16]/45 dark:bg-black/65 flex items-center justify-center z-50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Manage tags on selected documents"
          onClick={() => !isBulkTagging && setShowBulkTagModal(false)}
        >
          <div
            className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl p-6 max-w-md w-full shadow-[0_8px_24px_rgba(31,27,22,0.12)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                Manage tags ({selectedIds.size} selected)
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowBulkTagModal(false);
                  setOrganizeTab('tags');
                  setOrganizeOpen(true);
                }}
                className="text-xs font-medium text-[#1E40AF] hover:underline dark:text-[#7FA4F0]"
              >
                Create / edit tags
              </button>
            </div>
            {tags.length === 0 ? (
              <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-4">
                No tags created yet. Click &ldquo;Create / edit tags&rdquo; to add your first tag.
              </p>
            ) : (
              <div className="mt-4 space-y-4">
                <div>
                  <p className="text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2] mb-2">Add tags</p>
                  <div className="flex flex-wrap gap-1.5">
                    {tags.map((t) => {
                      const active = bulkAddTagIds.includes(t._id);
                      const style = getLabelColorStyle(t.color);
                      return (
                        <button
                          key={`add-${t._id}`}
                          type="button"
                          onClick={() => toggleBulkAddTag(t._id)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs border transition-colors ${
                            active
                              ? `${style.pill} font-medium ring-1 ring-current`
                              : 'bg-[#F7F4EE] dark:bg-[#0F141B] text-[#5E554A] dark:text-[#A5B1C2] border-[#1F1B16]/12 dark:border-[#E6EBF2]/12'
                          }`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
                          + {t.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2] mb-2">Remove tags</p>
                  <div className="flex flex-wrap gap-1.5">
                    {tags.map((t) => {
                      const active = bulkRemoveTagIds.includes(t._id);
                      return (
                        <button
                          key={`rm-${t._id}`}
                          type="button"
                          onClick={() => toggleBulkRemoveTag(t._id)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs border transition-colors ${
                            active
                              ? 'bg-[#FEF2F2] text-[#B91C1C] border-[#B91C1C]/35 dark:bg-[#2C1619] dark:text-[#F88B8B] dark:border-[#F87171]/35 font-medium'
                              : 'bg-[#F7F4EE] dark:bg-[#0F141B] text-[#5E554A] dark:text-[#A5B1C2] border-[#1F1B16]/12 dark:border-[#E6EBF2]/12'
                          }`}
                        >
                          − {t.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
            <div className="flex gap-2.5 mt-5 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowBulkTagModal(false)} disabled={isBulkTagging}>
                Cancel
              </Button>
              {tags.length > 0 && (
                <Button size="sm" onClick={handleBulkTagsSubmit} isLoading={isBulkTagging}>
                  Apply tags
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Organize Folders & Tags Modal */}
      <OrganizeManagerModal
        isOpen={organizeOpen}
        onClose={() => setOrganizeOpen(false)}
        initialTab={organizeTab}
        folders={folders}
        unfiledCount={unfiledCount}
        tags={tags}
        onChanged={async () => {
          await Promise.all([loadOrganizationMeta(), fetchDocuments(pagination.page)]);
        }}
      />

      {/* Create New Studio Document Modal */}
      <NewDocumentModal
        isOpen={newDocOpen}
        onClose={() => setNewDocOpen(false)}
        folders={folders}
        onCreated={(createdDoc) => navigate(`/documents/${createdDoc._id}/edit`)}
      />

      {/* In-App Document Preview Modal */}
      {previewDoc && (
        <DocumentPreviewModal
          isOpen={!!previewDoc}
          onClose={() => setPreviewDoc(null)}
          doc={previewDoc}
        />
      )}
    </div>
  );
};

export default DocumentsPage;
