import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Save,
  History,
  Sparkles,
  Download,
  AlertTriangle,
  CheckCircle,
  Clock,
  AlertCircle,
  RefreshCw,
  FilePlus2,
  ChevronDown,
} from 'lucide-react';
import Button from '../components/common/Button';
import LoadingSpinner from '../components/common/LoadingSpinner';
import Modal from '../components/common/Modal';
import RichTextStudioEditor from '../components/studio/RichTextStudioEditor';
import MarkdownStudioEditor from '../components/studio/MarkdownStudioEditor';
import PlainTextStudioEditor from '../components/studio/PlainTextStudioEditor';
import SpreadsheetStudioEditor from '../components/studio/SpreadsheetStudioEditor';
import PdfAnnotationViewer from '../components/studio/PdfAnnotationViewer';
import AiWritingAssistantPanel from '../components/studio/AiWritingAssistantPanel';
import VersionHistoryDrawer from '../components/studio/VersionHistoryDrawer';
import NewDocumentModal from '../components/studio/NewDocumentModal';
import {
  exportStudioDocument,
  openDocumentInStudio,
  restoreDocumentRevision,
  retryRevisionIndexing,
  saveDocumentRevision,
} from '../api/studioApi';
import { getDocumentStatus } from '../api/documentApi';
import { getCollections } from '../api/collectionApi';
import toast from 'react-hot-toast';

const FORMAT_LABELS = {
  docx: 'DOCX',
  pdf: 'PDF',
  md: 'Markdown (.md)',
  txt: 'Text (.txt)',
  csv: 'CSV (.csv)',
  xlsx: 'Excel (.xlsx)',
};

const triggerBlobDownload = (blobData, filename) => {
  const url = window.URL.createObjectURL(new Blob([blobData]));
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => window.URL.revokeObjectURL(url), 1000);
};

