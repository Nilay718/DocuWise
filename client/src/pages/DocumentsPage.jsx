import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Plus, Search, Grid3X3, List, FileText, FileType, File,
  Image, Loader, Trash2, Eye,
} from 'lucide-react';
import { getDocuments, deleteDocument } from '../api/documentApi';
import DocumentPreviewModal from '../components/documents/DocumentPreviewModal';
import Button from '../components/common/Button';
import EmptyState from '../components/common/EmptyState';
import LoadingSpinner from '../components/common/LoadingSpinner';
import StatusBadge from '../components/common/StatusBadge';
import toast from 'react-hot-toast';

const DocumentsPage = () => {
  const navigate = useNavigate();
  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState('grid');
  const [searchQuery, setSearchQuery] = useState('');
  const [fileTypeFilter, setFileTypeFilter] = useState('');
  const [sortBy, setSortBy] = useState('-createdAt');
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0 });
  const [deleteId, setDeleteId] = useState(null);
  const [previewDoc, setPreviewDoc] = useState(null);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);

  const isPollingRef = useRef(false);
  const prevDocumentsRef = useRef(documents);

  useEffect(() => {
    prevDocumentsRef.current = documents;
  }, [documents]);

  const isPendingStatus = (status, aiStatus) => {
    return (
      ['uploaded', 'processing', 'pending'].includes(status) ||
      ['extracting', 'pending'].includes(aiStatus)
    );
  };

  const fetchDocuments = async (page = 1, silent = false) => {
    if (!silent) setLoading(true);
    try {
      const params = { page, limit: 12, sort: sortBy };
      if (searchQuery) params.search = searchQuery;
      if (fileTypeFilter) params.fileType = fileTypeFilter;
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

  useEffect(() => {
    setSelectedIds(new Set());
    fetchDocuments(1);
  }, [sortBy, fileTypeFilter]);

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
  }, [hasPendingDocuments, pagination.page, sortBy, searchQuery, fileTypeFilter]);

  const handleSearch = (e) => {
    e.preventDefault();
    setSelectedIds(new Set());
    fetchDocuments(1);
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

  const fileIcons = { pdf: FileText, docx: FileType, txt: File, jpg: Image, jpeg: Image, png: Image };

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
        <Button
          onClick={() => navigate('/upload')}
          leftIcon={<Plus className="h-4 w-4" strokeWidth={1.5} />}
        >
          Upload document
        </Button>
      </div>

      {/* Toolbar */}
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
          value={fileTypeFilter}
          onChange={(e) => setFileTypeFilter(e.target.value)}
          className="h-10 px-3 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
        >
          <option value="">All types</option>
          <option value="pdf">PDF</option>
          <option value="docx">DOCX</option>
          <option value="txt">TXT</option>
          <option value="jpg,jpeg,png">Images</option>
        </select>
        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value)}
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
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handleClearSelection}
              disabled={isBulkDeleting}
            >
              Clear selection
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => setShowBulkDeleteConfirm(true)}
              disabled={isBulkDeleting}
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
            const Icon = fileIcons[doc.fileType] || File;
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
                <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate group-hover:text-[#1E40AF] dark:group-hover:text-[#7FA4F0] transition-colors duration-150">
                  {doc.title || doc.originalFilename}
                </h3>
                <div className="flex items-center gap-2 mt-2 text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                  <span>{doc.fileType?.toUpperCase()}</span>
                  <span>·</span>
                  <span>{formatSize(doc.fileSize)}</span>
                  <span>·</span>
                  <span>{formatDate(doc.createdAt)}</span>
                </div>
                {doc.predictedCategory && (
                  <span className="inline-block mt-2.5 px-2 py-0.5 bg-[#EFE9DF] text-[#5E554A] border border-[#1F1B16]/8 dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/10 text-xs rounded-md">
                    {doc.predictedCategory}
                  </span>
                )}
                <div className="mt-4 pt-3 border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex items-center justify-between">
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
                const Icon = fileIcons[doc.fileType] || File;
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
                        <span className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate max-w-[240px]">
                          {doc.title || doc.originalFilename}
                        </span>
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
