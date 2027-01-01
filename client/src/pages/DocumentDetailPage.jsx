import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, useSearchParams, useLocation, Link } from 'react-router-dom';
import {
  File, Download, Trash2, RefreshCw, BookOpen,
  ChevronRight, Clock, HardDrive, Layers, Tag, Save, AlertCircle,
  CheckCircle, Loader, ChevronDown, ChevronUp, Eye, LifeBuoy, MessageSquare, Folder,
} from 'lucide-react';
import {
  getDocument, updateDocument, deleteDocument,
  downloadDocument, getDocumentSummary, summarizeDocument, reprocessDocument,
} from '../api/documentApi';
import * as collectionApi from '../api/collectionApi';
import * as tagApi from '../api/tagApi';
import Button from '../components/common/Button';
import Card from '../components/common/Card';
import LoadingSpinner from '../components/common/LoadingSpinner';
import FeedbackModal from '../components/feedback/FeedbackModal';
import DocumentPreviewModal from '../components/documents/DocumentPreviewModal';
import { Edit3 } from 'lucide-react';
import { getLabelColorStyle } from '../utils/organizationColors';
import { getFileIconComponent } from '../utils/fileFormatUtils';
import { sanitizeMarkdownHref } from '../utils/chatExport';
import ReactMarkdown from 'react-markdown';
import toast from 'react-hot-toast';

const formatSize = (b) => {
  if (!b) return '—';
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
};

const formatDate = (d) =>
  d
    ? new Date(d).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';

