import { useImperativeHandle, useRef, useState, forwardRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Bold, Italic, Heading2, List, Code, Table, Columns, Eye, Edit3 } from 'lucide-react';
import { sanitizeMarkdownHref } from '../../utils/chatExport';

const MarkdownStudioEditor = forwardRef(({
  value = '',
  onChange,
  onSelectionChange,
}, ref) => {
  const textareaRef = useRef(null);
  const [viewMode, setViewMode] = useState('split'); // 'split' | 'edit' | 'preview'
  const selectionRangeRef = useRef({ start: 0, end: 0 });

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

  const wrapSelection = (before, after = '', placeholder = 'text') => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    const selected = value.slice(start, end) || placeholder;
    const nextValue = `${value.slice(0, start)}${before}${selected}${after}${value.slice(end)}`;
    onChange(nextValue);
  };

  return (
    <div className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl overflow-hidden shadow-sm">
      <div
        role="toolbar"
        aria-label="Markdown formatting and preview mode"
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#F7F4EE] dark:bg-[#1C2533] border-b border-[#1F1B16]/10 dark:border-[#E6EBF2]/10"
      >
        <div role="group" aria-label="Markdown snippets" className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => wrapSelection('**', '**', 'bold text')}
            aria-label="Bold"
            title="Bold"
            className="studio-toolbar-btn p-1.5 rounded-lg text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]"
          >
            <Bold className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => wrapSelection('*', '*', 'italic text')}
            aria-label="Italic"
            title="Italic"
            className="studio-toolbar-btn p-1.5 rounded-lg text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]"
          >
            <Italic className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => wrapSelection('## ', '', 'Section Heading')}
            aria-label="Heading"
            title="Heading"
            className="studio-toolbar-btn p-1.5 rounded-lg text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]"
          >
            <Heading2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => wrapSelection('- ', '', 'List item')}
            aria-label="Bullet list"
            title="Bullet list"
            className="studio-toolbar-btn p-1.5 rounded-lg text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]"
          >
            <List className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => wrapSelection('\n```\n', '\n```\n', 'code')}
            aria-label="Code block"
            title="Code block"
            className="studio-toolbar-btn p-1.5 rounded-lg text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]"
          >
            <Code className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => wrapSelection('\n| Column A | Column B |\n| --- | --- |\n| Value 1 | Value 2 |\n', '', '')}
            aria-label="Insert Markdown table"
            title="Insert table"
            className="studio-toolbar-btn p-1.5 rounded-lg text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]"
          >
            <Table className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div role="group" aria-label="Editor layout" className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setViewMode('edit')}
            aria-pressed={viewMode === 'edit' ? 'true' : 'false'}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 ${
              viewMode === 'edit'
                ? 'bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E2E4A] dark:text-[#7FA4F0]'
                : 'text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]'
            }`}
          >
            <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
            Edit
          </button>
          <button
            type="button"
            onClick={() => setViewMode('split')}
            aria-pressed={viewMode === 'split' ? 'true' : 'false'}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 ${
              viewMode === 'split'
                ? 'bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E2E4A] dark:text-[#7FA4F0]'
                : 'text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]'
            }`}
          >
            <Columns className="h-3.5 w-3.5" aria-hidden="true" />
            Split
          </button>
          <button
            type="button"
            onClick={() => setViewMode('preview')}
            aria-pressed={viewMode === 'preview' ? 'true' : 'false'}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 ${
              viewMode === 'preview'
                ? 'bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E2E4A] dark:text-[#7FA4F0]'
                : 'text-[#5E554A] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#232E3F]'
            }`}
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            Preview
          </button>
        </div>
      </div>

      <div className={`grid ${viewMode === 'split' ? 'grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#1F1B16]/10 dark:divide-[#E6EBF2]/10' : 'grid-cols-1'}`}>
        {viewMode !== 'preview' && (
          <textarea
            ref={textareaRef}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onSelect={updateSelection}
            onKeyUp={updateSelection}
            onMouseUp={updateSelection}
            aria-label="Markdown source editor"
            placeholder="Write Markdown here..."
            className="w-full min-h-[460px] p-5 bg-transparent font-mono text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none resize-y leading-relaxed"
          />
        )}
        {viewMode !== 'edit' && (
          <div className="p-5 sm:p-6 min-h-[460px] max-h-[680px] overflow-y-auto text-sm text-[#1F1B16] dark:text-[#E8EDF4] leading-relaxed">
            {value.trim() ? (
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  h1: ({ node: _node, ...props }) => <h1 className="text-xl font-semibold mb-3 mt-4 first:mt-0" {...props} />,
                  h2: ({ node: _node, ...props }) => <h2 className="text-lg font-medium mb-2.5 mt-4 first:mt-0" {...props} />,
                  h3: ({ node: _node, ...props }) => <h3 className="text-base font-medium mb-2 mt-3 first:mt-0" {...props} />,
                  p: ({ node: _node, ...props }) => <p className="mb-3 leading-relaxed" {...props} />,
                  ul: ({ node: _node, ...props }) => <ul className="list-disc pl-5 mb-3 space-y-1" {...props} />,
                  ol: ({ node: _node, ...props }) => <ol className="list-decimal pl-5 mb-3 space-y-1" {...props} />,
                  blockquote: ({ node: _node, ...props }) => (
                    <blockquote
                      className="border-l-2 border-[#1E40AF]/35 dark:border-[#7FA4F0]/45 pl-3 my-3 text-[#5E554A] dark:text-[#A5B1C2] italic"
                      {...props}
                    />
                  ),
                  table: ({ node: _node, ...props }) => (
                    <div className="my-3 overflow-x-auto rounded-lg border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15">
                      <table className="min-w-full border-collapse text-xs" {...props} />
                    </div>
                  ),
                  thead: ({ node: _node, ...props }) => <thead className="bg-[#EFE9DF]/70 dark:bg-[#1C2533]" {...props} />,
                  th: ({ node: _node, ...props }) => (
                    <th className="border-b border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 px-3 py-2 text-left font-medium text-[#1F1B16] dark:text-[#E8EDF4]" {...props} />
                  ),
                  td: ({ node: _node, ...props }) => (
                    <td className="border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 px-3 py-2 text-[#5E554A] dark:text-[#A5B1C2]" {...props} />
                  ),
                  del: ({ node: _node, ...props }) => <del className="line-through text-[#7B7266] dark:text-[#7D8A9C]" {...props} />,
                  a: ({ node: _node, href, children, ...props }) => {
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
                  code: ({ node: _node, inline, ...props }) =>
                    inline ? (
                      <code className="bg-[#EFE9DF] dark:bg-[#111720] px-1.5 py-0.5 rounded text-xs font-mono" {...props} />
                    ) : (
                      <code className="block bg-[#1F1B16] text-[#F7F4EE] dark:bg-[#0B0F15] dark:text-[#E8EDF4] p-3 rounded-lg text-xs font-mono mb-3 overflow-x-auto" {...props} />
                    ),
                }}
              >
                {value}
              </ReactMarkdown>
            ) : (
              <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C]">Nothing to preview yet.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

MarkdownStudioEditor.displayName = 'MarkdownStudioEditor';

export default MarkdownStudioEditor;
