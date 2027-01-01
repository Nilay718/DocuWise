import React, { useState, useEffect } from 'react';
import { Server, Cpu } from 'lucide-react';
import { getStats } from '../api/adminApi';
import Card from '../components/common/Card';
import LoadingSpinner from '../components/common/LoadingSpinner';
import api from '../api/axiosClient';

const AdminDashboardPage = () => {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [statsError, setStatsError] = useState('');
  const [health, setHealth] = useState({ backend: 'checking', ai: 'checking' });

  const fetchData = async () => {
    setLoading(true);
    setStatsError('');
    try {
      const res = await getStats();
      setStats(res.data?.data || res.data || {});
    } catch (err) {
      setStats(null);
      setStatsError(err?.response?.data?.message || 'Failed to load admin system statistics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();

    const checkHealth = async () => {
      try {
        const res = await api.get('/health');
        const aiStatus = res.data?.data?.aiService?.status || res.data?.aiService?.status;
        const isAiHealthy = aiStatus === 'ok' || aiStatus === 'connected';
        setHealth({
          backend: 'healthy',
          ai: isAiHealthy ? 'healthy' : aiStatus === 'unavailable' ? 'unhealthy' : 'degraded',
        });
      } catch {
        setHealth({ backend: 'unhealthy', ai: 'unhealthy' });
      }
    };
    checkHealth();
  }, []);

  const totalDocs = stats?.totalDocuments || 0;
  const attentionCount = (stats?.failedDocuments || 0) + (stats?.pendingDocuments || 0);

  const statCards = [
    {
      label: 'Total users',
      value: stats?.totalUsers || 0,
      meta: 'Registered accounts',
    },
    {
      label: 'Total documents',
      value: totalDocs,
      meta: 'Across all vaults',
    },
    {
      label: 'Processed',
      value: stats?.processedDocuments || 0,
      meta: totalDocs > 0 ? `${Math.round(((stats?.processedDocuments || 0) / totalDocs) * 100)}% indexed` : '0% indexed',
    },
    {
      label: 'Failed / pending',
      value: attentionCount,
      meta: attentionCount > 0 ? `${stats?.failedDocuments || 0} failed · ${stats?.pendingDocuments || 0} pending` : 'All clear',
      isAlert: (stats?.failedDocuments || 0) > 0,
    },
  ];

  const healthStatus = (status) => {
    const styles = {
      healthy: {
        badge: 'bg-[#ECFDF3] text-[#15803D] border-[#15803D]/20 dark:bg-[#132920] dark:text-[#5CD693] dark:border-[#34D399]/25',
        dot: 'bg-[#16A34A] dark:bg-[#34D399]',
        label: 'Healthy',
      },
      degraded: {
        badge: 'bg-[#FEF3C7] text-[#B45309] border-[#B45309]/25 dark:bg-[#2A2112] dark:text-[#F5B951] dark:border-[#F59E0B]/25',
        dot: 'bg-[#D97706] dark:bg-[#F59E0B]',
        label: 'Degraded',
      },
      unhealthy: {
        badge: 'bg-[#FEF2F2] text-[#B91C1C] border-[#B91C1C]/20 dark:bg-[#2C1619] dark:text-[#F88B8B] dark:border-[#F87171]/25',
        dot: 'bg-[#DC2626] dark:bg-[#F87171]',
        label: 'Unhealthy',
      },
      checking: {
        badge: 'bg-[#EFE9DF] text-[#5E554A] border-[#1F1B16]/10 dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/12',
        dot: 'bg-[#7B7266] dark:bg-[#7D8A9C]',
        label: 'Checking',
      },
    };
    const info = styles[status] || styles.checking;
    return (
      <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border text-xs font-medium ${info.badge}`}>
        <span className={`w-1.5 h-1.5 rounded-full ${info.dot}`} />
        {info.label}
      </span>
    );
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <LoadingSpinner />
      </div>
    );
  }

  const byType = stats?.byFileType || {};
  const pdfCount = byType.pdf || 0;
  const docxCount = byType.docx || 0;
  const xlsxCount = byType.xlsx || 0;
  const pptxCount = byType.pptx || 0;
  const mdCount = byType.md || 0;
  const csvCount = byType.csv || 0;
  const txtCount = byType.txt || 0;
  const imageCount = (byType.jpg || 0) + (byType.jpeg || 0) + (byType.png || 0);
  const knownSum = pdfCount + docxCount + xlsxCount + pptxCount + mdCount + csvCount + txtCount + imageCount;
  const otherCount = Math.max(0, totalDocs - knownSum);

  const fileBreakdown = [
    { label: 'PDF', count: pdfCount, color: 'bg-[#1E40AF] dark:bg-[#3B63B8]' },
    { label: 'DOCX', count: docxCount, color: 'bg-[#5E554A] dark:bg-[#7D8A9C]' },
    { label: 'XLSX', count: xlsxCount, color: 'bg-[#15803D] dark:bg-[#34D399]' },
    { label: 'PPTX', count: pptxCount, color: 'bg-[#B45309] dark:bg-[#F59E0B]' },
    { label: 'MD', count: mdCount, color: 'bg-[#7C3AED] dark:bg-[#A78BFA]' },
    { label: 'CSV', count: csvCount, color: 'bg-[#0F766E] dark:bg-[#2DD4BF]' },
    { label: 'TXT', count: txtCount, color: 'bg-[#9C9386] dark:bg-[#4B586E]' },
    { label: 'Images', count: imageCount, color: 'bg-[#D97706] dark:bg-[#FBBF24]' },
    ...(otherCount > 0 ? [{ label: 'Other', count: otherCount, color: 'bg-[#64748B] dark:bg-[#94A3B8]' }] : []),
  ];
  const breakdownDenom = Math.max(totalDocs, knownSum, 1);
  const maxCategoryCount =
    stats?.categories && stats.categories.length > 0
      ? Math.max(...stats.categories.map((c) => c.count || 0), 1)
      : 1;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Administration</h2>
        <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-1">
          System overview, corpus composition, and service health
        </p>
      </div>

      {statsError && (
        <div
          role="alert"
          className="rounded-xl border border-[#B91C1C]/25 dark:border-[#F87171]/25 bg-[#FEF2F2] dark:bg-[#2C1619] px-4 py-3 flex flex-wrap items-center justify-between gap-3"
        >
          <p className="text-sm text-[#991B1B] dark:text-[#FCA5A5]">{statsError}</p>
          <button
            type="button"
            onClick={fetchData}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#FDFBF7] dark:bg-[#161D27] border border-[#B91C1C]/25 dark:border-[#F87171]/30 text-[#B91C1C] dark:text-[#FCA5A5] hover:bg-[#FEE2E2] dark:hover:bg-[#3A1B20]"
          >
            Retry
          </button>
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

      {/* Varied 7/5 Grid: Document Breakdown + System Health */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-7 p-0" noPadding>
          <div className="px-5 py-3.5 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex items-center justify-between">
            <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Document composition</h3>
            <span className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">{totalDocs} total</span>
          </div>
          <div className="p-5 space-y-5">
            {/* Single Stacked Share Bar */}
            <div className="h-3 bg-[#EFE9DF] dark:bg-[#1C2533] rounded-sm overflow-hidden flex">
              {totalDocs > 0 &&
                fileBreakdown.map((item) => {
                  const pct = (item.count / breakdownDenom) * 100;
                  if (pct <= 0) return null;
                  return (
                    <div
                      key={item.label}
                      className={`h-full ${item.color}`}
                      style={{ width: `${pct}%` }}
                      title={`${item.label}: ${item.count}`}
                    />
                  );
                })}
            </div>

            <div className="divide-y divide-[#1F1B16]/8 dark:divide-[#E6EBF2]/10">
              {fileBreakdown.map((item) => {
                const pct = totalDocs > 0 ? Math.round((item.count / breakdownDenom) * 100) : 0;
                return (
                  <div key={item.label} className="py-2.5 flex items-center justify-between text-sm">
                    <div className="flex items-center gap-2.5">
                      <span className={`h-2.5 w-2.5 rounded-sm ${item.color}`} />
                      <span className="text-[#1F1B16] dark:text-[#E8EDF4]">{item.label}</span>
                    </div>
                    <div className="flex items-center gap-4 font-mono text-xs tabular-nums">
                      <span className="text-[#1F1B16] dark:text-[#E8EDF4]">{item.count}</span>
                      <span className="text-[#7B7266] dark:text-[#7D8A9C] w-10 text-right">{pct}%</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </Card>

        <Card className="lg:col-span-5 p-0" noPadding>
          <div className="px-5 py-3.5 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
            <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Service health</h3>
          </div>
          <div className="p-5 space-y-3">
            <div className="flex items-center justify-between p-3.5 bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 rounded-lg">
              <div className="flex items-center gap-3">
                <Server className="h-4 w-4 text-[#5E554A] dark:text-[#A5B1C2]" strokeWidth={1.5} />
                <div>
                  <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Backend API</p>
                  <p className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C]">Node.js / Express</p>
                </div>
              </div>
              {healthStatus(health.backend)}
            </div>
            <div className="flex items-center justify-between p-3.5 bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 rounded-lg">
              <div className="flex items-center gap-3">
                <Cpu className="h-4 w-4 text-[#5E554A] dark:text-[#A5B1C2]" strokeWidth={1.5} />
                <div>
                  <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">AI Service</p>
                  <p className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C]">Python / FastAPI</p>
                </div>
              </div>
              {healthStatus(health.ai)}
            </div>
          </div>
        </Card>
      </div>

      {/* Classification Distribution */}
      {stats?.categories && stats.categories.length > 0 && (
        <Card className="p-0" noPadding>
          <div className="px-5 py-3.5 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
            <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Classification distribution</h3>
          </div>
          <div className="p-5 space-y-3">
            {stats.categories.map((cat, i) => {
              const barPct = Math.round(((cat.count || 0) / maxCategoryCount) * 100);
              return (
                <div key={i} className="grid grid-cols-12 items-center gap-3 text-sm">
                  <span className="col-span-4 sm:col-span-3 text-[#1F1B16] dark:text-[#E8EDF4] truncate">
                    {cat.name || cat._id}
                  </span>
                  <div className="col-span-6 sm:col-span-8 h-2 bg-[#EFE9DF] dark:bg-[#1C2533] rounded-sm overflow-hidden">
                    <div
                      className="h-full bg-[#1E40AF] dark:bg-[#3B63B8]"
                      style={{ width: `${barPct}%` }}
                    />
                  </div>
                  <span className="col-span-2 sm:col-span-1 text-right font-mono text-xs text-[#5E554A] dark:text-[#A5B1C2] tabular-nums">
                    {cat.count}
                  </span>
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </div>
  );
};

export default AdminDashboardPage;
