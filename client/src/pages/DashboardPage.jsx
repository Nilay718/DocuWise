import React, { useState, useEffect } from 'react';
import { FileText, Plus, Upload, Search, MessageSquare, ArrowRight, Clock } from 'lucide-react';
import { Navigate, useNavigate } from 'react-router-dom';
import { getDocumentStats, getDocuments } from '../api/documentApi';
import { useAuth } from '../context/AuthContext';
import { needsOnboarding } from '../utils/onboarding';
import Card from '../components/common/Card';
import EmptyState from '../components/common/EmptyState';
import Button from '../components/common/Button';
import LoadingSpinner from '../components/common/LoadingSpinner';
import StatusBadge from '../components/common/StatusBadge';

const DashboardPage = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const shouldOnboard = needsOnboarding(user);
  const [stats, setStats] = useState(null);
  const [recentDocs, setRecentDocs] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (shouldOnboard) return;
    const fetchData = async () => {
      try {
        const [statsRes, docsRes] = await Promise.allSettled([
          getDocumentStats(),
          getDocuments({ limit: 5, sort: '-createdAt' }),
        ]);
        if (statsRes.status === 'fulfilled') setStats(statsRes.value.data?.data);
        if (docsRes.status === 'fulfilled') setRecentDocs(docsRes.value.data?.data || []);
      } catch {
        // Ignore transient fetch errors
      }
      setLoading(false);
    };
    fetchData();
  }, [shouldOnboard]);

  if (shouldOnboard) {
    return <Navigate to="/welcome" replace />;
  }

  const totalDocs = stats?.total || 0;
  const processedDocs = stats?.processed || 0;
  const failedDocs = stats?.failed || 0;
  const pendingDocs = stats?.pending || 0;
  const processedPct = totalDocs > 0 ? Math.round((processedDocs / totalDocs) * 100) : 0;

  const statCards = [
    {
      label: 'Total documents',
      value: totalDocs,
      meta: 'In your archive',
    },
    {
      label: 'Processed',
      value: processedDocs,
      meta: `${processedPct}% indexed`,
    },
    {
      label: 'Pending processing',
      value: pendingDocs,
      meta: pendingDocs > 0 ? 'In pipeline queue' : 'Queue clear',
    },
    {
      label: 'Failed',
      value: failedDocs,
      meta: failedDocs > 0 ? 'Needs reprocessing' : 'No failures',
      isAlert: failedDocs > 0,
    },
  ];

  const quickActions = [
    {
      title: 'Upload documents',
      desc: 'Add PDF, DOCX, TXT, or scanned image files',
      icon: Upload,
      path: '/upload',
    },
    {
      title: 'Search archive',
      desc: 'Query by keyword, meaning, or hybrid score',
      icon: Search,
      path: '/search',
    },
    {
      title: 'AI Chat',
      desc: 'Ask questions and inspect source page citations',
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
          <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Archive overview</h2>
          <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-1">
            Document counts, recent uploads, and index readiness
          </p>
        </div>
        <Button
          onClick={() => navigate('/upload')}
          leftIcon={<Plus className="h-4 w-4" strokeWidth={1.5} />}
        >
          Upload document
        </Button>
      </div>

      {/* Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {statCards.map((stat) => (
          <div
            key={stat.label}
            className="bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 p-5 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)]"
          >
            <p className="text-[13px] text-[#5E554A] dark:text-[#A5B1C2]">{stat.label}</p>
            <p
              className={`text-[30px] leading-none font-medium font-mono tabular-nums mt-3 ${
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
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {quickActions.map((action) => (
            <button
              key={action.path}
              onClick={() => navigate(action.path)}
              className="group bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 p-5 text-left hover:border-[#1E40AF]/35 hover:bg-[#FDFBF7] dark:hover:border-[#7FA4F0]/40 dark:hover:bg-[#1C2533]/80 transition-[border-color,background-color] duration-150 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)] cursor-pointer"
            >
              <div className="flex items-center justify-between mb-3">
                <div className="h-9 w-9 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center text-[#1F1B16] dark:text-[#E8EDF4] group-hover:bg-[#EEF2FA] group-hover:text-[#1E40AF] dark:group-hover:bg-[#1E2E4A] dark:group-hover:text-[#7FA4F0] transition-colors duration-150">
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

      {/* Recent Uploads & Archive Readiness (varied 7/5 layout) */}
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
              {recentDocs.map((doc) => (
                <button
                  key={doc._id}
                  onClick={() => navigate(`/documents/${doc._id}`)}
                  className="w-full flex items-center justify-between gap-3 px-5 py-3 hover:bg-[#EFE9DF]/45 dark:hover:bg-[#1C2533]/70 text-left transition-colors duration-150 cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <FileText className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C] flex-shrink-0" strokeWidth={1.5} />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">
                        {doc.title || doc.originalFilename}
                      </p>
                      <p className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] flex items-center gap-1.5 mt-0.5 tabular-nums">
                        <Clock className="h-3 w-3" strokeWidth={1.5} />
                        <span>{formatDate(doc.createdAt)}</span>
                        {doc.fileType && <span>· {doc.fileType.toUpperCase()}</span>}
                      </p>
                    </div>
                  </div>
                  <StatusBadge status={doc.status} />
                </button>
              ))}
            </div>
          )}
        </Card>

        <Card className="lg:col-span-5 p-0" noPadding>
          <div className="px-5 py-3.5 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
            <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Index readiness</h3>
          </div>
          <div className="p-5 space-y-5">
            <div>
              <div className="flex items-baseline justify-between mb-2">
                <span className="text-xs text-[#5E554A] dark:text-[#A5B1C2]">Searchable corpus share</span>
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
                  Extracting or pending OCR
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
              Every uploaded PDF, DOCX, TXT, or scanned image passes through text extraction, Hindi/English OCR when required, chunking, and hybrid BM25 + vector indexing.
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
};

export default DashboardPage;
