import React, { useState, useEffect } from 'react';
import {
  Bug,
  FileText,
  Lightbulb,
  MessageSquare,
  Plus,
  Clock,
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import Card from '../components/common/Card';
import Button from '../components/common/Button';
import LoadingSpinner from '../components/common/LoadingSpinner';
import FeedbackModal from '../components/feedback/FeedbackModal';
import { getMyFeedback } from '../api/feedbackApi';
import toast from 'react-hot-toast';

const STATUS_CONFIG = {
  open: { label: 'Open', color: 'bg-[#FEF3C7] text-[#B45309] border-[#B45309]/25 dark:bg-[#2A2112] dark:text-[#F5B951] dark:border-[#F59E0B]/25' },
  under_review: { label: 'Under review', color: 'bg-[#EEF2FA] text-[#1E40AF] border-[#1E40AF]/25 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25' },
  resolved: { label: 'Resolved', color: 'bg-[#ECFDF3] text-[#15803D] border-[#15803D]/25 dark:bg-[#132920] dark:text-[#5CD693] dark:border-[#34D399]/25' },
  closed: { label: 'Closed', color: 'bg-[#EFE9DF] text-[#5E554A] border-[#1F1B16]/12 dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/12' },
};

const TYPE_CONFIG = {
  bug: { label: 'Bug report', icon: Bug },
  ocr_issue: { label: 'OCR issue', icon: FileText },
  feature_request: { label: 'Feature request', icon: Lightbulb },
  general: { label: 'General', icon: MessageSquare },
};

const FeedbackPage = () => {
  const [feedbackList, setFeedbackList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  const fetchFeedback = async () => {
    setLoading(true);
    try {
      const params = {
        page,
        limit: 10,
        status: statusFilter !== 'all' ? statusFilter : undefined,
        type: typeFilter !== 'all' ? typeFilter : undefined,
      };
      const res = await getMyFeedback(params);
      const data = res.data?.data || {};
      setFeedbackList(data.feedback || []);
      setTotalPages(data.totalPages || 1);
      setTotalCount(data.total || 0);
    } catch {
      toast.error('Failed to load feedback history');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchFeedback();
  }, [statusFilter, typeFilter, page]);

  const formatDate = (dateString) => {
    if (!dateString) return '';
    return new Date(dateString).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {/* Top Banner */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Feedback & support</h2>
          <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-1">
            Report bugs, OCR extraction issues, or request improvements
          </p>
        </div>
        <Button
          variant="primary"
          onClick={() => setIsModalOpen(true)}
          leftIcon={<Plus className="h-4 w-4" strokeWidth={1.5} />}
        >
          Submit feedback
        </Button>
      </div>

      {/* Filter Tabs */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-medium text-[#7B7266] dark:text-[#7D8A9C] mr-1">Status:</span>
            {['all', 'open', 'under_review', 'resolved', 'closed'].map((st) => (
              <button
                key={st}
                onClick={() => {
                  setStatusFilter(st);
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors duration-150 ${
                  statusFilter === st
                    ? 'bg-[#1E40AF] text-[#FDFBF7] dark:bg-[#3B63B8]'
                    : 'bg-[#EFE9DF]/80 text-[#5E554A] hover:bg-[#EFE9DF] hover:text-[#1F1B16] dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F] dark:hover:text-[#E8EDF4]'
                }`}
              >
                {st === 'all' ? 'All' : STATUS_CONFIG[st]?.label || st}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-[#7B7266] dark:text-[#7D8A9C]">Type:</span>
            <select
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(1);
              }}
              className="h-8 text-xs border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg px-2.5 bg-[#FDFBF7] dark:bg-[#161D27] text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA]"
            >
              <option value="all">All types</option>
              <option value="bug">Bug report</option>
              <option value="ocr_issue">OCR issue</option>
              <option value="feature_request">Feature request</option>
              <option value="general">General</option>
            </select>
            <Button variant="ghost" size="sm" onClick={fetchFeedback} title="Refresh">
              <RefreshCw className="h-4 w-4 text-[#5E554A] dark:text-[#A5B1C2]" strokeWidth={1.5} />
            </Button>
          </div>
        </div>
      </Card>

      {/* Content Area */}
      {loading ? (
        <div className="flex justify-center py-20">
          <LoadingSpinner />
        </div>
      ) : feedbackList.length === 0 ? (
        <Card className="p-10 text-center">
          <div className="mx-auto w-11 h-11 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center text-[#7B7266] dark:text-[#7D8A9C] mb-3">
            <MessageSquare className="h-5 w-5" strokeWidth={1.5} />
          </div>
          <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">No feedback submitted yet</h3>
          <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] max-w-sm mx-auto mt-1 mb-5">
            Share bug reports, OCR findings, or product suggestions.
          </p>
          <Button variant="outline" size="sm" onClick={() => setIsModalOpen(true)}>
            Submit feedback
          </Button>
        </Card>
      ) : (
        <div className="space-y-4">
          {feedbackList.map((item) => {
            const typeInfo = TYPE_CONFIG[item.type] || TYPE_CONFIG.general;
            const statusInfo = STATUS_CONFIG[item.status] || STATUS_CONFIG.open;
            const Icon = typeInfo.icon;
            const hasDocMeta = Boolean(item.metadata?.documentId);

            return (
              <Card key={item._id} className="p-5">
                <div className="flex flex-col sm:flex-row justify-between items-start gap-3 mb-3">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <div className="h-7 w-7 rounded-md bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center text-[#5E554A] dark:text-[#A5B1C2]">
                      <Icon className="h-3.5 w-3.5" strokeWidth={1.5} />
                    </div>
                    <span className="text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2]">{typeInfo.label}</span>
                    <span className="text-[#7B7266] dark:text-[#7D8A9C]">·</span>
                    <span className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] flex items-center gap-1 tabular-nums">
                      <Clock className="h-3 w-3" strokeWidth={1.5} /> {formatDate(item.createdAt)}
                    </span>
                  </div>

                  <span className={`px-2 py-0.5 rounded-md text-xs font-medium border ${statusInfo.color}`}>
                    {statusInfo.label}
                  </span>
                </div>

                <h3 className="text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-1.5">{item.title}</h3>
                <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] whitespace-pre-line leading-relaxed mb-4">
                  {item.description}
                </p>

                {/* Attached Safe Technical Diagnostics */}
                {hasDocMeta && (
                  <div className="mb-3 p-3.5 rounded-lg bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 text-xs text-[#5E554A] dark:text-[#A5B1C2] space-y-2">
                    <div className="flex items-center gap-2 text-[#15803D] dark:text-[#5CD693] font-medium">
                      <ShieldCheck className="h-4 w-4" strokeWidth={1.5} />
                      <span>Document technical diagnostics</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono tabular-nums">
                      {item.metadata.fileType && (
                        <div>
                          <span className="text-[#7B7266] dark:text-[#7D8A9C]">Type: </span>
                          <strong className="text-[#1F1B16] dark:text-[#E8EDF4]">{item.metadata.fileType.toUpperCase()}</strong>
                        </div>
                      )}
                      {item.metadata.pageCount && (
                        <div>
                          <span className="text-[#7B7266] dark:text-[#7D8A9C]">Pages: </span>
                          <strong className="text-[#1F1B16] dark:text-[#E8EDF4]">{item.metadata.pageCount}</strong>
                        </div>
                      )}
                      {item.metadata.ocrStatus && (
                        <div>
                          <span className="text-[#7B7266] dark:text-[#7D8A9C]">OCR: </span>
                          <strong className="text-[#1F1B16] dark:text-[#E8EDF4]">{item.metadata.ocrStatus}</strong>
                        </div>
                      )}
                      {item.metadata.status && (
                        <div>
                          <span className="text-[#7B7266] dark:text-[#7D8A9C]">Status: </span>
                          <strong className="text-[#1F1B16] dark:text-[#E8EDF4]">{item.metadata.status}</strong>
                        </div>
                      )}
                    </div>
                    {item.metadata.processingError && (
                      <p className="text-[#B91C1C] dark:text-[#F88B8B] font-mono pt-1">
                        Error: {item.metadata.processingError}
                      </p>
                    )}
                  </div>
                )}

                {/* Admin Notes */}
                {item.adminNotes && (
                  <div className="p-3.5 rounded-lg bg-[#EEF2FA] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:border-[#7FA4F0]/25 text-xs text-[#1F1B16] dark:text-[#E8EDF4]">
                    <div className="flex items-center gap-1.5 font-medium text-[#1E40AF] dark:text-[#7FA4F0] mb-1">
                      <CheckCircle2 className="h-4 w-4" strokeWidth={1.5} />
                      <span>Resolution notes</span>
                    </div>
                    <p className="whitespace-pre-line leading-relaxed text-[#5E554A] dark:text-[#A5B1C2]">{item.adminNotes}</p>
                  </div>
                )}
              </Card>
            );
          })}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between pt-2">
              <span className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                Page {page} of {totalPages} ({totalCount} total)
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page <= 1}
                  onClick={() => setPage(p => Math.max(1, p - 1))}
                >
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page >= totalPages}
                  onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      <FeedbackModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={() => {
          fetchFeedback();
        }}
      />
    </div>
  );
};

export default FeedbackPage;
