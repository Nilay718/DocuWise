import React, { useState, useEffect, useCallback } from 'react';
import {
  FileText, Plus, Upload, Search, MessageSquare, ArrowRight, Clock,
  HardDrive, FolderOpen, AlertCircle, RotateCcw, File,
} from 'lucide-react';
import { Navigate, useNavigate } from 'react-router-dom';
import { getDocumentStats, getDocuments } from '../api/documentApi';
import { formatFileSize, getFileIconComponent } from '../utils/fileFormatUtils';
import { useAuth } from '../context/AuthContext';
import Card from '../components/common/Card';
import EmptyState from '../components/common/EmptyState';
import Button from '../components/common/Button';
import LoadingSpinner from '../components/common/LoadingSpinner';
import StatusBadge from '../components/common/StatusBadge';
import { needsOnboarding } from '../utils/onboarding';

const DashboardPage = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const shouldOnboard = needsOnboarding(user);
  const [stats, setStats] = useState(null);
  const [recentDocs, setRecentDocs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [statsRes, docsRes] = await Promise.allSettled([
        getDocumentStats(),
        getDocuments({ limit: 5, sort: '-createdAt' }),
      ]);
      if (statsRes.status === 'fulfilled') {
        setStats(statsRes.value.data?.data || {});
      }
      if (docsRes.status === 'fulfilled') {
        setRecentDocs(docsRes.value.data?.data || []);
      }
      if (statsRes.status === 'rejected' && docsRes.status === 'rejected') {
        setError('Unable to load workspace overview right now. Please try again.');
      }
    } catch {
      setError('Unable to load workspace overview right now. Please try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (shouldOnboard) return;
    fetchData();
  }, [shouldOnboard, fetchData]);

  if (shouldOnboard) {
    return <Navigate to="/welcome" replace />;
  }

  const totalDocs = stats?.total || 0;
  const processedDocs = stats?.processed || 0;
  const failedDocs = stats?.failed || 0;
  const pendingDocs = stats?.pending || 0;
  const processedPct = totalDocs > 0 ? Math.round((processedDocs / totalDocs) * 100) : 0;

  const storage = stats?.storage || {
    documentCount: totalDocs,
    totalBytes: 0,
    processedBytes: 0,
    pendingBytes: 0,
    failedBytes: 0,
    extractedTextBytes: 0,
    byFileType: [],
  };
  const recentTrend = Array.isArray(stats?.recentTrend) ? stats.recentTrend : [];
  const maxTrendCount = recentTrend.reduce((m, d) => Math.max(m, d.count || 0), 0);
  const uploadsLast14Days = recentTrend.reduce((sum, d) => sum + (d.count || 0), 0);

  const statCards = [
    {
      label: 'Total documents',
      value: totalDocs,
      meta: totalDocs === 0 ? 'Empty workspace' : `${processedPct}% indexed`,
    },
    {
      label: 'Storage used',
      value: formatFileSize(storage.totalBytes),
      meta: `Across ${storage.documentCount ?? totalDocs} uploaded file${(storage.documentCount ?? totalDocs) !== 1 ? 's' : ''}`,
    },
    {
      label: 'Processed & ready',
      value: processedDocs,
      meta: `${formatFileSize(storage.processedBytes)} ready`,
    },
    {
      label: 'Queue & failures',
      value: pendingDocs + failedDocs,
      meta: failedDocs > 0
        ? `${failedDocs} failed · ${pendingDocs} pending`
        : (pendingDocs > 0 ? `${pendingDocs} in queue` : 'All clear'),
      isAlert: failedDocs > 0,
    },
  ];

  const quickActions = [
    {
      title: 'Upload documents',
      desc: 'Add PDF, DOCX, XLSX, PPTX, MD, CSV, TXT, or images',
      icon: Upload,
      path: '/upload',
    },
    {
      title: 'Open documents',
      desc: 'Organize folders, tags, bulk actions, and previews',
      icon: FolderOpen,
      path: '/documents',
    },
    {
      title: 'Search & QA',
      desc: 'Run hybrid search, or press Ctrl+K anywhere',
      icon: Search,
      path: '/search',
    },
    {
      title: 'AI Chat',
      desc: 'Ask questions and verify exact source citations',
      icon: MessageSquare,
      path: '/chat',
    },
  ];

  const formatDate = (d) => {
    if (!d) return '';
    return new Date(d).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <LoadingSpinner />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Workspace overview</h2>
          <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-1">
            Real-time document counts, file storage usage, and recent activity
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <Button
            variant="outline"
            onClick={() => navigate('/documents')}
            leftIcon={<FolderOpen className="h-4 w-4" strokeWidth={1.5} />}
          >
            Open documents
          </Button>
          <Button
            onClick={() => navigate('/upload')}
            leftIcon={<Plus className="h-4 w-4" strokeWidth={1.5} />}
          >
            Upload document
          </Button>
        </div>
      </div>

      {/* Error State */}
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-[#B91C1C]/25 bg-[#FEF2F2] dark:bg-[#2C1619] dark:border-[#F87171]/30 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 text-sm text-[#7F1D1D] dark:text-[#FCA5A5]">
            <AlertCircle className="h-4 w-4 flex-shrink-0" strokeWidth={1.5} />
            <span>{error}</span>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={fetchData}>
            <RotateCcw className="h-3.5 w-3.5 mr-1.5" strokeWidth={1.5} /> Retry
          </Button>
        </div>
      )}

      {/* Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {statCards.map((stat) => (
          <div
            key={stat.label}
            className="bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 p-5 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)]"
          >
            <p className="text-[13px] text-[#5E554A] dark:text-[#A5B1C2]">{stat.label}</p>
            <p
              className={`text-[28px] leading-none font-medium font-mono tabular-nums mt-3 ${
                stat.isAlert ? 'text-[#B91C1C] dark:text-[#F88B8B]' : 'text-[#1F1B16] dark:text-[#E8EDF4]'
              }`}
            >
              {stat.value}
            </p>
            <p className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] mt-2 tabular-nums">{stat.meta}</p>
          </div>
        ))}
      </div>

      {/* Quick Actions */}
      <div>
        <h3 className="text-sm font-medium text-[#5E554A] dark:text-[#A5B1C2] mb-3">Quick actions</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {quickActions.map((action) => (
            <button
              key={action.path}
              onClick={() => navigate(action.path)}
              className="group bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 p-4 text-left hover:border-[#1E40AF]/35 dark:hover:border-[#7FA4F0]/40 dark:hover:bg-[#1C2533]/80 transition-[border-color,background-color] duration-150 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)] cursor-pointer"
            >
              <div className="flex items-center justify-between mb-2.5">
                <div className="h-8 w-8 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center text-[#1F1B16] dark:text-[#E8EDF4] group-hover:bg-[#EEF2FA] group-hover:text-[#1E40AF] dark:group-hover:bg-[#1E2E4A] dark:group-hover:text-[#7FA4F0] transition-colors duration-150">
                  <action.icon className="h-4 w-4" strokeWidth={1.5} />
                </div>
                <ArrowRight
                  className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C] group-hover:text-[#1E40AF] dark:group-hover:text-[#7FA4F0] group-hover:translate-x-0.5 transition-[color,transform] duration-150"
                  strokeWidth={1.5}
                />
              </div>
              <h4 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] group-hover:text-[#1E40AF] dark:group-hover:text-[#7FA4F0] transition-colors duration-150">
                {action.title}
              </h4>
              <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] mt-1 leading-relaxed">{action.desc}</p>
            </button>
          ))}
        </div>
      </div>

      {/* Storage Breakdown & 14-Day Upload Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-6 p-0" noPadding>
          <div className="px-5 py-3.5 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <HardDrive className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} />
              <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Storage by file type</h3>
            </div>
            <span className="text-xs font-mono text-[#5E554A] dark:text-[#A5B1C2] tabular-nums">
              {formatFileSize(storage.totalBytes)} total
            </span>
          </div>
          <div className="p-5">
            {(!storage.byFileType || storage.byFileType.length === 0) ? (
              <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C] py-4 text-center">
                No stored files in this workspace yet.
              </p>
            ) : (
              <div className="space-y-3">
                {storage.byFileType.map((item) => {
                  const pct = storage.totalBytes > 0
                    ? Math.max(4, Math.round((item.totalBytes / storage.totalBytes) * 100))
                    : 0;
                  return (
                    <div key={item.fileType} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-mono font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                          {String(item.fileType).toUpperCase()}
                          <span className="ml-2 font-sans font-normal text-[#7B7266] dark:text-[#7D8A9C]">
                            {item.count} file{item.count !== 1 ? 's' : ''}
                          </span>
                        </span>
                        <span className="font-mono text-[#5E554A] dark:text-[#A5B1C2] tabular-nums">
                          {formatFileSize(item.totalBytes)}
                        </span>
                      </div>
                      <div className="h-1.5 bg-[#EFE9DF] dark:bg-[#1C2533] rounded-sm overflow-hidden">
                        <div
                          className="h-full bg-[#1E40AF] dark:bg-[#6B93EA] rounded-sm"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
                <div className="pt-3 mt-2 border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex items-center justify-between text-xs text-[#7B7266] dark:text-[#7D8A9C]">
                  <span>Extracted text index footprint</span>
                  <span className="font-mono tabular-nums">{formatFileSize(storage.extractedTextBytes)}</span>
                </div>
              </div>
            )}
          </div>
        </Card>

        <Card className="lg:col-span-6 p-0" noPadding>
          <div className="px-5 py-3.5 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex items-center justify-between">
            <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">14-day upload activity</h3>
            <span className="text-xs font-mono text-[#5E554A] dark:text-[#A5B1C2] tabular-nums">
              {uploadsLast14Days} upload{uploadsLast14Days !== 1 ? 's' : ''}
            </span>
          </div>
          <div className="p-5">
            {recentTrend.length === 0 || uploadsLast14Days === 0 ? (
              <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C] py-10 text-center">
                No uploads recorded in the past 14 days.
              </p>
            ) : (
              <div className="space-y-2">
                <div className="h-28 flex items-end gap-1.5 pt-2">
                  {recentTrend.map((day) => {
                    const hPct = maxTrendCount > 0 && day.count > 0
                      ? Math.max(12, Math.round((day.count / maxTrendCount) * 100))
                      : 4;
                    return (
                      <div
                        key={day.date}
                        className="flex-1 h-full flex flex-col justify-end group"
                        title={`${day.date}: ${day.count} file${day.count !== 1 ? 's' : ''} (${formatFileSize(day.totalBytes)})`}
                      >
                        <div
                          className={`w-full rounded-t-sm transition-colors ${
                            day.count > 0
                              ? 'bg-[#1E40AF] group-hover:bg-[#1D3A9E] dark:bg-[#3B63B8] dark:group-hover:bg-[#6B93EA]'
                              : 'bg-[#EFE9DF] dark:bg-[#1C2533]'
                          }`}
                          style={{ height: `${hPct}%` }}
                        />
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono text-[#7B7266] dark:text-[#7D8A9C]">
                  <span>{recentTrend[0]?.date?.slice(5)}</span>
                  <span>{recentTrend[recentTrend.length - 1]?.date?.slice(5)}</span>
                </div>
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* Recent Uploads & Processing Status Overview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-7 p-0" noPadding>
          <div className="px-5 py-3.5 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex items-center justify-between">
            <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Recent uploads</h3>
            {recentDocs.length > 0 && (
              <button
                onClick={() => navigate('/documents')}
                className="text-xs font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5] transition-colors duration-150"
              >
                View all
              </button>
            )}
          </div>
          {recentDocs.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={<FileText className="h-5 w-5" strokeWidth={1.5} />}
                title="No documents yet"
                description="Upload your first document to index it for search and cited Q&A."
                action={
                  <Button onClick={() => navigate('/upload')} variant="outline" size="sm">
                    Upload now
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="divide-y divide-[#1F1B16]/8 dark:divide-[#E6EBF2]/10">
              {recentDocs.map((doc) => {
                const Icon = getFileIconComponent(doc.fileType) || File;
                return (
                  <button
                    key={doc._id}
                    onClick={() => navigate(`/documents/${doc._id}`)}
                    className="w-full flex items-center justify-between gap-3 px-5 py-3 hover:bg-[#EFE9DF]/45 dark:hover:bg-[#1C2533]/70 text-left transition-colors duration-150 cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Icon className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C] flex-shrink-0" strokeWidth={1.5} />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">
                          {doc.title || doc.originalFilename}
                        </p>
                        <p className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] flex items-center gap-1.5 mt-0.5 tabular-nums flex-wrap">
                          <Clock className="h-3 w-3" strokeWidth={1.5} />
                          <span>{formatDate(doc.createdAt)}</span>
                          {doc.fileType && <span>· {doc.fileType.toUpperCase()}</span>}
                          <span>· {formatFileSize(doc.fileSize)}</span>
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

        <Card className="lg:col-span-5 p-0" noPadding>
          <div className="px-5 py-3.5 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
            <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Processing overview</h3>
          </div>
          <div className="p-5 space-y-5">
            <div>
              <div className="flex items-baseline justify-between mb-2">
                <span className="text-xs text-[#5E554A] dark:text-[#A5B1C2]">Indexed share</span>
                <span className="text-sm font-mono font-medium text-[#1F1B16] dark:text-[#E8EDF4] tabular-nums">
                  {processedDocs} / {totalDocs} ({processedPct}%)
                </span>
              </div>
              <div className="h-2 bg-[#EFE9DF] dark:bg-[#1C2533] rounded-sm overflow-hidden flex">
                {totalDocs > 0 ? (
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
                ) : (
                  <div className="h-full w-0" />
                )}
              </div>
            </div>

            <div className="border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 pt-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between text-[#5E554A] dark:text-[#A5B1C2]">
                <span className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-sm bg-[#1E40AF] dark:bg-[#3B63B8]" />
                  Processed & vector indexed
                </span>
                <span className="font-mono text-[#1F1B16] dark:text-[#E8EDF4] tabular-nums">{processedDocs}</span>
              </div>
              <div className="flex items-center justify-between text-[#5E554A] dark:text-[#A5B1C2]">
                <span className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-sm bg-[#D97706] dark:bg-[#F59E0B]" />
                  Queued / extracting / indexing
                </span>
                <span className="font-mono text-[#1F1B16] dark:text-[#E8EDF4] tabular-nums">{pendingDocs}</span>
              </div>
              <div className="flex items-center justify-between text-[#5E554A] dark:text-[#A5B1C2]">
                <span className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-sm bg-[#DC2626] dark:bg-[#F87171]" />
                  Failed processing
                </span>
                <span className="font-mono text-[#1F1B16] dark:text-[#E8EDF4] tabular-nums">{failedDocs}</span>
              </div>
            </div>

            <div className="border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 pt-4 text-xs text-[#7B7266] dark:text-[#7D8A9C] leading-relaxed">
              Original uploaded file sizes are measured directly from stored assets; derived text footprints exclude storage quota overhead.
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
};

export default DashboardPage;
