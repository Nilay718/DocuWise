import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  MessageSquare,
  UploadCloud,
  Files,
  LayoutDashboard,
  FileText,
  FileType,
  File,
  Image,
  ArrowRight,
  Clock,
  Sparkles,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getDocuments, getDocumentStats } from '../api/documentApi';
import { getSessions } from '../api/chatApi';
import Card from '../components/common/Card';
import Button from '../components/common/Button';
import StatusBadge from '../components/common/StatusBadge';
import EmptyState from '../components/common/EmptyState';
import LoadingSpinner from '../components/common/LoadingSpinner';
import { formatFileSize } from '../utils/formatters';

const FILE_TYPE_ICONS = {
  pdf: FileText,
  docx: FileType,
  xlsx: FileText,
  pptx: FileText,
  md: FileText,
  csv: FileText,
  txt: File,
  jpg: Image,
  jpeg: Image,
  png: Image,
};

const getTimeGreeting = () => {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
};

const formatCompactDate = (dateValue) => {
  if (!dateValue) return '';
  return new Date(dateValue).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const isDocInFlight = (doc) => {
  const activeStatuses = ['uploaded', 'pending', 'processing'];
  const activeAi = ['pending', 'extracting', 'extracted', 'analyzing', 'analyzed', 'indexing'];
  return activeStatuses.includes(doc?.status) || activeAi.includes(doc?.aiStatus);
};

const HomePage = () => {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [entryMode, setEntryMode] = useState('search');
  const [entryInput, setEntryInput] = useState('');

  const [recentDocs, setRecentDocs] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [stats, setStats] = useState(null);

  const [loading, setLoading] = useState(true);
  const [docsError, setDocsError] = useState(false);
  const [sessionsError, setSessionsError] = useState(false);
  const [statsError, setStatsError] = useState(false);

  const fetchWorkspaceData = useCallback(
    async ({ silent = false, isCancelled = () => false } = {}) => {
      if (!user?._id) return;
      if (!silent) {
        setLoading(true);
      }

      const [docsRes, sessionsRes, statsRes] = await Promise.allSettled([
        getDocuments({ limit: 5, sort: '-createdAt' }),
        getSessions(),
        getDocumentStats(),
      ]);

      if (isCancelled()) return;

      if (docsRes.status === 'fulfilled') {
        setRecentDocs(docsRes.value.data?.data || []);
        setDocsError(false);
      } else if (!silent) {
        setDocsError(true);
      }

      if (sessionsRes.status === 'fulfilled') {
        const allSessions = sessionsRes.value.data?.data || [];
        setSessions(allSessions.slice(0, 5));
        setSessionsError(false);
      } else if (!silent) {
        setSessionsError(true);
      }

      if (statsRes.status === 'fulfilled') {
        setStats(statsRes.value.data?.data || null);
        setStatsError(false);
      } else if (!silent) {
        setStatsError(true);
      }

      if (!silent) {
        setLoading(false);
      }
    },
    [user?._id]
  );

  useEffect(() => {
    let cancelled = false;
    setRecentDocs([]);
    setSessions([]);
    setStats(null);
    setDocsError(false);
    setSessionsError(false);
    setStatsError(false);

    fetchWorkspaceData({ isCancelled: () => cancelled });
    return () => {
      cancelled = true;
    };
  }, [fetchWorkspaceData]);

  const hasActiveProcessing = (stats?.pending || 0) > 0 || recentDocs.some(isDocInFlight);

  useEffect(() => {
    if (!hasActiveProcessing || !user?._id) return;
    let cancelled = false;
    const interval = setInterval(() => {
      fetchWorkspaceData({ silent: true, isCancelled: () => cancelled });
    }, 5000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [hasActiveProcessing, user?._id, fetchWorkspaceData]);

  const handleEntrySubmit = (e) => {
    e.preventDefault();
    const trimmed = entryInput.trim();
    if (!trimmed) return;
    if (entryMode === 'ai') {
      navigate(`/chat?q=${encodeURIComponent(trimmed)}`);
    } else {
      navigate(`/search?q=${encodeURIComponent(trimmed)}&type=hybrid`);
    }
  };

  const firstName = user?.name?.trim()?.split(/\s+/)[0];
  const totalDocs = stats?.total ?? recentDocs.length;
  const processedDocs = stats?.processed ?? 0;
  const pendingDocs = stats?.pending ?? 0;
  const failedDocs = stats?.failed ?? 0;
  const processedPct = totalDocs > 0 ? Math.round((processedDocs / totalDocs) * 100) : 0;

  const isBrandNewEmpty =
    !loading &&
    !docsError &&
    !sessionsError &&
    !statsError &&
    totalDocs === 0 &&
    recentDocs.length === 0 &&
    sessions.length === 0;

  const quickActions = [
    {
      title: 'Upload',
      desc: 'Add PDFs, DOCX, TXT, or scans',
      icon: UploadCloud,
      path: '/upload',
    },
    {
      title: 'Ask AI',
      desc: 'Start a cited Q&A conversation',
      icon: MessageSquare,
      path: '/chat',
    },
    {
      title: 'Browse Documents',
      desc: 'Filter and inspect your files',
      icon: Files,
      path: '/documents',
    },
    {
      title: 'Archive Overview',
      desc: 'Detailed counts and index health',
      icon: LayoutDashboard,
      path: '/dashboard',
    },
  ];

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <LoadingSpinner size="lg" message="Loading workspace..." />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Greeting + Unified Search / Ask AI Entry */}
      <section className="bg-[#FDFBF7] dark:bg-[#161D27] rounded-2xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 p-6 sm:p-8 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.08em] text-[#1E40AF] dark:text-[#7FA4F0]">
              Workspace
            </p>
            <h2 className="font-serif text-[28px] sm:text-[34px] font-normal leading-[1.15] tracking-[-0.02em] text-[#1F1B16] dark:text-[#E8EDF4] mt-1.5">
              {firstName ? `${getTimeGreeting()}, ${firstName}` : getTimeGreeting()}
            </h2>
            <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-1.5">
              {isBrandNewEmpty
                ? 'Upload your first document to unlock hybrid search and source-cited AI Q&A.'
                : `${totalDocs} document${totalDocs === 1 ? '' : 's'} indexed in your private archive · Search directly or start a cited AI thread.`}
            </p>
          </div>
          {!isBrandNewEmpty && (
            <div className="flex items-center gap-2 text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
              <CheckCircle2 className="h-3.5 w-3.5 text-[#15803D] dark:text-[#5CD693]" strokeWidth={1.75} />
              <span>{processedDocs} ready</span>
              {pendingDocs > 0 && <span>· {pendingDocs} processing</span>}
            </div>
          )}
        </div>

        {/* Unified Entry Bar */}
        <form onSubmit={handleEntrySubmit} className="mt-6 space-y-2.5">
          <div className="inline-flex rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] p-1 border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
            <button
              type="button"
              onClick={() => setEntryMode('search')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors duration-150 cursor-pointer ${
                entryMode === 'search'
                  ? 'bg-[#FDFBF7] text-[#1F1B16] shadow-xs dark:bg-[#161D27] dark:text-[#E8EDF4]'
                  : 'text-[#5E554A] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4]'
              }`}
            >
              <Search className="h-3.5 w-3.5" strokeWidth={1.6} />
              Search archive
            </button>
            <button
              type="button"
              onClick={() => setEntryMode('ai')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors duration-150 cursor-pointer ${
                entryMode === 'ai'
                  ? 'bg-[#FDFBF7] text-[#1F1B16] shadow-xs dark:bg-[#161D27] dark:text-[#E8EDF4]'
                  : 'text-[#5E554A] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" strokeWidth={1.6} />
              Ask AI
            </button>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-[#7B7266] dark:text-[#7D8A9C]">
                {entryMode === 'ai' ? (
                  <Sparkles className="h-4 w-4 text-[#1E40AF] dark:text-[#7FA4F0]" strokeWidth={1.5} />
                ) : (
                  <Search className="h-4 w-4" strokeWidth={1.5} />
                )}
              </div>
              <input
                type="text"
                value={entryInput}
                onChange={(e) => setEntryInput(e.target.value)}
                aria-label={entryMode === 'ai' ? 'Ask AI across your documents' : 'Search archive'}
                placeholder={
                  entryMode === 'ai'
                    ? 'Ask a question across your uploaded documents...'
                    : 'Search exact codes, keywords, Hindi/English OCR text, or concepts...'
                }
                className="block w-full rounded-xl border border-[#1F1B16]/15 bg-[#F7F4EE]/70 dark:border-[#E6EBF2]/15 dark:bg-[#0F141B] pl-10 pr-4 h-11 text-sm text-[#1F1B16] dark:text-[#E8EDF4] placeholder-[#7B7266] dark:placeholder-[#7D8A9C] focus:outline-none focus:border-[#1E40AF] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:border-[#6B93EA] dark:focus:ring-[#6B93EA]/20 transition-[border-color,box-shadow] duration-150"
              />
            </div>
            <Button
              type="submit"
              size="lg"
              disabled={!entryInput.trim()}
              rightIcon={<ArrowRight className="h-4 w-4" strokeWidth={1.6} />}
            >
              {entryMode === 'ai' ? 'Ask AI' : 'Search'}
            </Button>
          </div>
        </form>
      </section>

      {/* Quick Actions */}
      <section>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {quickActions.map((action) => (
            <button
              key={action.path}
              type="button"
              onClick={() => navigate(action.path)}
              className="group bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 p-4 text-left hover:border-[#1E40AF]/35 dark:hover:border-[#7FA4F0]/40 dark:hover:bg-[#1C2533]/80 transition-[border-color,background-color] duration-150 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)] cursor-pointer"
            >
              <div className="flex items-center justify-between mb-2.5">
                <div className="h-8 w-8 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center text-[#1F1B16] dark:text-[#E8EDF4] group-hover:bg-[#EEF2FA] group-hover:text-[#1E40AF] dark:group-hover:bg-[#1E2E4A] dark:group-hover:text-[#7FA4F0] transition-colors duration-150">
                  <action.icon className="h-4 w-4" strokeWidth={1.6} />
                </div>
                <ArrowRight
                  className="h-3.5 w-3.5 text-[#7B7266] dark:text-[#7D8A9C] group-hover:text-[#1E40AF] dark:group-hover:text-[#7FA4F0] group-hover:translate-x-0.5 transition-[color,transform] duration-150"
                  strokeWidth={1.6}
                />
              </div>
              <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] group-hover:text-[#1E40AF] dark:group-hover:text-[#7FA4F0] transition-colors duration-150">
                {action.title}
              </p>
              <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] mt-0.5 leading-relaxed">
                {action.desc}
              </p>
            </button>
          ))}
        </div>
      </section>

      {/* Starter Empty State for Brand-New Workspaces OR Workspace Columns */}
      {isBrandNewEmpty ? (
        <section>
          <EmptyState
            icon={<UploadCloud className="h-5 w-5" strokeWidth={1.5} />}
            title="Your workspace is ready for your first document"
            description="Upload a PDF, DOCX, TXT, or scanned image. DocuWise automatically extracts text, runs Hindi-English OCR when needed, and indexes pages for hybrid search and cited AI Q&A."
            action={
              <div className="flex flex-wrap items-center justify-center gap-3">
                <Button
                  type="button"
                  onClick={() => navigate('/upload')}
                  leftIcon={<UploadCloud className="h-4 w-4" strokeWidth={1.5} />}
                >
                  Upload your first document
                </Button>
                <Button type="button" variant="outline" onClick={() => navigate('/dashboard')}>
                  View Archive Overview
                </Button>
              </div>
            }
          />
        </section>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Recent Documents (up to 5) */}
          <Card className="lg:col-span-7 p-0" noPadding>
            <div className="px-5 py-3.5 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Recent Documents</h3>
                {recentDocs.length > 0 && (
                  <span className="font-mono text-[11px] text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                    ({recentDocs.length})
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => navigate('/documents')}
                className="text-xs font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5] transition-colors duration-150 cursor-pointer"
              >
                Browse all
              </button>
            </div>

            {docsError ? (
              <div className="p-6 flex items-center justify-between gap-4 text-sm text-[#5E554A] dark:text-[#A5B1C2]">
                <span className="inline-flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 text-[#B91C1C] dark:text-[#F88B8B]" strokeWidth={1.5} />
                  Could not load recent documents.
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fetchWorkspaceData({ silent: false })}
                  leftIcon={<RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />}
                >
                  Retry
                </Button>
              </div>
            ) : recentDocs.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<FileText className="h-5 w-5" strokeWidth={1.5} />}
                  title="No documents uploaded yet"
                  description="Add PDF, DOCX, TXT, or scanned files to start building your searchable archive."
                  action={
                    <Button type="button" variant="outline" size="sm" onClick={() => navigate('/upload')}>
                      Upload document
                    </Button>
                  }
                />
              </div>
            ) : (
              <div className="divide-y divide-[#1F1B16]/8 dark:divide-[#E6EBF2]/10">
                {recentDocs.map((doc) => {
                  const TypeIcon = FILE_TYPE_ICONS[doc.fileType?.toLowerCase()] || FileText;
                  return (
                    <button
                      key={doc._id}
                      type="button"
                      onClick={() => navigate(`/documents/${doc._id}`)}
                      className="w-full flex items-center justify-between gap-3 px-5 py-3.5 hover:bg-[#EFE9DF]/45 dark:hover:bg-[#1C2533]/70 text-left transition-colors duration-150 cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="h-8 w-8 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center text-[#5E554A] dark:text-[#A5B1C2] flex-shrink-0">
                          <TypeIcon className="h-4 w-4" strokeWidth={1.5} />
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">
                            {doc.title || doc.originalFilename}
                          </p>
                          <p className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] flex flex-wrap items-center gap-1.5 mt-0.5 tabular-nums">
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3 w-3" strokeWidth={1.5} />
                              {formatCompactDate(doc.createdAt)}
                            </span>
                            {doc.fileType && <span>· {doc.fileType.toUpperCase()}</span>}
                            {typeof doc.fileSize === 'number' && <span>· {formatFileSize(doc.fileSize)}</span>}
                            {doc.pageCount > 0 && <span>· {doc.pageCount}p</span>}
                            {doc.isOcrProcessed && (
                              <span className="text-[#1E40AF] dark:text-[#7FA4F0]">· OCR</span>
                            )}
                          </p>
                        </div>
                      </div>
                      <StatusBadge status={doc.status} />
                    </button>
                  );
                })}
              </div>
            )}
          </Card>

          {/* Right Column: Recent AI Conversations + Compact Processing Activity */}
          <div className="lg:col-span-5 space-y-6">
            {/* Recent AI Conversations */}
            <Card className="p-0" noPadding>
              <div className="px-5 py-3.5 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex items-center justify-between">
                <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                  Recent AI Conversations
                </h3>
                <button
                  type="button"
                  onClick={() => navigate('/chat')}
                  className="text-xs font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5] transition-colors duration-150 cursor-pointer"
                >
                  Open AI Chat
                </button>
              </div>

              {sessionsError ? (
                <div className="p-5 flex items-center justify-between gap-3 text-xs text-[#5E554A] dark:text-[#A5B1C2]">
                  <span className="inline-flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 text-[#B91C1C] dark:text-[#F88B8B]" strokeWidth={1.5} />
                    Could not load conversations.
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => fetchWorkspaceData({ silent: false })}
                  >
                    Retry
                  </Button>
                </div>
              ) : sessions.length === 0 ? (
                <div className="p-5 text-center">
                  <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">
                    No AI conversations yet. Ask a question above or open AI Chat to start a cited thread.
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    onClick={() => navigate('/chat')}
                  >
                    Start AI Chat
                  </Button>
                </div>
              ) : (
                <div className="divide-y divide-[#1F1B16]/8 dark:divide-[#E6EBF2]/10">
                  {sessions.map((session) => (
                    <button
                      key={session._id}
                      type="button"
                      onClick={() => navigate(`/chat?session=${encodeURIComponent(session._id)}`)}
                      className="w-full flex items-center justify-between gap-3 px-5 py-3 hover:bg-[#EFE9DF]/45 dark:hover:bg-[#1C2533]/70 text-left transition-colors duration-150 cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="h-8 w-8 rounded-lg bg-[#EEF2FA] dark:bg-[#1E2E4A] text-[#1E40AF] dark:text-[#7FA4F0] flex items-center justify-center flex-shrink-0">
                          <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.6} />
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">
                            {session.title || 'New Chat'}
                          </p>
                          <p className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] mt-0.5 tabular-nums">
                            {session.messageCount || 0} message{session.messageCount === 1 ? '' : 's'}
                            {(session.lastMessageAt || session.updatedAt) &&
                              ` · ${formatCompactDate(session.lastMessageAt || session.updatedAt)}`}
                          </p>
                        </div>
                      </div>
                      <ArrowRight className="h-3.5 w-3.5 text-[#7B7266] dark:text-[#7D8A9C] flex-shrink-0" strokeWidth={1.5} />
                    </button>
                  ))}
                </div>
              )}
            </Card>

            {/* Compact Processing Activity */}
            <Card className="p-0" noPadding>
              <div className="px-5 py-3.5 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex items-center justify-between">
                <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                  Processing Activity
                </h3>
                <button
                  type="button"
                  onClick={() => navigate('/dashboard')}
                  className="text-xs font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5] transition-colors duration-150 cursor-pointer"
                >
                  Overview
                </button>
              </div>

              {statsError ? (
                <div className="p-5 flex items-center justify-between gap-3 text-xs text-[#5E554A] dark:text-[#A5B1C2]">
                  <span>Processing stats unavailable.</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => fetchWorkspaceData({ silent: false })}
                  >
                    Retry
                  </Button>
                </div>
              ) : (
                <div className="p-5 space-y-3.5">
                  <div className="flex items-baseline justify-between">
                    <span className="text-xs text-[#5E554A] dark:text-[#A5B1C2]">
                      Indexed for search &amp; Q&amp;A
                    </span>
                    <span className="text-sm font-mono font-medium text-[#1F1B16] dark:text-[#E8EDF4] tabular-nums">
                      {processedDocs} / {totalDocs} ({processedPct}%)
                    </span>
                  </div>

                  <div className="h-2 bg-[#EFE9DF] dark:bg-[#1C2533] rounded-sm overflow-hidden flex">
                    {totalDocs > 0 && (
                      <>
                        <div
                          className="h-full bg-[#1E40AF] dark:bg-[#3B63B8]"
                          style={{ width: `${Math.round((processedDocs / totalDocs) * 100)}%` }}
                        />
                        <div
                          className="h-full bg-[#D97706] dark:bg-[#F59E0B]"
                          style={{ width: `${Math.round((pendingDocs / totalDocs) * 100)}%` }}
                        />
                        <div
                          className="h-full bg-[#DC2626] dark:bg-[#F87171]"
                          style={{ width: `${Math.round((failedDocs / totalDocs) * 100)}%` }}
                        />
                      </>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-1 text-xs">
                    <div className="rounded-lg bg-[#F7F4EE] dark:bg-[#121821] px-3 py-2 border border-[#1F1B16]/8 dark:border-[#E6EBF2]/8">
                      <p className="text-[#7B7266] dark:text-[#7D8A9C]">Ready</p>
                      <p className="font-mono font-medium text-[#1F1B16] dark:text-[#E8EDF4] mt-0.5 tabular-nums">
                        {processedDocs}
                      </p>
                    </div>
                    <div className="rounded-lg bg-[#F7F4EE] dark:bg-[#121821] px-3 py-2 border border-[#1F1B16]/8 dark:border-[#E6EBF2]/8">
                      <p className="text-[#7B7266] dark:text-[#7D8A9C]">In queue</p>
                      <p className="font-mono font-medium text-[#1F1B16] dark:text-[#E8EDF4] mt-0.5 tabular-nums">
                        {pendingDocs}
                      </p>
                    </div>
                    <div className="rounded-lg bg-[#F7F4EE] dark:bg-[#121821] px-3 py-2 border border-[#1F1B16]/8 dark:border-[#E6EBF2]/8">
                      <p className="text-[#7B7266] dark:text-[#7D8A9C]">Failed</p>
                      <p
                        className={`font-mono font-medium mt-0.5 tabular-nums ${
                          failedDocs > 0
                            ? 'text-[#B91C1C] dark:text-[#F88B8B]'
                            : 'text-[#1F1B16] dark:text-[#E8EDF4]'
                        }`}
                      >
                        {failedDocs}
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
};

export default HomePage;