const DocumentStudioPage = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const isCreateMode = !id || id === 'new';

  const [loading, setLoading] = useState(!isCreateMode);
  const [loadError, setLoadError] = useState('');
  const [doc, setDoc] = useState(null);
  const [editorType, setEditorType] = useState(null);
  const [title, setTitle] = useState('');
  const [warnings, setWarnings] = useState([]);
  const [truncated, setTruncated] = useState(false);

  // Content state per editor type
  const [htmlContent, setHtmlContent] = useState('<p></p>');
  const [markdownContent, setMarkdownContent] = useState('');
  const [textContent, setTextContent] = useState('');
  const [csvData, setCsvData] = useState({ rows: [], delimiter: ',' });
  const [xlsxData, setXlsxData] = useState({ sheets: [], activeSheetIndex: 0 });
  const [annotations, setAnnotations] = useState([]);

  // Revisions & status
  const [currentRevisionNumber, setCurrentRevisionNumber] = useState(1);
  const [revisions, setRevisions] = useState([]);
  const [allowedExports, setAllowedExports] = useState([]);
  const [indexingStatus, setIndexingStatus] = useState('indexed');
  const [indexingError, setIndexingError] = useState(null);

  // UI state
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [autosaveEnabled, setAutosaveEnabled] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState(null);
  const [showHistory, setShowHistory] = useState(false);
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [restoringRevision, setRestoringRevision] = useState(null);
  const [retryingIndex, setRetryingIndex] = useState(false);
  const [selectedText, setSelectedText] = useState('');

  // Conflict state
  const [conflictState, setConflictState] = useState(null);

  // New-document modal state for /studio/new
  const [folders, setFolders] = useState([]);
  const [showNewModal, setShowNewModal] = useState(isCreateMode);

  const editorRef = useRef(null);
  const exportMenuRef = useRef(null);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  useEffect(() => {
    if (!showExportMenu || typeof document === 'undefined') return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setShowExportMenu(false);
    };
    const onClickOutside = (e) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target)) {
        setShowExportMenu(false);
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClickOutside);
    };
  }, [showExportMenu]);

  const hydrateFromStudioPayload = useCallback((data) => {
    const loadedDoc = data.document;
    setDoc(loadedDoc);
    setEditorType(data.editorType);
    setTitle(loadedDoc.title || loadedDoc.originalFilename || 'Untitled Document');
    setWarnings(Array.isArray(data.warnings) ? data.warnings : []);
    setCurrentRevisionNumber(data.currentRevisionNumber || loadedDoc.currentRevisionNumber || 1);
    setRevisions(Array.isArray(data.revisions) ? data.revisions : []);
    setAllowedExports(Array.isArray(data.allowedExports) ? data.allowedExports : [loadedDoc.fileType]);
    setIndexingStatus(data.revisionIndexingStatus || 'indexed');
    setIndexingError(data.revisionIndexingError || null);
    setAnnotations(Array.isArray(data.annotations) ? data.annotations : []);

    const content = data.content || {};
    setTruncated(Boolean(content.truncated));
    if (data.editorType === 'richtext') {
      setHtmlContent(content.html || '<p></p>');
    } else if (data.editorType === 'markdown') {
      setMarkdownContent(content.markdown || '');
    } else if (data.editorType === 'text') {
      setTextContent(content.text || '');
    } else if (data.editorType === 'csv') {
      setCsvData({
        rows: content.rows || [['Column 1', 'Column 2'], ['', '']],
        delimiter: content.delimiter || ',',
      });
    } else if (data.editorType === 'xlsx') {
      setXlsxData({
        sheets: content.sheets || [{ name: 'Sheet1', rows: [['Column 1', 'Column 2'], ['', '']] }],
        activeSheetIndex: 0,
      });
    }
    setDirty(false);
  }, []);

  const fetchEditorPayload = useCallback(async () => {
    if (isCreateMode) return;
    setLoading(true);
    setLoadError('');
    try {
      const res = await openDocumentInStudio(id);
      hydrateFromStudioPayload(res.data?.data || {});
    } catch (err) {
      setLoadError(err?.response?.data?.message || 'Unable to load document in Studio');
    } finally {
      setLoading(false);
    }
  }, [id, isCreateMode, hydrateFromStudioPayload]);

  useEffect(() => {
    if (isCreateMode) {
      setLoading(false);
      setShowNewModal(true);
      getCollections()
        .then((res) => setFolders(res.data?.data?.collections || []))
        .catch(() => {});
      return;
    }
    fetchEditorPayload();
  }, [isCreateMode, fetchEditorPayload]);

  // Warn user on browser close/refresh with unsaved changes
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleBeforeUnload = (e) => {
      if (!dirtyRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  // Poll indexing status while revision background sync is pending/indexing
  useEffect(() => {
    if (!doc?._id || !['pending', 'indexing'].includes(indexingStatus)) return undefined;
    const interval = setInterval(async () => {
      try {
        const res = await getDocumentStatus(doc._id);
        const st = res.data?.data;
        if (!st) return;
        const revStatus = st.revisionIndexingStatus || (st.status === 'processed' ? 'indexed' : st.status);
        if (revStatus && revStatus !== indexingStatus) {
          setIndexingStatus(revStatus);
          setIndexingError(st.revisionIndexingError || st.processingError || null);
          if (revStatus === 'indexed' || revStatus === 'failed') {
            openDocumentInStudio(doc._id)
              .then((edRes) => {
                if (edRes.data?.data?.revisions) {
                  setRevisions(edRes.data.data.revisions);
                }
              })
              .catch(() => {});
          }
        }
      } catch {
        // Ignore transient polling errors
      }
    }, 4000);
    return () => clearInterval(interval);
  }, [doc?._id, indexingStatus]);

  const buildSaveBody = useCallback(
    ({ isAutosave = false, expectedRevOverride = null } = {}) => {
      const base = {
        title: title.trim() || doc?.originalFilename || 'Untitled Document',
        expectedRevisionNumber: expectedRevOverride ?? currentRevisionNumber,
        isAutosave,
        truncated,
      };
      if (editorType === 'richtext') base.htmlContent = htmlContent;
      else if (editorType === 'markdown') base.markdownContent = markdownContent;
      else if (editorType === 'text') base.textContent = textContent;
      else if (editorType === 'csv') base.csvData = csvData;
      else if (editorType === 'xlsx') base.xlsxData = xlsxData;
      return base;
    },
    [title, doc?.originalFilename, currentRevisionNumber, truncated, editorType, htmlContent, markdownContent, textContent, csvData, xlsxData]
  );

  const handleSave = useCallback(
    async ({ isAutosave = false, expectedRevOverride = null } = {}) => {
      if (!doc || saving || editorType === 'pdf' || truncated) return;
      setSaving(true);
      try {
        const res = await saveDocumentRevision(doc._id, buildSaveBody({ isAutosave, expectedRevOverride }));
        const data = res.data?.data;
        if (data?.document) setDoc(data.document);
        if (data?.revision) {
          setCurrentRevisionNumber(data.revision.revisionNumber);
          setRevisions((prev) => [data.revision, ...prev.filter((r) => r.revisionNumber !== data.revision.revisionNumber)]);
        }
        if (data?.indexing?.queued === false) {
          setIndexingStatus('failed');
          setIndexingError(data.indexing.error || 'Indexing queue unavailable');
          toast.error('Revision saved, but AI re-indexing queue is unavailable.');
        } else {
          setIndexingStatus('pending');
          setIndexingError(null);
          if (!isAutosave) toast.success(`Saved revision v${data?.revision?.revisionNumber || currentRevisionNumber + 1}`);
        }
        setDirty(false);
        setLastSavedAt(new Date());
        setConflictState(null);
      } catch (err) {
        const status = err?.response?.status;
        const code = err?.response?.data?.errorCode;
        if (status === 409 && code === 'REVISION_CONFLICT') {
          setConflictState({
            message: err?.response?.data?.message || 'Document was modified elsewhere.',
            serverRevisionNumber:
              err?.response?.data?.data?.currentRevisionNumber ??
              err?.response?.data?.details?.currentRevisionNumber,
          });
          setAutosaveEnabled(false);
        } else if (!isAutosave) {
          toast.error(err?.response?.data?.message || 'Failed to save revision');
        }
      } finally {
        setSaving(false);
      }
    },
    [doc, saving, editorType, truncated, buildSaveBody, currentRevisionNumber]
  );

  // Keyboard Ctrl/Cmd + S shortcut
  useEffect(() => {
    if (typeof window === 'undefined' || editorType === 'pdf') return undefined;
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSave({ isAutosave: false });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editorType, handleSave]);

  // Debounced autosave
  useEffect(() => {
    if (!autosaveEnabled || !dirty || saving || conflictState || editorType === 'pdf' || truncated) {
      return undefined;
    }
    const timer = setTimeout(() => {
      handleSave({ isAutosave: true });
    }, 6000);
    return () => clearTimeout(timer);
  }, [autosaveEnabled, dirty, saving, conflictState, editorType, truncated, handleSave]);

  const handleRestoreRevision = async (revNumber) => {
    if (!doc || restoringRevision) return;
    setRestoringRevision(revNumber);
    try {
      const res = await restoreDocumentRevision(doc._id, revNumber, {
        expectedRevisionNumber: currentRevisionNumber,
      });
      const restoredRev = res.data?.data?.revision;
      toast.success(`Restored v${revNumber} as v${restoredRev?.revisionNumber || currentRevisionNumber + 1}`);
      await fetchEditorPayload();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to restore revision');
    } finally {
      setRestoringRevision(null);
    }
  };

  const handleRetryIndex = async (revNumber) => {
    if (!doc || retryingIndex) return;
    setRetryingIndex(true);
    try {
      await retryRevisionIndexing(doc._id, revNumber || currentRevisionNumber);
      setIndexingStatus('pending');
      setIndexingError(null);
      toast.success('Re-indexing queued');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to retry indexing');
    } finally {
      setRetryingIndex(false);
    }
  };

  const handleExport = async (targetFormat, includeAnnotations = true) => {
    if (!doc || exporting) return;
    setExporting(true);
    setShowExportMenu(false);
    try {
      const res = await exportStudioDocument(doc._id, targetFormat, { includeAnnotations });
      const baseTitle = (title.trim() || doc.originalFilename || 'document').replace(/\.[^.]+$/, '');
      triggerBlobDownload(res.data, `${baseTitle}.${targetFormat}`);
      toast.success(`Exported ${targetFormat.toUpperCase()}`);
    } catch (err) {
      toast.error(err?.response?.data?.message || `Failed to export ${targetFormat.toUpperCase()}`);
    } finally {
      setExporting(false);
    }
  };

  const handleForceOverwriteConflict = async () => {
    if (!doc) return;
    try {
      const latestRes = await openDocumentInStudio(doc._id);
      const latestRev = latestRes.data?.data?.currentRevisionNumber || conflictState?.serverRevisionNumber;
      await handleSave({ isAutosave: false, expectedRevOverride: latestRev });
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to resolve conflict');
    }
  };

  const handleApplyAiSuggestion = (suggestedText) => {
    if (editorRef.current && typeof editorRef.current.replaceSelection === 'function') {
      editorRef.current.replaceSelection(suggestedText);
      setDirty(true);
      toast.success('AI suggestion applied to draft');
    }
  };

  if (isCreateMode) {
    return (
      <div className="space-y-6 max-w-3xl mx-auto py-8">
        <div className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl p-6 sm:p-8 text-center space-y-4 shadow-sm">
          <div className="h-12 w-12 rounded-2xl bg-[#EEF2FA] dark:bg-[#1E2E4A] text-[#1E40AF] dark:text-[#7FA4F0] flex items-center justify-center mx-auto">
            <FilePlus2 className="h-6 w-6" strokeWidth={1.5} />
          </div>
          <h1 className="text-xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">DocuWise Writing Studio</h1>
          <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] max-w-md mx-auto">
            Create Word documents, Markdown notes, plain text drafts, CSV tables, or multi-sheet Excel workbooks with AI writing assistance and automatic revision history.
          </p>
          <div className="flex flex-wrap justify-center gap-3 pt-2">
            <Button onClick={() => setShowNewModal(true)} leftIcon={<FilePlus2 className="h-4 w-4" />}>
              Create new document
            </Button>
            <Button variant="outline" onClick={() => navigate('/documents')}>
              Browse existing documents
            </Button>
          </div>
        </div>

        <NewDocumentModal
          isOpen={showNewModal}
          onClose={() => setShowNewModal(false)}
          folders={folders}
          onCreated={(createdDoc) => navigate(`/documents/${createdDoc._id}/edit`)}
        />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <LoadingSpinner size="lg" message="Opening Document Studio..." />
      </div>
    );
  }

  if (loadError || !doc) {
    return (
      <div className="max-w-lg mx-auto py-16 text-center space-y-4">
        <AlertCircle className="h-10 w-10 text-[#B91C1C] mx-auto" strokeWidth={1.5} />
        <h2 className="text-lg font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Unable to open Studio</h2>
        <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2]">{loadError || 'Document not found'}</p>
        <Button variant="outline" onClick={() => navigate('/documents')}>
          Back to documents
        </Button>
      </div>
    );
  }

  const supportsAiWriting = ['richtext', 'markdown', 'text'].includes(editorType);

  return (
    <div className="space-y-4 min-w-0">
      {/* Studio Top Bar */}
      <header className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl p-3.5 sm:px-5 sm:py-3.5 shadow-sm space-y-3 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3 min-w-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0 w-full sm:w-auto sm:flex-1">
            <Link
              to={`/documents/${doc._id}`}
              aria-label="Back to document details"
              className="p-2 rounded-lg text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#1C2533] flex-shrink-0"
            >
              <ArrowLeft className="h-4 w-4" strokeWidth={1.6} />
            </Link>
            <input
              type="text"
              size={1}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (editorType !== 'pdf') setDirty(true);
              }}
              readOnly={editorType === 'pdf'}
              aria-label="Document title"
              className="flex-1 min-w-0 max-w-full sm:max-w-md px-2.5 py-1 rounded-lg bg-transparent hover:bg-[#F7F4EE] focus:bg-[#F7F4EE] dark:hover:bg-[#1C2533] dark:focus:bg-[#1C2533] border border-transparent focus:border-[#1E40AF]/40 text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none"
            />
            <span className="px-2 py-0.5 rounded-md text-xs font-mono bg-[#EFE9DF] dark:bg-[#1C2533] text-[#1F1B16] dark:text-[#E8EDF4] flex-shrink-0">
              v{currentRevisionNumber}
            </span>
            <span className="hidden sm:inline-block px-2 py-0.5 rounded-md text-xs text-[#5E554A] dark:text-[#A5B1C2] bg-[#F7F4EE] dark:bg-[#111720] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex-shrink-0">
              {FORMAT_LABELS[doc.fileType] || doc.fileType?.toUpperCase()}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* AI Sync Status Badge */}
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 bg-[#F7F4EE] dark:bg-[#1C2533]">
              {indexingStatus === 'indexed' && (
                <>
                  <CheckCircle className="h-3.5 w-3.5 text-[#15803D] dark:text-[#5CD693]" />
                  <span className="text-[#15803D] dark:text-[#5CD693] font-medium">AI Synced</span>
                </>
              )}
              {(indexingStatus === 'pending' || indexingStatus === 'indexing') && (
                <>
                  <Clock className="h-3.5 w-3.5 text-[#B45309] dark:text-[#F5B951]" />
                  <span className="text-[#B45309] dark:text-[#F5B951] font-medium">Syncing AI...</span>
                </>
              )}
              {indexingStatus === 'failed' && (
                <>
                  <AlertCircle className="h-3.5 w-3.5 text-[#B91C1C] dark:text-[#F88B8B]" />
                  <span className="text-[#B91C1C] dark:text-[#F88B8B] font-medium">AI Sync Failed</span>
                  <button
                    type="button"
                    onClick={() => handleRetryIndex(currentRevisionNumber)}
                    disabled={retryingIndex}
                    className="ml-1 inline-flex items-center gap-1 underline text-[#1E40AF] dark:text-[#7FA4F0]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Retry
                  </button>
                </>
              )}
            </div>

            {supportsAiWriting && (
              <Button
                type="button"
                size="sm"
                variant={showAiPanel ? 'primary' : 'outline'}
                onClick={() => setShowAiPanel((prev) => !prev)}
                leftIcon={<Sparkles className="h-3.5 w-3.5" />}
              >
                AI Assist
              </Button>
            )}

            <Button
              type="button"
              size="sm"
              variant={showHistory ? 'primary' : 'outline'}
              onClick={() => setShowHistory((prev) => !prev)}
              leftIcon={<History className="h-3.5 w-3.5" />}
            >
              History ({revisions.length})
            </Button>

            <div className="relative" ref={exportMenuRef}>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={exporting}
                aria-haspopup="menu"
                aria-expanded={showExportMenu}
                onClick={() => setShowExportMenu((prev) => !prev)}
                leftIcon={<Download className="h-3.5 w-3.5" />}
                rightIcon={<ChevronDown className="h-3.5 w-3.5" />}
              >
                {exporting ? 'Exporting...' : 'Export'}
              </Button>
              {showExportMenu && (
                <div
                  role="menu"
                  aria-label="Export format options"
                  className="absolute right-0 mt-1.5 w-48 rounded-xl bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 shadow-lg py-1.5 z-30"
                >
                  {allowedExports.map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      role="menuitem"
                      onClick={() => handleExport(fmt, true)}
                      className="w-full text-left px-3.5 py-2 text-xs font-medium text-[#1F1B16] dark:text-[#E8EDF4] hover:bg-[#EFE9DF] dark:hover:bg-[#1C2533]"
                    >
                      {doc.fileType === 'pdf' && fmt === 'pdf'
                        ? 'Annotated PDF (.pdf)'
                        : `Export as ${fmt.toUpperCase()}`}
                    </button>
                  ))}
                  {doc.fileType === 'pdf' && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => handleExport('pdf', false)}
                      className="w-full text-left px-3.5 py-2 text-xs text-[#5E554A] dark:text-[#A5B1C2] hover:bg-[#EFE9DF] dark:hover:bg-[#1C2533]"
                    >
                      Original PDF (unannotated)
                    </button>
                  )}
                </div>
              )}
            </div>

            {editorType !== 'pdf' && (
              <Button
                type="button"
                size="sm"
                variant="primary"
                disabled={saving || truncated || (!dirty && title === (doc.title || doc.originalFilename))}
                onClick={() => handleSave({ isAutosave: false })}
                leftIcon={<Save className="h-3.5 w-3.5" />}
              >
                {saving ? 'Saving...' : 'Save'}
              </Button>
            )}
          </div>
        </div>

        {/* Sub-status row */}
        {editorType !== 'pdf' && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 text-xs text-[#5E554A] dark:text-[#A5B1C2]">
            <div className="flex items-center gap-3">
              <span>
                {saving
                  ? 'Saving revision...'
                  : dirty
                  ? 'Unsaved changes'
                  : lastSavedAt
                  ? `Saved at ${lastSavedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                  : 'All changes saved'}
              </span>
              {!doc.isStudioCreated && (
                <span className="text-[11px] text-[#7B7266] dark:text-[#7D8A9C]">
                  Original uploaded file preserved safely
                </span>
              )}
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autosaveEnabled}
                disabled={truncated}
                onChange={(e) => setAutosaveEnabled(e.target.checked)}
                className="rounded border-[#1F1B16]/25 text-[#1E40AF]"
              />
              <span>Autosave drafts</span>
            </label>
          </div>
        )}
      </header>

      {/* Format Compatibility / Unsupported Element Warnings */}
      {warnings.length > 0 && (
        <div className="bg-[#FFFBEB] dark:bg-[#2C2312] border border-[#B45309]/25 dark:border-[#F5B951]/25 rounded-xl p-3.5 space-y-1">
          {warnings.map((w, idx) => (
            <div key={idx} className="flex items-start gap-2 text-xs text-[#92400E] dark:text-[#FCD34D]">
              <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {indexingStatus === 'failed' && indexingError && (
        <div className="bg-[#FEF2F2] dark:bg-[#2C1619] border border-[#B91C1C]/20 dark:border-[#F87171]/25 rounded-xl px-4 py-2.5 text-xs text-[#B91C1C] dark:text-[#F88B8B]">
          Latest revision search sync failed ({indexingError}). Your saved edits are safe; click Retry to re-sync AI search & RAG.
        </div>
      )}

      {/* Main Studio Workspace Grid */}
      <div className={`grid grid-cols-1 gap-5 min-w-0 w-full ${(showAiPanel || showHistory) && editorType !== 'pdf' ? 'xl:grid-cols-4' : ''}`}>
        <div className={`min-w-0 w-full ${(showAiPanel || showHistory) && editorType !== 'pdf' ? 'xl:col-span-3' : ''}`}>
          {editorType === 'richtext' && (
            <RichTextStudioEditor
              ref={editorRef}
              initialHtml={htmlContent}
              onChange={(val) => {
                setHtmlContent(val);
                setDirty(true);
              }}
              onSelectionChange={setSelectedText}
            />
          )}
          {editorType === 'markdown' && (
            <MarkdownStudioEditor
              ref={editorRef}
              value={markdownContent}
              onChange={(val) => {
                setMarkdownContent(val);
                setDirty(true);
              }}
              onSelectionChange={setSelectedText}
            />
          )}
          {editorType === 'text' && (
            <PlainTextStudioEditor
              ref={editorRef}
              value={textContent}
              onChange={(val) => {
                setTextContent(val);
                setDirty(true);
              }}
              onSelectionChange={setSelectedText}
            />
          )}
          {(editorType === 'csv' || editorType === 'xlsx') && (
            <SpreadsheetStudioEditor
              mode={editorType}
              csvData={csvData}
              xlsxData={xlsxData}
              truncated={truncated}
              onChangeCsv={(next) => {
                setCsvData(next);
                setDirty(true);
              }}
              onChangeXlsx={(next) => {
                setXlsxData(next);
                setDirty(true);
              }}
            />
          )}
          {editorType === 'pdf' && (
            <PdfAnnotationViewer
              documentId={doc._id}
              annotations={annotations}
              onAnnotationsChange={setAnnotations}
              exporting={exporting}
              onExportAnnotatedPdf={() => handleExport('pdf', true)}
            />
          )}
        </div>

        {(showAiPanel || showHistory) && (
          <div className="space-y-4">
            {showAiPanel && supportsAiWriting && (
              <AiWritingAssistantPanel
                documentId={doc._id}
                documentTitle={title}
                selectedText={selectedText}
                onApplySuggestion={handleApplyAiSuggestion}
                onClose={() => setShowAiPanel(false)}
              />
            )}
            {showHistory && (
              <VersionHistoryDrawer
                revisions={revisions}
                currentRevisionNumber={currentRevisionNumber}
                restoringRevision={restoringRevision}
                retryingIndex={retryingIndex}
                onRestore={handleRestoreRevision}
                onRetryIndex={handleRetryIndex}
                onClose={() => setShowHistory(false)}
              />
            )}
          </div>
        )}
      </div>

      {/* Optimistic Concurrency Conflict Resolution Modal */}
      <Modal
        isOpen={Boolean(conflictState)}
        onClose={() => setConflictState(null)}
        title="Revision conflict detected"
        size="md"
      >
        <div className="space-y-4">
          <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">
            {conflictState?.message} Your unsaved edits in this tab have been preserved so you can decide how to proceed.
          </p>
          <div className="flex flex-wrap justify-end gap-2.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setConflictState(null);
                fetchEditorPayload();
              }}
            >
              Reload latest (discard my draft)
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={handleForceOverwriteConflict}
            >
              Save my draft as new revision
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default DocumentStudioPage;
