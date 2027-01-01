import { useState } from 'react';
import { Sparkles, Check, X, Loader, AlertCircle } from 'lucide-react';
import Button from '../common/Button';
import { requestWritingAssist } from '../../api/studioApi';

const WRITING_ACTIONS = [
  { id: 'improve', label: 'Improve Writing' },
  { id: 'fix_grammar', label: 'Fix Grammar' },
  { id: 'rewrite', label: 'Rewrite' },
  { id: 'professional', label: 'Make Professional' },
  { id: 'simplify', label: 'Simplify' },
  { id: 'expand', label: 'Expand Content' },
  { id: 'summarize', label: 'Summarize' },
  { id: 'translate', label: 'Translate' },
];

const TARGET_LANGUAGES = ['English', 'Hindi', 'Spanish', 'French', 'German', 'Japanese'];
const MAX_SELECTION_CHARS = 15000;

const AiWritingAssistantPanel = ({
  documentId,
  documentTitle,
  selectedText = '',
  onApplySuggestion,
  onClose,
}) => {
  const [targetLanguage, setTargetLanguage] = useState('Hindi');
  const [customInstruction, setCustomInstruction] = useState('');
  const [loadingAction, setLoadingAction] = useState(null);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);

  const trimmedSelection = (selectedText || '').trim();
  const tooLong = trimmedSelection.length > MAX_SELECTION_CHARS;

  const handleRunAction = async (actionId) => {
    if (!trimmedSelection || tooLong || loadingAction) return;
    setLoadingAction(actionId);
    setError('');
    try {
      const res = await requestWritingAssist({
        documentId,
        documentTitle,
        action: actionId,
        text: trimmedSelection,
        ...(actionId === 'translate' ? { targetLanguage } : {}),
        ...(customInstruction.trim() ? { customInstruction: customInstruction.trim() } : {}),
      });
      const data = res.data?.data;
      if (!data?.suggestedText) {
        throw new Error('Empty AI suggestion returned');
      }
      setPreview({
        action: data.action,
        originalText: data.originalText,
        suggestedText: data.suggestedText,
        model: data.model,
      });
    } catch (err) {
      const status = err?.response?.status;
      const retryAfter = err?.response?.headers?.['retry-after'] || err?.response?.headers?.['Retry-After'];
      let msg = err?.response?.data?.message || err?.message || 'AI writing assist failed';
      if (status === 429 && retryAfter && !/\d+\s*s/i.test(msg)) {
        msg = `${msg} (retry in ~${Math.ceil(Number(retryAfter))}s)`;
      }
      setError(msg);
    } finally {
      setLoadingAction(null);
    }
  };

  const handleAccept = () => {
    if (!preview || !onApplySuggestion) return;
    onApplySuggestion(preview.suggestedText, preview.originalText);
    setPreview(null);
  };

  const handleReject = () => {
    setPreview(null);
  };

  return (
    <aside
      aria-label="AI Writing Assistant"
      className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl p-4 space-y-4 shadow-sm"
    >
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-[#1E40AF] dark:text-[#7FA4F0]" strokeWidth={1.5} />
          <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">AI Writing Assistant</h3>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close AI Writing Assistant"
            className="p-1.5 rounded-lg text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4] hover:bg-[#EFE9DF] dark:hover:bg-[#1C2533]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        )}
      </div>

      {!trimmedSelection ? (
        <div className="p-3 rounded-xl bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 text-xs text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">
          Highlight a passage inside the editor to improve grammar, rewrite tone, expand, summarize, or translate it.
        </div>
      ) : (
        <div className="space-y-3">
          <div className="p-2.5 rounded-xl bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
            <div className="flex items-center justify-between text-[11px] text-[#7B7266] dark:text-[#7D8A9C] mb-1">
              <span>Selected text</span>
              <span className="font-mono tabular-nums">{trimmedSelection.length} chars</span>
            </div>
            <p className="text-xs text-[#1F1B16] dark:text-[#E8EDF4] line-clamp-3 whitespace-pre-wrap">
              {trimmedSelection}
            </p>
          </div>

          {tooLong && (
            <p className="text-xs text-[#B91C1C] dark:text-[#F88B8B]">
              Selection exceeds {MAX_SELECTION_CHARS.toLocaleString()} characters. Select a shorter passage.
            </p>
          )}

          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-1.5">
              {WRITING_ACTIONS.map((act) => (
                <button
                  key={act.id}
                  type="button"
                  disabled={Boolean(loadingAction) || tooLong}
                  onClick={() => handleRunAction(act.id)}
                  className="px-2.5 py-2 rounded-lg text-xs font-medium text-left bg-[#F7F4EE] hover:bg-[#EFE9DF] text-[#1F1B16] border border-[#1F1B16]/10 dark:bg-[#1C2533] dark:hover:bg-[#232E3F] dark:text-[#E8EDF4] dark:border-[#E6EBF2]/12 disabled:opacity-50 transition-colors flex items-center justify-between gap-1"
                >
                  <span>{act.label}</span>
                  {loadingAction === act.id && <Loader className="h-3 w-3 animate-spin" />}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 pt-1">
              <label
                htmlFor="studio-translate-lang"
                className="text-xs text-[#5E554A] dark:text-[#A5B1C2] flex-shrink-0"
              >
                Translate to:
              </label>
              <select
                id="studio-translate-lang"
                value={targetLanguage}
                onChange={(e) => setTargetLanguage(e.target.value)}
                className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 text-xs text-[#1F1B16] dark:text-[#E8EDF4]"
              >
                {TARGET_LANGUAGES.map((lang) => (
                  <option key={lang} value={lang}>
                    {lang}
                  </option>
                ))}
              </select>
            </div>

            <input
              type="text"
              value={customInstruction}
              onChange={(e) => setCustomInstruction(e.target.value)}
              placeholder="Optional tone/detail note..."
              maxLength={300}
              aria-label="Optional writing instruction"
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 text-xs text-[#1F1B16] dark:text-[#E8EDF4]"
            />
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 p-2.5 rounded-xl bg-[#FEF2F2] dark:bg-[#2C1619] border border-[#B91C1C]/20 dark:border-[#F87171]/25 text-xs text-[#B91C1C] dark:text-[#F88B8B]">
          <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {preview && (
        <div className="p-3 rounded-xl bg-[#EEF2FA]/60 dark:bg-[#1E2E4A]/50 border border-[#1E40AF]/25 dark:border-[#7FA4F0]/30 space-y-3">
          <div className="flex items-center justify-between text-xs font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
            <span>Suggested revision preview</span>
            {preview.model && (
              <span className="font-mono text-[10px] text-[#7B7266] dark:text-[#7D8A9C]">
                {preview.model}
              </span>
            )}
          </div>

          <div className="space-y-2 text-xs">
            <div className="p-2 rounded-lg bg-[#FDFBF7]/80 dark:bg-[#161D27] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
              <p className="text-[11px] font-medium text-[#7B7266] dark:text-[#7D8A9C] mb-1">Original</p>
              <p className="text-[#5E554A] dark:text-[#A5B1C2] whitespace-pre-wrap max-h-24 overflow-y-auto">
                {preview.originalText}
              </p>
            </div>
            <div className="p-2 rounded-lg bg-[#ECFDF3]/85 dark:bg-[#132920] border border-[#15803D]/20 dark:border-[#34D399]/25">
              <p className="text-[11px] font-medium text-[#15803D] dark:text-[#5CD693] mb-1">Suggestion</p>
              <p className="text-[#1F1B16] dark:text-[#E8EDF4] whitespace-pre-wrap max-h-40 overflow-y-auto">
                {preview.suggestedText}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="primary"
              onClick={handleAccept}
              leftIcon={<Check className="h-3.5 w-3.5" />}
            >
              Accept
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleReject}
              leftIcon={<X className="h-3.5 w-3.5" />}
            >
              Reject
            </Button>
          </div>
        </div>
      )}
    </aside>
  );
};

export default AiWritingAssistantPanel;