const DocumentDetailPage = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const location = useLocation();

  const [doc, setDoc] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [saving, setSaving] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [reprocessing, setReprocessing] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [showPreviewModal, setShowPreviewModal] = useState(searchParams.get('view') === 'true');
  const [citedPage, setCitedPage] = useState(
    searchParams.get('page') || location.state?.citedPage || null
  );
  const [citedChunk] = useState(location.state?.citedChunk || null);
  const fromChat = location.state?.fromChat || false;
  const [showText, setShowText] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [summary, setSummary] = useState(null);
  const [keyPoints, setKeyPoints] = useState([]);
  const [summaryMeta, setSummaryMeta] = useState({ generatedAt: null, model: null, provider: null, cached: false });
  const [summaryError, setSummaryError] = useState(null);
  const [folders, setFolders] = useState([]);
  const [allTags, setAllTags] = useState([]);
  const [selectedFolderId, setSelectedFolderId] = useState('');
  const [selectedTagIds, setSelectedTagIds] = useState([]);
  const [savingOrg, setSavingOrg] = useState(false);

  const handleClosePreview = () => {
    setShowPreviewModal(false);
    if (searchParams.has('view')) {
      const newParams = new URLSearchParams(searchParams);
      newParams.delete('view');
      const searchStr = newParams.toString();
      navigate({ search: searchStr ? `?${searchStr}` : '' }, { replace: true, state: location.state });
    }
  };

  const applySummaryPayload = (payload = {}) => {
    const text = typeof payload.summary === 'string'
      ? payload.summary
      : (typeof payload.text === 'string' ? payload.text : null);
    const points = Array.isArray(payload.key_points)
      ? payload.key_points
      : (Array.isArray(payload.keyPoints) ? payload.keyPoints : []);
    if (text && text.trim()) {
      setSummary(text);
      setKeyPoints(points);
      setSummaryMeta({
        generatedAt: payload.generatedAt || null,
        model: payload.model || null,
        provider: payload.provider || null,
        cached: Boolean(payload.cached),
      });
      setSummaryError(null);
      return true;
    }
    return false;
  };

  useEffect(() => {
    const fetchDoc = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const [res, colRes, tagRes] = await Promise.all([
          getDocument(id),
          collectionApi.getCollections().catch(() => null),
          tagApi.getTags().catch(() => null),
        ]);
        const d = res.data?.data || res.data;
        setDoc(d);
        setEditTitle(d.title || d.originalFilename || '');
        setEditDesc(d.description || '');
        setSelectedFolderId(d.folder?._id || (typeof d.folder === 'string' ? d.folder : '') || '');
        setSelectedTagIds(
          Array.isArray(d.tags)
            ? d.tags.map((t) => (typeof t === 'string' ? t : t._id)).filter(Boolean)
            : []
        );
        if (colRes?.data?.data?.collections) {
          setFolders(colRes.data.data.collections);
        }
        if (Array.isArray(tagRes?.data?.data)) {
          setAllTags(tagRes.data.data);
        }
        if (!applySummaryPayload(d.summary) && d.extractedText) {
          try {
            const sumRes = await getDocumentSummary(id);
            const sumData = sumRes.data?.data || sumRes.data;
            if (sumData?.exists) {
              applySummaryPayload(sumData);
            }
          } catch {
            // Optional summary cache lookup
          }
        }
      } catch (err) {
        const status = err?.response?.status;
        if (status === 404 || status === 400) {
          toast.error('Document not found');
          navigate('/documents');
        } else {
          const retryAfter = err?.response?.headers?.['retry-after'] || err?.response?.headers?.['Retry-After'];
          const msg = status === 429
            ? `Too many requests right now.${retryAfter ? ` Please retry in ~${Math.ceil(Number(retryAfter))}s.` : ' Please wait a moment and retry.'}`
            : (err?.response?.data?.message || 'Unable to load document right now. Please try again.');
          setLoadError(msg);
          toast.error(msg);
        }
      }
      setLoading(false);
    };
    fetchDoc();
  }, [id, retryNonce]);

  const handleSaveOrganization = async (e) => {
    e.preventDefault();
    setSavingOrg(true);
    try {
      const res = await updateDocument(id, {
        folderId: selectedFolderId || null,
        tagIds: selectedTagIds,
      });
      const updated = res.data?.data || res.data;
      setDoc((prev) => ({
        ...prev,
        folder: updated.folder ?? null,
        tags: updated.tags ?? [],
      }));
      toast.success('Folder and tags updated');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to update folder or tags');
    } finally {
      setSavingOrg(false);
    }
  };

  const handleToggleDocTag = (tagId) => {
    setSelectedTagIds((prev) => (
      prev.includes(tagId) ? prev.filter((t) => t !== tagId) : [...prev, tagId]
    ));
  };

  useEffect(() => {
    let interval;
    const shouldPoll =
      doc?.status === 'processing' ||
      doc?.status === 'uploaded' ||
      doc?.status === 'pending' ||
      doc?.aiStatus === 'extracting';

    if (shouldPoll) {
      interval = setInterval(async () => {
        try {
          const res = await getDocument(id);
          const d = res.data?.data || res.data;
          setDoc(prev => ({
            ...d,
            title: prev.title !== (d.title || d.originalFilename) ? prev.title : d.title,
            description: prev.description !== (d.description || '') ? prev.description : d.description,
          }));
          if (!applySummaryPayload(d.summary) && d.extractedText && (d.status === 'processed' || d.status === 'completed')) {
            try {
              const sumRes = await getDocumentSummary(id);
              const sumData = sumRes.data?.data || sumRes.data;
              if (sumData?.exists) applySummaryPayload(sumData);
            } catch {
              // Optional summary lookup
            }
          }
        } catch {
          // Silent catch for polling
        }
      }, 4000);
    }
    return () => clearInterval(interval);
  }, [doc?.status, doc?.aiStatus, id]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await updateDocument(id, { title: editTitle, description: editDesc });
      setDoc(prev => ({ ...prev, title: editTitle, description: editDesc }));
      toast.success('Document updated');
    } catch {
      toast.error('Failed to update');
    }
    setSaving(false);
  };

  const handleDelete = async () => {
    try {
      await deleteDocument(id);
      toast.success('Document deleted');
      navigate('/documents');
    } catch {
      toast.error('Failed to delete');
    }
  };

  const handleDownload = async () => {
    try {
      const res = await downloadDocument(id);
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.originalFilename || 'document';
      a.click();
      window.URL.revokeObjectURL(url);
    } catch {
      toast.error('Download failed');
    }
  };

  const handleSummarize = async (force = false) => {
    setSummarizing(true);
    setSummaryError(null);
    try {
      const res = await summarizeDocument(id, force ? { force: true } : {});
      const data = res.data?.data || res.data;
      if (!applySummaryPayload(data)) {
        throw new Error('Empty summary response');
      }
      toast.success(force ? 'Summary regenerated' : (data.cached ? 'Loaded saved summary' : 'Summary generated'));
    } catch (err) {
      const status = err?.response?.status;
      const retryAfter = err?.response?.headers?.['retry-after'] || err?.response?.headers?.['Retry-After'];
      let message = err?.response?.data?.message || 'Failed to generate summary';
      if (status === 429 && retryAfter && !/\d+\s*s/i.test(message)) {
        message = `${message} (retry in ~${Math.ceil(Number(retryAfter))}s)`;
      }
      setSummaryError(message);
      toast.error(message);
    }
    setSummarizing(false);
  };

  const handleReprocess = async () => {
    setReprocessing(true);
    try {
      await reprocessDocument(id);
      setDoc(prev => ({ ...prev, status: 'processing', aiStatus: 'extracting', summary: null }));
      setSummary(null);
      setKeyPoints([]);
      setSummaryMeta({ generatedAt: null, model: null, provider: null, cached: false });
      setSummaryError(null);
      toast.success('Document re-queued for processing');
    } catch {
      toast.error('Reprocess failed');
    }
    setReprocessing(false);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <LoadingSpinner />
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="max-w-lg mx-auto py-16">
        <Card className="p-6 space-y-4">
          <div role="alert" className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-[#B91C1C] dark:text-[#F88B8B] flex-shrink-0 mt-0.5" strokeWidth={1.5} />
            <div>
              <h2 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Unable to load document</h2>
              <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] mt-1">{loadError}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => setRetryNonce((n) => n + 1)}>
              Retry
            </Button>
            <Button size="sm" variant="outline" onClick={() => navigate('/documents')}>
              Back to Documents
            </Button>
          </div>
        </Card>
      </div>
    );
  }
  if (!doc) return null;

  const Icon = getFileIconComponent(doc.fileType) || File;
  const pipelineSteps = [
    { key: 'uploaded', label: 'Uploaded' },
    { key: 'extracting', label: 'Extracting' },
    { key: 'processing', label: 'Processing' },
    { key: 'completed', label: 'Processed' },
  ];
  const currentStep =
    doc.status === 'failed'
      ? -1
      : doc.status === 'processed' || doc.status === 'completed' || doc.aiStatus === 'completed'
      ? 3
      : doc.status === 'processing' || doc.aiStatus === 'extracting'
      ? 2
      : doc.status === 'uploaded'
      ? 0
      : 1;

  return (
    <div className="space-y-6">
      {/* Breadcrumb */}
      <nav className="flex items-center gap-2 text-sm text-[#5E554A] dark:text-[#A5B1C2]">
        <Link to="/documents" className="hover:text-[#1E40AF] dark:hover:text-[#7FA4F0] transition-colors duration-150">
          Documents
        </Link>
        <ChevronRight className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} />
        <span className="text-[#1F1B16] dark:text-[#E8EDF4] font-medium truncate max-w-[320px]">
          {doc.title || doc.originalFilename}
        </span>
      </nav>

      {/* Citation Reference Banner */}
      {citedPage && (
        <div className="bg-[#EEF2FA] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:border-[#7FA4F0]/25 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm">
          <div className="flex items-center gap-3 min-w-0">
            <span className="px-2 py-1 rounded-md bg-[#FDFBF7] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#161D27] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25 font-mono text-xs font-medium tabular-nums flex-shrink-0">
              p. {citedPage}
            </span>
            <div className="min-w-0">
              <p className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                Referenced from {fromChat ? 'AI Chat' : 'Search'} · Page {citedPage}
              </p>
              {citedChunk && (
                <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] truncate mt-0.5 max-w-xl">
                  &quot;{citedChunk}&quot;
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <Button
              onClick={() => setShowPreviewModal(true)}
              variant="primary"
              size="sm"
              leftIcon={<Eye className="h-3.5 w-3.5" strokeWidth={1.5} />}
            >
              Open at page {citedPage}
            </Button>
            <button
              onClick={() => setCitedPage(null)}
              className="text-xs text-[#5E554A] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4] font-medium px-2 py-1 transition-colors duration-150"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column */}
        <div className="lg:col-span-2 space-y-6">
          {/* Title & Description */}
          <Card className="p-5 sm:p-6">
            <div className="space-y-4">
              <div>
                <label className="block text-[13px] font-medium text-[#5E554A] dark:text-[#A5B1C2]">Title</label>
                <input
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full mt-1.5 px-3.5 py-2 bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 rounded-lg text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25 focus:bg-[#FDFBF7] dark:focus:bg-[#161D27]"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#5E554A] dark:text-[#A5B1C2]">Description</label>
                <textarea
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  rows={3}
                  placeholder="Add an archival note or description"
                  className="w-full mt-1.5 px-3.5 py-2 bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] placeholder:text-[#7B7266]/70 dark:placeholder:text-[#7D8A9C]/70 focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25 focus:bg-[#FDFBF7] dark:focus:bg-[#161D27]"
                />
              </div>
              {(editTitle !== (doc.title || doc.originalFilename) || editDesc !== (doc.description || '')) && (
                <Button
                  onClick={handleSave}
                  leftIcon={<Save className="h-4 w-4" strokeWidth={1.5} />}
                  disabled={saving}
                  size="sm"
                >
                  {saving ? 'Saving' : 'Save changes'}
                </Button>
              )}
            </div>
          </Card>

          {/* Processing Pipeline */}
          <Card className="p-5 sm:p-6">
            <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-4">Processing status</h3>
            {doc.status === 'failed' ? (
              <div className="flex items-start gap-3 p-4 bg-[#FEF2F2] border border-[#B91C1C]/20 dark:bg-[#2C1619] dark:border-[#F87171]/25 rounded-lg">
                <AlertCircle className="h-4 w-4 text-[#B91C1C] dark:text-[#F88B8B] flex-shrink-0 mt-0.5" strokeWidth={1.5} />
                <div>
                  <p className="text-sm font-medium text-[#B91C1C] dark:text-[#F88B8B]">Processing failed</p>
                  <p className="text-xs text-[#991B1B] dark:text-[#FCA5A5] mt-1">{doc.processingError || 'Unknown error occurred'}</p>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                {pipelineSteps.map((step, i) => (
                  <React.Fragment key={step.key}>
                    <div
                      className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium border transition-colors duration-150 ${
                        i <= currentStep
                          ? 'bg-[#ECFDF3] text-[#15803D] border-[#15803D]/20 dark:bg-[#132920] dark:text-[#5CD693] dark:border-[#34D399]/25'
                          : 'bg-[#F7F4EE] text-[#7B7266] border-[#1F1B16]/8 dark:bg-[#1C2533] dark:text-[#7D8A9C] dark:border-[#E6EBF2]/10'
                      }`}
                    >
                      {i < currentStep ? (
                        <CheckCircle className="h-3.5 w-3.5" strokeWidth={1.5} />
                      ) : i === currentStep && doc.status === 'processing' ? (
                        <Loader className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                      ) : (
                        <div
                          className={`h-3 w-3 rounded-full border-2 ${
                            i <= currentStep ? 'border-[#16A34A] bg-[#16A34A] dark:border-[#34D399] dark:bg-[#34D399]' : 'border-[#7B7266]/40 dark:border-[#7D8A9C]/40'
                          }`}
                        />
                      )}
                      <span className="hidden sm:inline">{step.label}</span>
                    </div>
                    {i < pipelineSteps.length - 1 && (
                      <div className={`flex-1 h-px ${i < currentStep ? 'bg-[#16A34A]/50 dark:bg-[#34D399]/40' : 'bg-[#1F1B16]/12 dark:bg-[#E6EBF2]/12'}`} />
                    )}
                  </React.Fragment>
                ))}
              </div>
            )}
          </Card>

          {/* Summary */}
          {(summary || doc.metadata?.summary_snippet || doc.extractedText || summarizing || summaryError) && (
            <Card className="p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] flex items-center gap-2">
                  <BookOpen className="h-4 w-4 text-[#1E40AF] dark:text-[#7FA4F0]" strokeWidth={1.5} /> Summary
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  {summaryMeta.generatedAt && (
                    <span className="text-[11px] font-mono text-[#7B7266] dark:text-[#7D8A9C]">
                      Saved {formatDate(summaryMeta.generatedAt)}{summaryMeta.model ? ` · ${summaryMeta.model}` : ''}
                    </span>
                  )}
                  {doc.extractedText && (
                    <Button
                      onClick={() => handleSummarize(Boolean(summary))}
                      variant="outline"
                      size="sm"
                      disabled={summarizing}
                      leftIcon={
                        summarizing ? (
                          <Loader className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
                        )
                      }
                    >
                      {summarizing ? 'Generating' : (summary ? 'Regenerate' : 'Generate summary')}
                    </Button>
                  )}
                </div>
              </div>

              {summaryError && (
                <div
                  role="alert"
                  className="mb-3 rounded-lg border border-[#B91C1C]/25 bg-[#FEF2F2] dark:border-[#F87171]/25 dark:bg-[#2C1619] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span className="text-[#991B1B] dark:text-[#FCA5A5]">{summaryError}</span>
                  <button
                    type="button"
                    onClick={() => handleSummarize(Boolean(summary))}
                    disabled={summarizing}
                    className="font-medium text-[#B91C1C] dark:text-[#F88B8B] hover:underline"
                  >
                    Retry
                  </button>
                </div>
              )}

              {summarizing && !summary ? (
                <div className="flex items-center gap-2 py-4 text-sm text-[#5E554A] dark:text-[#A5B1C2]">
                  <Loader className="h-4 w-4 animate-spin text-[#1E40AF] dark:text-[#7FA4F0]" strokeWidth={1.5} />
                  <span>Generating document summary and key takeaways...</span>
                </div>
              ) : (summary || doc.metadata?.summary_snippet) ? (
                <>
                  <div className="text-sm text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">
                    <ReactMarkdown
                      components={{
                        p: ({ node, ...props }) => <p className="mb-2.5 last:mb-0" {...props} />,
                        ul: ({ node, ...props }) => <ul className="list-disc pl-5 mb-2.5 space-y-1" {...props} />,
                        ol: ({ node, ...props }) => <ol className="list-decimal pl-5 mb-2.5 space-y-1" {...props} />,
                        li: ({ node, ...props }) => <li className="leading-relaxed" {...props} />,
                        h1: ({ node, ...props }) => <h1 className="text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-2 mt-3 first:mt-0" {...props} />,
                        h2: ({ node, ...props }) => <h2 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-1.5 mt-3 first:mt-0" {...props} />,
                        h3: ({ node, ...props }) => <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-1 mt-2.5 first:mt-0" {...props} />,
                        blockquote: ({ node, ...props }) => (
                          <blockquote
                            className="border-l-2 border-[#1E40AF]/35 dark:border-[#7FA4F0]/45 pl-3 my-2 text-[#5E554A] dark:text-[#A5B1C2] italic"
                            {...props}
                          />
                        ),
                        strong: ({ node, ...props }) => <strong className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]" {...props} />,
                        em: ({ node, ...props }) => <em className="italic text-[#1F1B16] dark:text-[#E8EDF4]" {...props} />,
                        a: ({ node, href, children, ...props }) => {
                          const safeHref = sanitizeMarkdownHref(href);
                          if (!safeHref) {
                            return <span className="text-[#5E554A] dark:text-[#A5B1C2]">{children}</span>;
                          }
                          const isExternal = /^https?:/i.test(safeHref);
                          return (
                            <a
                              href={safeHref}
                              target={isExternal ? '_blank' : undefined}
                              rel={isExternal ? 'noopener noreferrer' : undefined}
                              className="text-[#1E40AF] dark:text-[#7FA4F0] hover:underline break-all"
                              {...props}
                            >
                              {children}
                            </a>
                          );
                        },
                        code: ({ node, inline, ...props }) =>
                          inline ? (
                            <code className="bg-[#EFE9DF] dark:bg-[#111720] px-1.5 py-0.5 rounded text-xs font-mono text-[#1F1B16] dark:text-[#E8EDF4]" {...props} />
                          ) : (
                            <code className="block bg-[#1F1B16] text-[#F7F4EE] dark:bg-[#0B0F15] dark:text-[#E8EDF4] p-3 rounded-lg text-xs font-mono mb-2.5 overflow-x-auto" {...props} />
                          ),
                      }}
                    >
                      {summary || doc.metadata?.summary_snippet}
                    </ReactMarkdown>
                  </div>
                  {keyPoints.length > 0 && (
                    <div className="mt-4 pt-4 border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
                      <h4 className="text-xs font-medium text-[#7B7266] dark:text-[#7D8A9C] mb-2.5">Key takeaways</h4>
                      <ul className="space-y-2">
                        {keyPoints.map((point, i) => (
                          <li key={i} className="flex items-start gap-2.5 text-sm text-[#5E554A] dark:text-[#A5B1C2]">
                            <span className="h-5 w-5 rounded-md bg-[#EFE9DF] text-[#1F1B16] dark:bg-[#1C2533] dark:text-[#E8EDF4] font-mono flex items-center justify-center text-xs tabular-nums flex-shrink-0 mt-0.5">
                              {i + 1}
                            </span>
                            <span className="leading-relaxed">{point}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-sm text-[#7B7266] dark:text-[#7D8A9C]">
                  No saved summary yet. Generate one to persist an AI summary and key takeaways for this document.
                </p>
              )}
            </Card>
          )}

          {/* Metadata */}
          {doc.metadata && Object.keys(doc.metadata).length > 0 && (
            <Card className="p-5 sm:p-6">
              <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-3">Extracted metadata</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {doc.metadata.extracted_title && (
                  <div className="bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 rounded-lg p-3">
                    <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C]">Title</p>
                    <p className="text-sm text-[#1F1B16] dark:text-[#E8EDF4] mt-1">{doc.metadata.extracted_title}</p>
                  </div>
                )}
                {doc.metadata.authors?.length > 0 && (
                  <div className="bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 rounded-lg p-3">
                    <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C]">Authors</p>
                    <p className="text-sm text-[#1F1B16] dark:text-[#E8EDF4] mt-1">{doc.metadata.authors.join(', ')}</p>
                  </div>
                )}
                {(doc.metadata.detected_language || doc.metadata.language) && (
                  <div className="bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 rounded-lg p-3">
                    <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C]">Language</p>
                    <p className="text-sm font-mono text-[#1F1B16] dark:text-[#E8EDF4] mt-1">
                      {(doc.metadata.detected_language || doc.metadata.language).toUpperCase()}
                    </p>
                  </div>
                )}
                {doc.metadata.word_count && (
                  <div className="bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 rounded-lg p-3">
                    <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C]">Word count</p>
                    <p className="text-sm font-mono text-[#1F1B16] dark:text-[#E8EDF4] mt-1 tabular-nums">
                      {doc.metadata.word_count.toLocaleString()}
                    </p>
                  </div>
                )}
              </div>
              {doc.metadata.keywords?.length > 0 && (
                <div className="mt-4">
                  <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C] mb-2">Keywords</p>
                  <div className="flex flex-wrap gap-1.5">
                    {doc.metadata.keywords.map((kw, i) => (
                      <span
                        key={i}
                        className="px-2 py-0.5 bg-[#EFE9DF] text-[#5E554A] border border-[#1F1B16]/8 dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/10 text-xs rounded-md"
                      >
                        {kw}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </Card>
          )}

          {/* Extracted Text Preview */}
          {doc.extractedText && (
            <Card className="p-5 sm:p-6">
              <button
                onClick={() => setShowText(!showText)}
                className="flex items-center justify-between w-full text-left"
              >
                <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] flex items-center gap-2">
                  <Eye className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} /> Extracted text preview
                </h3>
                {showText ? (
                  <ChevronUp className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} />
                ) : (
                  <ChevronDown className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} />
                )}
              </button>
              {showText && (
                <pre className="mt-3 p-4 bg-[#F7F4EE] dark:bg-[#0F141B] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 rounded-lg text-xs text-[#5E554A] dark:text-[#A5B1C2] whitespace-pre-wrap max-h-64 overflow-y-auto font-mono leading-relaxed">
                  {doc.extractedText.substring(0, 2000)}
                  {doc.extractedText.length > 2000 ? '\n\n... (truncated)' : ''}
                </pre>
              )}
            </Card>
          )}
        </div>

        {/* Right Column */}
        <div className="space-y-4">
          {/* File Info */}
          <Card className="p-5">
            <div className="flex items-center gap-3 mb-4">
              <div className="h-10 w-10 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center text-[#5E554A] dark:text-[#A5B1C2]">
                <Icon className="h-5 w-5" strokeWidth={1.5} />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="px-2 py-0.5 rounded-md font-mono text-xs font-medium bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25">
                  {doc.fileType?.toUpperCase()}
                </span>
                {doc.predictedCategory && (
                  <span className="px-2 py-0.5 rounded-md text-xs font-medium bg-[#EFE9DF] text-[#5E554A] border border-[#1F1B16]/8 dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/10">
                    {doc.predictedCategory}
                  </span>
                )}
              </div>
            </div>
            <div className="space-y-2.5 text-xs text-[#5E554A] dark:text-[#A5B1C2]">
              <div className="flex items-center gap-2.5 font-mono tabular-nums">
                <HardDrive className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C] flex-shrink-0" strokeWidth={1.5} />
                <span>{formatSize(doc.fileSize)}</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Clock className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C] flex-shrink-0" strokeWidth={1.5} />
                <span>{formatDate(doc.createdAt)}</span>
              </div>
              {doc.pageCount && (
                <div className="flex items-center gap-2.5 font-mono tabular-nums">
                  <Layers className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C] flex-shrink-0" strokeWidth={1.5} />
                  <span>{doc.pageCount} page{doc.pageCount > 1 ? 's' : ''}</span>
                </div>
              )}
              {doc.chunkCount && (
                <div className="flex items-center gap-2.5 font-mono tabular-nums">
                  <Tag className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C] flex-shrink-0" strokeWidth={1.5} />
                  <span>{doc.chunkCount} chunks indexed</span>
                </div>
              )}
              <div className="flex flex-wrap gap-1.5 pt-1">
                {doc.isOcrProcessed && (
                  <span className="inline-block px-2 py-0.5 bg-[#EFE9DF] text-[#5E554A] border border-[#1F1B16]/10 dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/12 text-xs rounded-md">
                    OCR processed
                  </span>
                )}
                {doc.metadata?.ocr_quality_warning && (
                  <span className="inline-block px-2 py-0.5 bg-[#FEF3C7] text-[#B45309] border border-[#B45309]/25 dark:bg-[#2A2112] dark:text-[#F5B951] dark:border-[#F59E0B]/25 text-xs rounded-md font-medium">
                    Low OCR confidence
                  </span>
                )}
              </div>
            </div>
          </Card>

          {/* Folder & Tags */}
          <Card className="p-5">
            <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-3 flex items-center gap-2">
              <Folder className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} />
              Organization
            </h3>
            <form onSubmit={handleSaveOrganization} className="space-y-3">
              <div>
                <label
                  htmlFor="doc-folder-select"
                  className="block text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2] mb-1"
                >
                  Folder
                </label>
                <select
                  id="doc-folder-select"
                  value={selectedFolderId}
                  onChange={(e) => setSelectedFolderId(e.target.value)}
                  className="w-full h-9 px-2.5 bg-[#F7F4EE] dark:bg-[#0F141B] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-xs text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA]"
                >
                  <option value="">Unfiled</option>
                  {folders.map((f) => (
                    <option key={f._id} value={f._id}>{f.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <span className="block text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2] mb-1.5">
                  Tags
                </span>
                {allTags.length === 0 ? (
                  <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C]">
                    No tags yet. Create tags from the Documents page.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {allTags.map((t) => {
                      const active = selectedTagIds.includes(t._id);
                      const style = getLabelColorStyle(t.color);
                      return (
                        <button
                          key={t._id}
                          type="button"
                          onClick={() => handleToggleDocTag(t._id)}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs border transition-colors ${
                            active
                              ? `${style.pill} font-medium ring-1 ring-current`
                              : 'bg-[#F7F4EE] dark:bg-[#0F141B] text-[#5E554A] dark:text-[#A5B1C2] border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 hover:bg-[#EFE9DF] dark:hover:bg-[#1C2533]'
                          }`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
                          {t.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              <Button
                type="submit"
                variant="outline"
                size="sm"
                className="w-full justify-center"
                isLoading={savingOrg}
                leftIcon={<Save className="h-3.5 w-3.5" strokeWidth={1.5} />}
              >
                Save organization
              </Button>
            </form>
          </Card>

          {/* Actions */}
          <Card className="p-5 space-y-2">
            {['docx', 'md', 'txt', 'csv', 'xlsx', 'pdf'].includes(String(doc.fileType || '').toLowerCase()) && (
              <Button
                onClick={() => navigate(`/documents/${doc._id}/edit`)}
                variant="primary"
                className="w-full justify-center"
                leftIcon={<Edit3 className="h-4 w-4" strokeWidth={1.5} />}
              >
                {doc.fileType === 'pdf' ? 'Annotate PDF in Studio' : 'Open in Studio'}
              </Button>
            )}
            <Button
              onClick={() => setShowPreviewModal(true)}
              variant="outline"
              className="w-full justify-center"
              leftIcon={<Eye className="h-4 w-4" strokeWidth={1.5} />}
            >
              View document file
            </Button>
            <Button
              onClick={() => navigate(`/chat?doc=${doc._id}`)}
              variant="outline"
              className="w-full justify-center"
              disabled={!(doc.status === 'processed' || doc.status === 'completed')}
              leftIcon={<MessageSquare className="h-4 w-4" strokeWidth={1.5} />}
            >
              Chat with this document
            </Button>
            <Button
              onClick={handleDownload}
              variant="outline"
              className="w-full justify-center"
              leftIcon={<Download className="h-4 w-4" strokeWidth={1.5} />}
            >
              Download original
            </Button>
            <Button
              onClick={() => handleSummarize(Boolean(summary))}
              variant="outline"
              className="w-full justify-center"
              leftIcon={
                summarizing ? (
                  <Loader className="h-4 w-4 animate-spin" strokeWidth={1.5} />
                ) : (
                  <BookOpen className="h-4 w-4" strokeWidth={1.5} />
                )
              }
              disabled={summarizing || !doc.extractedText}
            >
              {summarizing ? 'Generating' : (summary ? 'Regenerate summary' : 'Generate summary')}
            </Button>
            <Button
              onClick={handleReprocess}
              variant="outline"
              className="w-full justify-center"
              leftIcon={
                reprocessing ? (
                  <Loader className="h-4 w-4 animate-spin" strokeWidth={1.5} />
                ) : (
                  <RefreshCw className="h-4 w-4" strokeWidth={1.5} />
                )
              }
              disabled={reprocessing}
            >
              {reprocessing ? 'Re-processing' : 'Reprocess'}
            </Button>
            <Button
              onClick={() => setShowFeedbackModal(true)}
              variant="outline"
              className="w-full justify-center"
              leftIcon={<LifeBuoy className="h-4 w-4 text-[#B45309] dark:text-[#F5B951]" strokeWidth={1.5} />}
            >
              Report OCR / doc issue
            </Button>
            <button
              onClick={() => setShowDelete(true)}
              className="w-full h-9 px-4 text-sm font-medium text-[#B91C1C] border border-[#B91C1C]/25 bg-[#FDFBF7] hover:bg-[#FEF2F2] dark:text-[#F88B8B] dark:border-[#F87171]/25 dark:bg-[#161D27] dark:hover:bg-[#2C1619] rounded-lg transition-colors duration-150 flex items-center justify-center gap-2"
            >
              <Trash2 className="h-4 w-4" strokeWidth={1.5} /> Delete document
            </button>
          </Card>
        </div>
      </div>

      {/* Delete Modal */}
      {showDelete && (
        <div
          className="fixed inset-0 bg-[#1F1B16]/45 dark:bg-black/65 flex items-center justify-center z-50 p-4"
          onClick={() => setShowDelete(false)}
        >
          <div
            className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl p-6 max-w-sm w-full shadow-[0_8px_24px_rgba(31,27,22,0.12)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Delete document?</h3>
            <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-2 leading-relaxed">
              This permanently removes the document, its extracted text, and vector embeddings.
            </p>
            <div className="flex gap-2.5 mt-5 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowDelete(false)}>
                Cancel
              </Button>
              <Button variant="danger" size="sm" onClick={handleDelete}>
                Delete
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Feedback Modal */}
      {doc && (
        <FeedbackModal
          isOpen={showFeedbackModal}
          onClose={() => setShowFeedbackModal(false)}
          initialType={doc.isOcrProcessed ? 'ocr_issue' : 'bug'}
          initialDocumentId={doc._id}
          initialTitle={`Issue with ${doc.originalFilename || 'Document'}`}
        />
      )}

      {/* In-App Document Preview Modal */}
      {doc && (
        <DocumentPreviewModal
          isOpen={showPreviewModal}
          onClose={handleClosePreview}
          doc={doc}
          initialPage={citedPage}
          highlightedChunk={citedChunk}
        />
      )}
    </div>
  );
};

export default DocumentDetailPage;
