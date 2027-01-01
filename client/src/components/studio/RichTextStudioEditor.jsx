import { useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import TextAlign from '@tiptap/extension-text-align';
import Link from '@tiptap/extension-link';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableHeader from '@tiptap/extension-table-header';
import TableCell from '@tiptap/extension-table-cell';
import {
  Bold,
  Italic,
  Underline as UnderlineIcon,
  Strikethrough,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  Link2,
  Table as TableIcon,
  Undo2,
  Redo2,
  RemoveFormatting,
  Plus,
  Trash2,
} from 'lucide-react';

const ToolbarButton = ({
  icon: Icon,
  label,
  title,
  onClick,
  isToggle = false,
  pressed = false,
  disabled = false,
}) => (
  <button
    type="button"
    onClick={disabled ? undefined : onClick}
    aria-label={label}
    title={title || label}
    aria-disabled={disabled ? 'true' : undefined}
    {...(isToggle ? { 'aria-pressed': pressed ? 'true' : 'false' } : {})}
    className={`studio-toolbar-btn inline-flex items-center justify-center rounded-lg px-2 py-1.5 text-xs font-medium border transition-colors ${
      pressed
        ? 'bg-[#EEF2FA] text-[#1E40AF] border-[#1E40AF]/35 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/40'
        : 'bg-[#FDFBF7] text-[#5E554A] border-transparent hover:bg-[#EFE9DF] hover:text-[#1F1B16] dark:bg-[#161D27] dark:text-[#A5B1C2] dark:hover:bg-[#1C2533] dark:hover:text-[#E8EDF4]'
    } ${disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
  >
    <Icon className="h-4 w-4" strokeWidth={1.6} aria-hidden="true" />
  </button>
);

const RichTextStudioEditor = forwardRef(({
  initialHtml = '<p></p>',
  onChange,
  onSelectionChange,
}, ref) => {
  const toolbarRef = useRef(null);
  const linkInputRef = useRef(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [showLinkEditor, setShowLinkEditor] = useState(false);
  const [linkUrlInput, setLinkUrlInput] = useState('');
  const [linkError, setLinkError] = useState('');
  const [isClient, setIsClient] = useState(false);

  useEffect(() => {
    setIsClient(true);
  }, []);

  const editor = useEditor(
    {
      immediatelyRender: false,
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2, 3] },
        }),
        Underline,
        TextAlign.configure({ types: ['heading', 'paragraph'] }),
        Link.configure({
          openOnClick: false,
          autolink: true,
          HTMLAttributes: {
            rel: 'noopener noreferrer nofollow',
            target: '_blank',
          },
        }),
        Table.configure({ resizable: false }),
        TableRow,
        TableHeader,
        TableCell,
      ],
      content: initialHtml || '<p></p>',
      onUpdate: ({ editor: ed }) => {
        if (onChange) onChange(ed.getHTML());
      },
      onSelectionUpdate: ({ editor: ed }) => {
        if (!onSelectionChange) return;
        const { from, to } = ed.state.selection;
        const selected = ed.state.doc.textBetween(from, to, '\n');
        onSelectionChange(selected);
      },
    },
    [isClient]
  );

  // Sync content externally when switching documents or reloading after restore/conflict
  const lastExternalHtmlRef = useRef(initialHtml);
  useEffect(() => {
    if (!editor) return;
    if (initialHtml !== lastExternalHtmlRef.current) {
      lastExternalHtmlRef.current = initialHtml;
      if (editor.getHTML() !== initialHtml) {
        editor.commands.setContent(initialHtml || '<p></p>', false);
      }
    }
  }, [editor, initialHtml]);

  const tableActive = Boolean(editor?.isActive('table'));

  // Set native focusgroup attribute & roving-tabindex fallback when unsupported
  useEffect(() => {
    const bar = toolbarRef.current;
    if (bar) {
      bar.setAttribute('focusgroup', 'toolbar wrap');
    }
    if (!bar || typeof HTMLElement === 'undefined' || 'focusGroup' in HTMLElement.prototype) {
      return undefined;
    }
    const items = Array.from(bar.querySelectorAll('button'));
    if (items.length === 0) return undefined;
    items.forEach((b, i) => {
      b.tabIndex = i === 0 ? 0 : -1;
    });
    const onFocusIn = ({ target }) => {
      if (items.includes(target)) {
        items.forEach((b) => {
          b.tabIndex = b === target ? 0 : -1;
        });
      }
    };
    const onKeyDown = (e) => {
      const idx = items.indexOf(document.activeElement);
      if (idx === -1) return;
      const rtl = getComputedStyle(bar).direction === 'rtl';
      let nextIdx = null;
      if (e.key === 'ArrowRight') nextIdx = (idx + (rtl ? -1 : 1) + items.length) % items.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx + (rtl ? 1 : -1) + items.length) % items.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = items.length - 1;
      if (nextIdx !== null) {
        e.preventDefault();
        items[nextIdx].focus();
      }
    };
    bar.addEventListener('focusin', onFocusIn);
    bar.addEventListener('keydown', onKeyDown);
    return () => {
      bar.removeEventListener('focusin', onFocusIn);
      bar.removeEventListener('keydown', onKeyDown);
    };
  }, [isClient, tableActive]);

  useImperativeHandle(ref, () => ({
    replaceSelection(suggestedText) {
      if (!editor) return;
      editor.chain().focus().insertContent(suggestedText).run();
      if (onChange) onChange(editor.getHTML());
      setStatusMessage('AI suggestion applied');
    },
    getHtml() {
      return editor ? editor.getHTML() : initialHtml;
    },
  }));

  const handleOpenLinkEditor = () => {
    if (!editor) return;
    const prevUrl = editor.getAttributes('link').href || '';
    setLinkUrlInput(prevUrl);
    setLinkError('');
    setShowLinkEditor((prev) => {
      const next = !prev;
      if (next) {
        setTimeout(() => linkInputRef.current?.focus(), 0);
      }
      return next;
    });
  };

  const handleApplyLink = (e) => {
    e?.preventDefault();
    if (!editor) return;
    const trimmed = linkUrlInput.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      setStatusMessage('Link removed');
      setShowLinkEditor(false);
      setLinkError('');
      return;
    }
    const lower = trimmed.toLowerCase();
    if (/^(javascript|data|vbscript|file):/i.test(lower)) {
      setLinkError('Only http(s), mailto, or relative "/" URLs are allowed.');
      return;
    }
    const candidate = /^https?:\/\/|^mailto:|^\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      const parsed = new URL(candidate, 'https://docuwise.invalid');
      if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol.toLowerCase())) {
        setLinkError('Enter a valid http(s) or mailto URL.');
        return;
      }
    } catch {
      setLinkError('Enter a valid URL.');
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: candidate }).run();
    setStatusMessage('Link updated');
    setShowLinkEditor(false);
    setLinkError('');
  };

  const handleRemoveLink = () => {
    if (!editor) return;
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    setStatusMessage('Link removed');
    setShowLinkEditor(false);
    setLinkError('');
  };

  if (!isClient) {
    return (
      <div className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl p-6 min-h-[420px]">
        <p className="text-sm text-[#7B7266] dark:text-[#7D8A9C]">Loading rich-text editor...</p>
      </div>
    );
  }

  const alignState = editor?.isActive({ textAlign: 'center' })
    ? 'center'
    : editor?.isActive({ textAlign: 'right' })
    ? 'right'
    : editor?.isActive({ textAlign: 'justify' })
    ? 'justify'
    : 'left';

  return (
    <div className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl shadow-sm min-w-0">
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label="Rich text formatting"
        aria-controls="studio-richtext-canvas"
        className="flex flex-wrap items-center gap-1 px-2.5 sm:px-3 py-2 bg-[#F7F4EE] dark:bg-[#1C2533] border-b border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 rounded-t-2xl min-w-0"
      >
        <div role="group" aria-label="History" className="flex flex-wrap items-center gap-0.5 min-w-0">
          <ToolbarButton
            icon={Undo2}
            label="Undo"
            title="Undo (Ctrl+Z)"
            disabled={!editor?.can().undo()}
            onClick={() => editor?.chain().focus().undo().run()}
          />
          <ToolbarButton
            icon={Redo2}
            label="Redo"
            title="Redo (Ctrl+Y)"
            disabled={!editor?.can().redo()}
            onClick={() => editor?.chain().focus().redo().run()}
          />
        </div>

        <span role="separator" aria-orientation="vertical" className="h-5 w-px bg-[#1F1B16]/12 dark:bg-[#E6EBF2]/15 mx-1" />

        <div role="group" aria-label="Headings" className="flex flex-wrap items-center gap-0.5 min-w-0">
          <ToolbarButton
            icon={Heading1}
            label="Heading 1"
            isToggle
            pressed={Boolean(editor?.isActive('heading', { level: 1 }))}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
          />
          <ToolbarButton
            icon={Heading2}
            label="Heading 2"
            isToggle
            pressed={Boolean(editor?.isActive('heading', { level: 2 }))}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
          />
          <ToolbarButton
            icon={Heading3}
            label="Heading 3"
            isToggle
            pressed={Boolean(editor?.isActive('heading', { level: 3 }))}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
          />
        </div>

        <span role="separator" aria-orientation="vertical" className="h-5 w-px bg-[#1F1B16]/12 dark:bg-[#E6EBF2]/15 mx-1" />

        <div role="group" aria-label="Inline style" className="flex flex-wrap items-center gap-0.5 min-w-0">
          <ToolbarButton
            icon={Bold}
            label="Bold"
            title="Bold (Ctrl+B)"
            isToggle
            pressed={Boolean(editor?.isActive('bold'))}
            onClick={() => editor?.chain().focus().toggleBold().run()}
          />
          <ToolbarButton
            icon={Italic}
            label="Italic"
            title="Italic (Ctrl+I)"
            isToggle
            pressed={Boolean(editor?.isActive('italic'))}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
          />
          <ToolbarButton
            icon={UnderlineIcon}
            label="Underline"
            title="Underline (Ctrl+U)"
            isToggle
            pressed={Boolean(editor?.isActive('underline'))}
            onClick={() => editor?.chain().focus().toggleUnderline().run()}
          />
          <ToolbarButton
            icon={Strikethrough}
            label="Strikethrough"
            isToggle
            pressed={Boolean(editor?.isActive('strike'))}
            onClick={() => editor?.chain().focus().toggleStrike().run()}
          />
        </div>

        <span role="separator" aria-orientation="vertical" className="h-5 w-px bg-[#1F1B16]/12 dark:bg-[#E6EBF2]/15 mx-1" />

        <div role="group" aria-label="Lists" className="flex flex-wrap items-center gap-0.5 min-w-0">
          <ToolbarButton
            icon={List}
            label="Bullet list"
            isToggle
            pressed={Boolean(editor?.isActive('bulletList'))}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
          />
          <ToolbarButton
            icon={ListOrdered}
            label="Numbered list"
            isToggle
            pressed={Boolean(editor?.isActive('orderedList'))}
            onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          />
        </div>

        <span role="separator" aria-orientation="vertical" className="h-5 w-px bg-[#1F1B16]/12 dark:bg-[#E6EBF2]/15 mx-1" />

        <div role="group" aria-label="Alignment" className="flex flex-wrap items-center gap-0.5 min-w-0">
          <ToolbarButton
            icon={AlignLeft}
            label="Align left"
            isToggle
            pressed={alignState === 'left'}
            onClick={() => editor?.chain().focus().setTextAlign('left').run()}
          />
          <ToolbarButton
            icon={AlignCenter}
            label="Align center"
            isToggle
            pressed={alignState === 'center'}
            onClick={() => editor?.chain().focus().setTextAlign('center').run()}
          />
          <ToolbarButton
            icon={AlignRight}
            label="Align right"
            isToggle
            pressed={alignState === 'right'}
            onClick={() => editor?.chain().focus().setTextAlign('right').run()}
          />
          <ToolbarButton
            icon={AlignJustify}
            label="Justify text"
            isToggle
            pressed={alignState === 'justify'}
            onClick={() => editor?.chain().focus().setTextAlign('justify').run()}
          />
        </div>

        <span role="separator" aria-orientation="vertical" className="h-5 w-px bg-[#1F1B16]/12 dark:bg-[#E6EBF2]/15 mx-1" />

        <div role="group" aria-label="Insert and cleanup" className="flex flex-wrap items-center gap-0.5 min-w-0">
          <ToolbarButton
            icon={Link2}
            label="Insert or edit link"
            isToggle
            pressed={showLinkEditor || Boolean(editor?.isActive('link'))}
            onClick={handleOpenLinkEditor}
          />
          <ToolbarButton
            icon={TableIcon}
            label="Insert table"
            title="Insert 3×3 table"
            onClick={() => {
              editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
              setStatusMessage('Table inserted');
            }}
          />
          {editor?.isActive('table') && (
            <>
              <ToolbarButton
                icon={Plus}
                label="Add table row"
                title="Add row below"
                onClick={() => editor?.chain().focus().addRowAfter().run()}
              />
              <ToolbarButton
                icon={Trash2}
                label="Delete table"
                title="Remove table"
                onClick={() => editor?.chain().focus().deleteTable().run()}
              />
            </>
          )}
          <ToolbarButton
            icon={RemoveFormatting}
            label="Clear formatting"
            onClick={() => {
              editor?.chain().focus().unsetAllMarks().clearNodes().run();
              setStatusMessage('Formatting cleared');
            }}
          />
        </div>
      </div>

      <p role="status" className="sr-only">{statusMessage}</p>

      {showLinkEditor && (
        <form
          onSubmit={handleApplyLink}
          className="px-3 py-2 bg-[#F7F4EE] dark:bg-[#1C2533] border-b border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 flex flex-wrap items-center gap-2"
        >
          <label htmlFor="studio-link-url-input" className="text-xs font-medium text-[#5E554A] dark:text-[#A5B1C2]">
            Link URL
          </label>
          <input
            ref={linkInputRef}
            id="studio-link-url-input"
            type="text"
            value={linkUrlInput}
            onChange={(e) => {
              setLinkUrlInput(e.target.value);
              if (linkError) setLinkError('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setShowLinkEditor(false);
                setLinkError('');
              }
            }}
            placeholder="https://example.com"
            className="flex-1 min-w-[180px] h-8 px-2.5 rounded-md bg-[#FDFBF7] dark:bg-[#0F141B] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 text-xs text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA]"
          />
          <button
            type="submit"
            className="h-8 px-2.5 rounded-md bg-[#1E40AF] text-[#FDFBF7] hover:bg-[#1D3A9E] dark:bg-[#3B63B8] dark:hover:bg-[#4972C9] text-xs font-medium"
          >
            Apply
          </button>
          {editor?.isActive('link') && (
            <button
              type="button"
              onClick={handleRemoveLink}
              className="h-8 px-2.5 rounded-md border border-[#B91C1C]/25 text-[#B91C1C] hover:bg-[#FEF2F2] dark:text-[#F88B8B] dark:hover:bg-[#2C1619] text-xs font-medium"
            >
              Remove
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setShowLinkEditor(false);
              setLinkError('');
            }}
            className="h-8 px-2.5 rounded-md border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 text-xs text-[#5E554A] dark:text-[#A5B1C2]"
          >
            Cancel
          </button>
          {linkError && (
            <span role="alert" className="w-full text-xs text-[#B91C1C] dark:text-[#F88B8B]">
              {linkError}
            </span>
          )}
        </form>
      )}

      <div id="studio-richtext-canvas" className="studio-prose-editor p-4 sm:p-8 min-h-[460px] max-h-[680px] overflow-y-auto min-w-0 break-words">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
});

RichTextStudioEditor.displayName = 'RichTextStudioEditor';

export default RichTextStudioEditor;
