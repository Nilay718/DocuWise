import React, { useState, useEffect } from 'react';
import {
  Bug,
  FileText,
  Lightbulb,
  MessageSquare,
  ShieldCheck,
  AlertCircle,
  Loader2,
  Paperclip,
  X,
} from 'lucide-react';
import Modal from '../common/Modal';
import Button from '../common/Button';
import { submitFeedback } from '../../api/feedbackApi';
import toast from 'react-hot-toast';

const FEEDBACK_TYPES = [
  { id: 'bug', label: 'Bug report', icon: Bug },
  { id: 'ocr_issue', label: 'OCR / extraction', icon: FileText },
  { id: 'feature_request', label: 'Feature request', icon: Lightbulb },
  { id: 'general', label: 'General feedback', icon: MessageSquare },
];

const FeedbackModal = ({
  isOpen,
  onClose,
  initialType = 'general',
  initialDocumentId = '',
  initialTitle = '',
  onSuccess,
}) => {
  const [type, setType] = useState(initialType);
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState('');
  const [documentId, setDocumentId] = useState(initialDocumentId);
  const [attachDoc, setAttachDoc] = useState(Boolean(initialDocumentId));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (isOpen) {
      setType(initialType || 'general');
      setTitle(initialTitle || '');
      setDescription('');
      setDocumentId(initialDocumentId || '');
      setAttachDoc(Boolean(initialDocumentId));
      setError(null);
    }
  }, [isOpen, initialType, initialDocumentId, initialTitle]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);

    if (title.trim().length < 3) {
      setError('Title must be at least 3 characters long.');
      return;
    }
    if (description.trim().length < 5) {
      setError('Description must be at least 5 characters long.');
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = {
        type,
        title: title.trim(),
        description: description.trim(),
        documentId: attachDoc && documentId.trim() ? documentId.trim() : undefined,
        metadata: {
          pageUrl: window.location.pathname,
          clientContext: {
            userAgent: navigator.userAgent.slice(0, 150),
          },
        },
      };

      const res = await submitFeedback(payload);
      toast.success('Feedback submitted');
      if (onSuccess) onSuccess(res.data?.data);
      onClose();
    } catch (err) {
      const msg = err.response?.data?.message || err.message || 'Failed to submit feedback';
      setError(msg);
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Report issue or share feedback"
      size="lg"
      footer={
        <div className="flex items-center justify-end gap-3 w-full">
          <Button variant="outline" size="sm" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleSubmit}
            disabled={isSubmitting || title.trim().length < 3 || description.trim().length < 5}
            leftIcon={isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} /> : null}
          >
            {isSubmitting ? 'Submitting' : 'Submit feedback'}
          </Button>
        </div>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        {error && (
          <div className="p-3 rounded-lg bg-[#FEF2F2] border border-[#B91C1C]/20 text-[#B91C1C] dark:bg-[#2C1619] dark:border-[#F87171]/25 dark:text-[#F88B8B] text-sm flex items-start gap-2">
            <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" strokeWidth={1.5} />
            <div className="flex-1">{error}</div>
            <button type="button" onClick={() => setError(null)} className="text-[#B91C1C]/70 hover:text-[#B91C1C] dark:text-[#F88B8B]/70 dark:hover:text-[#F88B8B]">
              <X className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>
        )}

        {/* Feedback Type Selection */}
        <div>
          <label className="block text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-2">
            Feedback type
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {FEEDBACK_TYPES.map((t) => {
              const Icon = t.icon;
              const isSelected = type === t.id;
              return (
                <button
                  type="button"
                  key={t.id}
                  onClick={() => setType(t.id)}
                  className={`flex flex-col items-center justify-center p-3 rounded-xl border text-xs font-medium transition-[border-color,background-color,color] duration-150 ${
                    isSelected
                      ? 'border-[#1E40AF] bg-[#EEF2FA] text-[#1E40AF] dark:border-[#7FA4F0] dark:bg-[#1E2E4A] dark:text-[#7FA4F0]'
                      : 'border-[#1F1B16]/12 bg-[#FDFBF7] text-[#5E554A] hover:bg-[#EFE9DF]/60 dark:border-[#E6EBF2]/12 dark:bg-[#161D27] dark:text-[#A5B1C2] dark:hover:bg-[#1C2533]'
                  }`}
                >
                  <div
                    className={`p-2 rounded-lg mb-1.5 ${
                      isSelected ? 'bg-[#FDFBF7] text-[#1E40AF] dark:bg-[#161D27] dark:text-[#7FA4F0]' : 'bg-[#EFE9DF] text-[#5E554A] dark:bg-[#1C2533] dark:text-[#A5B1C2]'
                    }`}
                  >
                    <Icon className="h-4 w-4" strokeWidth={1.5} />
                  </div>
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Title */}
        <div>
          <div className="flex justify-between items-center mb-1.5">
            <label className="block text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
              Summary <span className="text-[#B91C1C] dark:text-[#F88B8B]">*</span>
            </label>
            <span className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">{title.length}/200</span>
          </div>
          <input
            type="text"
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Brief title of the issue or suggestion"
            className="w-full h-10 px-3.5 text-sm rounded-lg border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 bg-[#FDFBF7] dark:bg-[#161D27] text-[#1F1B16] dark:text-[#E8EDF4] placeholder:text-[#7B7266]/70 dark:placeholder:text-[#7D8A9C]/70 focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
          />
        </div>

        {/* Description */}
        <div>
          <div className="flex justify-between items-center mb-1.5">
            <label className="block text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
              Details <span className="text-[#B91C1C] dark:text-[#F88B8B]">*</span>
            </label>
            <span className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">{description.length}/2000</span>
          </div>
          <textarea
            rows={4}
            required
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe what happened or what you would like changed"
            className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 bg-[#FDFBF7] dark:bg-[#161D27] text-[#1F1B16] dark:text-[#E8EDF4] placeholder:text-[#7B7266]/70 dark:placeholder:text-[#7D8A9C]/70 focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25 resize-y"
          />
        </div>

        {/* Optional Document Reference */}
        <div className="p-4 rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 bg-[#F7F4EE] dark:bg-[#1C2533] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 cursor-pointer text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
              <input
                type="checkbox"
                checked={attachDoc}
                onChange={(e) => setAttachDoc(e.target.checked)}
                className="h-4 w-4 rounded border-[#1F1B16]/25 dark:border-[#E6EBF2]/25 text-[#1E40AF] dark:text-[#3B63B8] focus:ring-[#1E40AF] dark:focus:ring-[#6B93EA] dark:bg-[#161D27]"
              />
              <Paperclip className="h-4 w-4 text-[#5E554A] dark:text-[#A5B1C2]" strokeWidth={1.5} />
              Attach document diagnostic reference
            </label>
            {attachDoc && documentId && (
              <span className="text-xs font-mono text-[#1E40AF] bg-[#EEF2FA] border-[#1E40AF]/20 dark:text-[#7FA4F0] dark:bg-[#1E2E4A] dark:border-[#7FA4F0]/25 px-2 py-0.5 rounded border">
                Attached
              </span>
            )}
          </div>

          {attachDoc && (
            <div>
              <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] mb-1.5">
                Include a Document ID you own to attach safe technical fields (status, page count, OCR state).
              </p>
              <input
                type="text"
                value={documentId}
                onChange={(e) => setDocumentId(e.target.value)}
                placeholder="24-character Document ObjectId"
                className="w-full h-9 px-3 text-xs font-mono rounded-lg border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] bg-[#FDFBF7] dark:bg-[#161D27] text-[#1F1B16] dark:text-[#E8EDF4]"
              />
            </div>
          )}
        </div>

        {/* Privacy Shield Notice */}
        <div className="p-3 rounded-lg bg-[#ECFDF3] border border-[#15803D]/20 text-[#15803D] dark:bg-[#132920] dark:border-[#34D399]/25 dark:text-[#5CD693] text-xs flex items-start gap-2.5">
          <ShieldCheck className="h-4 w-4 flex-shrink-0 mt-0.5" strokeWidth={1.5} />
          <p className="leading-relaxed">
            <strong>Privacy guarantee:</strong> Raw document text, file contents, and download URLs are never attached or visible in feedback tickets. Only technical diagnostics (error codes, file type, page count) are linked.
          </p>
        </div>
      </form>
    </Modal>
  );
};

export default FeedbackModal;
