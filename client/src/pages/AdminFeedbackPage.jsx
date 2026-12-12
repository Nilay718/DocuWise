import React, { useState, useEffect } from 'react';
import {
  Inbox,
  Bug,
  FileText,
  Lightbulb,
  MessageSquare,
  Search,
  ShieldCheck,
  Edit3,
  Save,
  RefreshCw,
  Loader2,
} from 'lucide-react';
import Card from '../components/common/Card';
import Button from '../components/common/Button';
import LoadingSpinner from '../components/common/LoadingSpinner';
import Modal from '../components/common/Modal';
import { getAdminFeedback, updateAdminFeedback } from '../api/feedbackApi';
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

const AdminFeedbackPage = () => {
  const [feedbackList, setFeedbackList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [statusCounts, setStatusCounts] = useState({ open: 0, under_review: 0, resolved: 0, closed: 0 });

  const [selectedTicket, setSelectedTicket] = useState(null);
  const [triageStatus, setTriageStatus] = useState('');
  const [triageNotes, setTriageNotes] = useState('');
  const [triageDuplicateOf, setTriageDuplicateOf] = useState('');
  const [saving, setSaving] = useState(false);

  const fetchInbox = async (search = searchQuery) => {
    setLoading(true);
    try {
      const params = {
        page,
        limit: 15,
        status: statusFilter !== 'all' ? statusFilter : undefined,
        type: typeFilter !== 'all' ? typeFilter : undefined,
        search: search.trim() ? search.trim() : undefined,
      };
      const res = await getAdminFeedback(params);
      const data = res.data?.data || {};
      setFeedbackList(data.feedback || []);
      setTotalPages(data.totalPages || 1);
      setTotalCount(data.total || 0);
      if (data.statusCounts) {
        setStatusCounts(data.statusCounts);
      }
    } catch {
      toast.error('Failed to load admin feedback inbox');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchInbox(searchQuery);
  }, [statusFilter, typeFilter, page]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    setPage(1);
    fetchInbox(searchQuery);
  };

  const handleQuickStatusChange = async (ticketId, newStatus) => {
    try {
      await updateAdminFeedback(ticketId, { status: newStatus });
      setFeedbackList(prev => prev.map(item => item._id === ticketId ? { ...item, status: newStatus } : item));
      toast.success(`Status updated to ${STATUS_CONFIG[newStatus]?.label || newStatus}`);
      fetchInbox(searchQuery);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update status');
    }
  };

  const openTriageModal = (ticket) => {
    setSelectedTicket(ticket);
    setTriageStatus(ticket.status || 'open');
    setTriageNotes(ticket.adminNotes || '');
    setTriageDuplicateOf(ticket.duplicateOf?._id || ticket.duplicateOf || '');
  };

  const handleSaveTriage = async () => {
    if (!selectedTicket) return;
    setSaving(true);
    try {
      const payload = {
        status: triageStatus,
        adminNotes: triageNotes.trim(),
        duplicateOf: triageDuplicateOf.trim() ? triageDuplicateOf.trim() : null,
      };
      const res = await updateAdminFeedback(selectedTicket._id, payload);
      const updated = res.data?.data || {};
      setFeedbackList(prev => prev.map(item => item._id === selectedTicket._id ? updated : item));
      toast.success('Feedback ticket updated');
      setSelectedTicket(null);
      fetchInbox(searchQuery);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save feedback updates');
    } finally {
      setSaving(false);
    }
  };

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

  const summaryKpis = [
    { label: 'Open tickets', value: statusCounts.open || 0, tone: 'text-[#B45309] dark:text-[#F5B951]' },
    { label: 'Under review', value: statusCounts.under_review || 0, tone: 'text-[#1E40AF] dark:text-[#7FA4F0]' },
    { label: 'Resolved', value: statusCounts.resolved || 0, tone: 'text-[#15803D] dark:text-[#5CD693]' },
    { label: 'Total received', value: totalCount, tone: 'text-[#1F1B16] dark:text-[#E8EDF4]' },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Feedback inbox</h2>
          <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-1">
            Review user bug reports, OCR issues, and feature requests
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => fetchInbox(searchQuery)}
          leftIcon={<RefreshCw className="h-4 w-4" strokeWidth={1.5} />}
        >
          Refresh inbox
        </Button>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {summaryKpis.map((kpi) => (
          <Card key={kpi.label} className="p-4">
            <p className={`text-xs font-medium ${kpi.tone}`}>{kpi.label}</p>
            <p className="text-2xl font-medium font-mono text-[#1F1B16] dark:text-[#E8EDF4] mt-2 tabular-nums">
              {kpi.value}
            </p>
          </Card>
        ))}
      </div>

      {/* Filter & Search Bar */}
      <Card className="p-4 space-y-3">
        <div className="flex flex-col md:flex-row gap-3 justify-between items-stretch md:items-center">
          <form onSubmit={handleSearchSubmit} className="relative flex-1 max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search title or description"
              className="w-full h-9 pl-9 pr-3 bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-xs text-[#1F1B16] dark:text-[#E8EDF4] placeholder:text-[#7B7266]/70 dark:placeholder:text-[#7D8A9C]/70 focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:bg-[#FDFBF7] dark:focus:bg-[#161D27]"
            />
          </form>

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
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
          <span className="text-xs font-medium text-[#7B7266] dark:text-[#7D8A9C] mr-1">Status:</span>
          {['all', 'open', 'under_review', 'resolved', 'closed'].map((st) => (
            <button
              key={st}
              onClick={() => {
                setStatusFilter(st);
                setPage(1);
              }}
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors duration-150 ${
                statusFilter === st
                  ? 'bg-[#1F1B16] text-[#FDFBF7] dark:bg-[#3B63B8] dark:text-[#FDFBF7]'
                  : 'bg-[#EFE9DF]/80 text-[#5E554A] hover:bg-[#EFE9DF] hover:text-[#1F1B16] dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F] dark:hover:text-[#E8EDF4]'
              }`}
            >
              {st === 'all' ? 'All statuses' : STATUS_CONFIG[st]?.label || st}
            </button>
          ))}
        </div>
      </Card>

      {/* Inbox Table */}
      <div className="bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 overflow-hidden shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
        {loading ? (
          <div className="flex justify-center py-20">
            <LoadingSpinner />
          </div>
        ) : feedbackList.length === 0 ? (
          <div className="py-16 text-center text-[#7B7266] dark:text-[#7D8A9C]">
            <Inbox className="h-8 w-8 mx-auto mb-2 text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} />
            <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">No feedback tickets found</p>
            <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C] mt-1">Try resetting search or status filters.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs min-w-[720px]">
              <thead className="bg-[#EFE9DF]/60 dark:bg-[#1C2533] border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 text-[#5E554A] dark:text-[#A5B1C2] font-medium">
                <tr>
                  <th className="px-5 py-3">Type & title</th>
                  <th className="px-5 py-3">User</th>
                  <th className="px-5 py-3">Diagnostics</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Date</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1F1B16]/8 dark:divide-[#E6EBF2]/10">
                {feedbackList.map((item) => {
                  const typeInfo = TYPE_CONFIG[item.type] || TYPE_CONFIG.general;
                  const statusInfo = STATUS_CONFIG[item.status] || STATUS_CONFIG.open;
                  const Icon = typeInfo.icon;
                  const hasDocMeta = Boolean(item.metadata?.documentId);

                  return (
                    <tr key={item._id} className="hover:bg-[#EFE9DF]/35 dark:hover:bg-[#1C2533]/70 transition-colors duration-150">
                      <td className="px-5 py-4 max-w-sm">
                        <div className="flex items-start gap-2.5">
                          <div className="p-1.5 rounded-md bg-[#EFE9DF] dark:bg-[#1C2533] text-[#5E554A] dark:text-[#A5B1C2] mt-0.5 flex-shrink-0">
                            <Icon className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </div>
                          <div className="min-w-0">
                            <p className="font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate text-sm">{item.title}</p>
                            <p className="text-[#5E554A] dark:text-[#A5B1C2] line-clamp-1 mt-0.5">{item.description}</p>
                            {item.adminNotes && (
                              <p className="text-[#1E40AF] dark:text-[#7FA4F0] text-xs mt-1 truncate">
                                Note: {item.adminNotes}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="px-5 py-4 whitespace-nowrap">
                        <p className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]">{item.userId?.name || 'Unknown user'}</p>
                        <p className="text-[#7B7266] dark:text-[#7D8A9C] text-xs">{item.userId?.email || ''}</p>
                      </td>

                      <td className="px-5 py-4 whitespace-nowrap">
                        {hasDocMeta ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25">
                            <ShieldCheck className="h-3 w-3" strokeWidth={1.5} />
                            {item.metadata.fileType ? `${item.metadata.fileType.toUpperCase()} doc` : 'Attached'}
                          </span>
                        ) : (
                          <span className="text-[#7B7266] dark:text-[#7D8A9C] text-xs">None</span>
                        )}
                      </td>

                      <td className="px-5 py-4 whitespace-nowrap">
                        <select
                          value={item.status}
                          onChange={(e) => handleQuickStatusChange(item._id, e.target.value)}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium border focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/20 dark:focus:ring-[#6B93EA]/30 ${statusInfo.color}`}
                        >
                          <option value="open">Open</option>
                          <option value="under_review">Under review</option>
                          <option value="resolved">Resolved</option>
                          <option value="closed">Closed</option>
                        </select>
                      </td>

                      <td className="px-5 py-4 whitespace-nowrap font-mono text-xs text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                        {formatDate(item.createdAt)}
                      </td>

                      <td className="px-5 py-4 text-right whitespace-nowrap">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openTriageModal(item)}
                          leftIcon={<Edit3 className="h-3.5 w-3.5 text-[#5E554A] dark:text-[#A5B1C2]" strokeWidth={1.5} />}
                        >
                          Triage
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-5 py-3 border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#F7F4EE] dark:bg-[#1C2533]">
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

      {/* Triage Detail & Notes Modal */}
      {selectedTicket && (
        <Modal
          isOpen={Boolean(selectedTicket)}
          onClose={() => setSelectedTicket(null)}
          title="Triage feedback ticket"
          size="lg"
          footer={
            <div className="flex items-center justify-end gap-3 w-full">
              <Button variant="outline" size="sm" onClick={() => setSelectedTicket(null)} disabled={saving}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={handleSaveTriage}
                disabled={saving}
                leftIcon={
                  saving ? (
                    <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
                  ) : (
                    <Save className="h-4 w-4" strokeWidth={1.5} />
                  )
                }
              >
                {saving ? 'Saving' : 'Save triage updates'}
              </Button>
            </div>
          }
        >
          <div className="space-y-4">
            {/* Header Info */}
            <div className="p-4 rounded-xl bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12">
              <div className="flex justify-between items-start gap-2 mb-1.5">
                <span className="text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2]">
                  {(TYPE_CONFIG[selectedTicket.type] || TYPE_CONFIG.general).label}
                </span>
                <span className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                  {formatDate(selectedTicket.createdAt)}
                </span>
              </div>
              <h4 className="text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-1">{selectedTicket.title}</h4>
              <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] whitespace-pre-line leading-relaxed">
                {selectedTicket.description}
              </p>

              <div className="mt-3 pt-2.5 border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex items-center justify-between text-xs text-[#5E554A] dark:text-[#A5B1C2]">
                <span>
                  Submitted by <strong className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]">{selectedTicket.userId?.name}</strong> (
                  {selectedTicket.userId?.email})
                </span>
              </div>
            </div>

            {/* Technical Diagnostics */}
            {selectedTicket.metadata && Object.keys(selectedTicket.metadata).length > 0 && (
              <div className="p-4 rounded-xl bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 text-xs space-y-2">
                <div className="flex items-center gap-1.5 font-medium text-[#15803D] dark:text-[#5CD693]">
                  <ShieldCheck className="h-4 w-4" strokeWidth={1.5} />
                  <span>Safe technical diagnostics (no raw text stored)</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[#5E554A] dark:text-[#A5B1C2] pt-1 font-mono tabular-nums">
                  {selectedTicket.metadata.documentId && (
                    <div className="col-span-2 sm:col-span-3 text-[#7B7266] dark:text-[#7D8A9C] truncate">
                      Document ID: {selectedTicket.metadata.documentId}
                    </div>
                  )}
                  {selectedTicket.metadata.fileType && (
                    <div>
                      <span className="text-[#7B7266] dark:text-[#7D8A9C]">File type: </span>
                      <strong className="text-[#1F1B16] dark:text-[#E8EDF4]">{selectedTicket.metadata.fileType.toUpperCase()}</strong>
                    </div>
                  )}
                  {selectedTicket.metadata.pageCount && (
                    <div>
                      <span className="text-[#7B7266] dark:text-[#7D8A9C]">Pages: </span>
                      <strong className="text-[#1F1B16] dark:text-[#E8EDF4]">{selectedTicket.metadata.pageCount}</strong>
                    </div>
                  )}
                  {selectedTicket.metadata.ocrStatus && (
                    <div>
                      <span className="text-[#7B7266] dark:text-[#7D8A9C]">OCR: </span>
                      <strong className="text-[#1F1B16] dark:text-[#E8EDF4]">{selectedTicket.metadata.ocrStatus}</strong>
                    </div>
                  )}
                  {selectedTicket.metadata.status && (
                    <div>
                      <span className="text-[#7B7266] dark:text-[#7D8A9C]">Status: </span>
                      <strong className="text-[#1F1B16] dark:text-[#E8EDF4]">{selectedTicket.metadata.status}</strong>
                    </div>
                  )}
                </div>
                {selectedTicket.metadata.processingError && (
                  <div className="p-2.5 rounded-lg bg-[#FEF2F2] border border-[#B91C1C]/20 text-[#B91C1C] dark:bg-[#2C1619] dark:border-[#F87171]/25 dark:text-[#F88B8B] font-mono text-xs">
                    Error: {selectedTicket.metadata.processingError}
                  </div>
                )}
              </div>
            )}

            {/* Status Transition Control */}
            <div>
              <label className="block text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-1.5">
                Update status
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {['open', 'under_review', 'resolved', 'closed'].map((st) => (
                  <button
                    type="button"
                    key={st}
                    onClick={() => setTriageStatus(st)}
                    className={`py-2 px-3 text-xs font-medium rounded-lg border text-center transition-colors duration-150 ${
                      triageStatus === st
                        ? `${STATUS_CONFIG[st].color} ring-2 ring-[#1E40AF]/20 dark:ring-[#6B93EA]/30`
                        : 'border-[#1F1B16]/12 bg-[#FDFBF7] text-[#5E554A] hover:bg-[#EFE9DF]/60 dark:border-[#E6EBF2]/12 dark:bg-[#161D27] dark:text-[#A5B1C2] dark:hover:bg-[#1C2533]'
                    }`}
                  >
                    {STATUS_CONFIG[st].label}
                  </button>
                ))}
              </div>
            </div>

            {/* Admin Notes */}
            <div>
              <label className="block text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-1.5">
                Resolution & internal notes (visible to submitting user)
              </label>
              <textarea
                rows={3}
                value={triageNotes}
                onChange={(e) => setTriageNotes(e.target.value)}
                placeholder="Enter notes on root cause, resolution details, or fix version"
                className="w-full px-3.5 py-2 text-xs rounded-lg border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 bg-[#FDFBF7] dark:bg-[#161D27] text-[#1F1B16] dark:text-[#E8EDF4] placeholder:text-[#7B7266]/70 dark:placeholder:text-[#7D8A9C]/70 focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
              />
            </div>

            {/* Optional Duplicate Ticket Link */}
            <div>
              <label className="block text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-1.5">
                Mark as duplicate of (optional ticket ObjectId)
              </label>
              <input
                type="text"
                value={triageDuplicateOf}
                onChange={(e) => setTriageDuplicateOf(e.target.value)}
                placeholder="24-character Feedback ObjectId"
                className="w-full h-9 px-3 text-xs font-mono rounded-lg border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 bg-[#FDFBF7] dark:bg-[#161D27] text-[#1F1B16] dark:text-[#E8EDF4] placeholder:text-[#7B7266]/70 dark:placeholder:text-[#7D8A9C]/70 focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
              />
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

export default AdminFeedbackPage;
