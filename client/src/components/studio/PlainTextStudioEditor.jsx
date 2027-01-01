import { useImperativeHandle, useRef, useState, forwardRef } from 'react';
import { Replace, Search } from 'lucide-react';
import Button from '../common/Button';

const PlainTextStudioEditor = forwardRef(({
  value = '',
  onChange,
  onSelectionChange,
}, ref) => {
  const textareaRef = useRef(null);
  const selectionRangeRef = useRef({ start: 0, end: 0 });
  const [findTerm, setFindTerm] = useState('');
  const [replaceTerm, setReplaceTerm] = useState('');
  const [showFindBar, setShowFindBar] = useState(false);

  const updateSelection = () => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    selectionRangeRef.current = { start, end };
    if (onSelectionChange) {
      onSelectionChange(value.slice(start, end));
    }
  };

  useImperativeHandle(ref, () => ({
    replaceSelection(suggestedText) {
      const { start, end } = selectionRangeRef.current;
      const nextValue =
        start !== end
          ? `${value.slice(0, start)}${suggestedText}${value.slice(end)}`
          : `${value}${value ? '\n\n' : ''}${suggestedText}`;
      onChange(nextValue);
    },
  }));

  const handleReplaceAll = () => {
    if (!findTerm) return;
    onChange(value.split(findTerm).join(replaceTerm));
  };

  const wordCount = value.trim() ? value.trim().split(/\s+/).length : 0;
  const lineCount = value ? value.split('\n').length : 1;

  return (
    <div className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl overflow-hidden shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-[#F7F4EE] dark:bg-[#1C2533] border-b border-[#1F1B16]/10 dark:border-[#E6EBF2]/10">
        <div className="flex items-center gap-3 text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
          <span>{lineCount} lines</span>
          <span>{wordCount} words</span>
          <span>{value.length} chars</span>
        </div>
        <button
          type="button"
          onClick={() => setShowFindBar((prev) => !prev)}
          aria-pressed={showFindBar ? 'true' : 'false'}
          className="px-2.5 py-1 rounded-lg text-xs font-medium text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F] inline-flex items-center gap-1.5"
        >
          <Search className="h-3.5 w-3.5" aria-hidden="true" />
          Find & replace
        </button>
      </div>

      {showFindBar && (
        <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 bg-[#EFE9DF]/60 dark:bg-[#111720] border-b border-[#1F1B16]/10 dark:border-[#E6EBF2]/10">
          <input
            type="text"
            value={findTerm}
            onChange={(e) => setFindTerm(e.target.value)}
            placeholder="Find..."
            aria-label="Find text"
            className="px-2.5 py-1.5 rounded-lg bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 text-xs text-[#1F1B16] dark:text-[#E8EDF4]"
          />
          <input
            type="text"
            value={replaceTerm}
            onChange={(e) => setReplaceTerm(e.target.value)}
            placeholder="Replace with..."
            aria-label="Replace with text"
            className="px-2.5 py-1.5 rounded-lg bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 text-xs text-[#1F1B16] dark:text-[#E8EDF4]"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={handleReplaceAll}
            disabled={!findTerm}
            leftIcon={<Replace className="h-3.5 w-3.5" />}
          >
            Replace all
          </Button>
        </div>
      )}

      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onSelect={updateSelection}
        onKeyUp={updateSelection}
        onMouseUp={updateSelection}
        aria-label="Plain text document editor"
        placeholder="Start typing plain text..."
        className="w-full min-h-[460px] p-5 sm:p-6 bg-transparent font-mono text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none resize-y leading-relaxed"
      />
    </div>
  );
});

PlainTextStudioEditor.displayName = 'PlainTextStudioEditor';

export default PlainTextStudioEditor;
