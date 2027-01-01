import { formatDate, formatChatMessageTime } from './formatters';

export const sanitizeMarkdownHref = (rawHref) => {
  if (typeof rawHref !== 'string') return null;
  let cleaned = '';
  for (let i = 0; i < rawHref.length; i += 1) {
    const code = rawHref.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      cleaned += rawHref[i];
    }
  }
  const trimmed = cleaned.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed, 'https://docuwise.invalid');
    const proto = parsed.protocol.toLowerCase();
    if (proto === 'http:' || proto === 'https:' || proto === 'mailto:') {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
};

export const parseScopedDocumentParams = (searchParams) => {
  if (!searchParams) return [];
  const rawList = [];
  const singleDoc = searchParams.get('doc');
  const multiDocs = searchParams.get('docs');
  if (singleDoc) rawList.push(singleDoc);
  if (multiDocs) {
    rawList.push(...multiDocs.split(','));
  }
  const seen = new Set();
  const validIds = [];
  for (const item of rawList) {
    const trimmed = String(item || '').trim();
    if (/^[0-9a-fA-F]{24}$/.test(trimmed) && !seen.has(trimmed)) {
      seen.add(trimmed);
      validIds.push(trimmed);
    }
  }
  return validIds;
};

export const extractClarificationChips = (msg) => {
  if (!msg || msg.role !== 'assistant' || msg.metadata?.needs_clarification !== true) {
    return [];
  }
  const raw = msg.metadata?.clarification_candidates;
  if (!Array.isArray(raw) || raw.length === 0) {
    return [];
  }

  const normalized = [];
  const seenPrompts = new Set();
  for (const item of raw) {
    if (typeof item === 'string') {
      const clean = item.trim();
      if (clean && !seenPrompts.has(clean)) {
        seenPrompts.add(clean);
        normalized.push({ label: clean, prompt: clean });
      }
    } else if (item && typeof item === 'object') {
      const prompt = String(item.prompt || item.value || item.label || '').trim();
      const label = String(item.label || item.prompt || item.value || '').trim();
      if (prompt && label && !seenPrompts.has(prompt)) {
        seenPrompts.add(prompt);
        normalized.push({ label, prompt });
      }
    }
  }

  if (normalized.length === 0) {
    return [];
  }
  if (normalized.length === 1 && normalized[0].prompt === normalized[0].label) {
    const cand = normalized[0].label;
    return [
      { id: 'confirm-yes', label: `Yes, confirm ${cand}`, prompt: 'Yes', primary: true },
      { id: 'confirm-no', label: 'No', prompt: 'No', primary: false },
    ];
  }
  return normalized.map((item, idx) => ({
    id: `cand-${idx}-${item.prompt}`,
    label: item.label,
    prompt: item.prompt,
    primary: false,
  }));
};

export const buildChatExportFilename = (title = 'docuwise-chat', date = new Date()) => {
  const slug = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

  const safeSlug = slug || 'docuwise-chat';
  const dt = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${safeSlug}-${yyyy}-${mm}-${dd}.md`;
};

export const formatChatSessionMarkdown = (session = {}, messages = [], options = {}) => {
  const title = (session?.title || 'DocuWise Chat').trim() || 'DocuWise Chat';
  const list = Array.isArray(messages) ? messages : [];
  if (list.length === 0) {
    return '';
  }

  const lines = [`# ${title}`, ''];
  const exportedAt = formatDate(options.exportedAt || new Date());
  lines.push(`- **Exported:** ${exportedAt}`);
  lines.push(`- **Messages:** ${list.length}`);

  const scopedDocs = Array.isArray(options.scopedDocuments)
    ? options.scopedDocuments
    : (Array.isArray(session?.scopedDocuments) ? session.scopedDocuments : []);
  if (scopedDocs.length > 0) {
    const scopeNames = scopedDocs
      .map((d) => (typeof d === 'string' ? d : (d?.title || d?.originalFilename || String(d?._id || ''))))
      .filter(Boolean);
    if (scopeNames.length > 0) {
      lines.push(`- **Document Scope:** ${scopeNames.join(', ')}`);
    }
  } else {
    lines.push('- **Document Scope:** All workspace documents');
  }

  lines.push('', '---', '');

  for (const msg of list) {
    if (!msg) continue;
    const speaker = msg.role === 'user' ? 'You' : 'DocuWise AI';
    const timePart = msg.createdAt
      ? (formatChatMessageTime(msg.createdAt, options) || formatDate(msg.createdAt))
      : '';
    lines.push(timePart ? `## ${speaker} (${timePart})` : `## ${speaker}`);
    lines.push('');
    lines.push(String(msg.content || '').trim());

    if (
      msg.role === 'assistant' &&
      msg.metadata?.has_sufficient_context !== false &&
      Array.isArray(msg.sources) &&
      msg.sources.length > 0
    ) {
      lines.push('', '### Cited Sources', '');
      msg.sources.forEach((src, index) => {
        const docTitle = src?.document_title || 'Document';
        const page = src?.page_number ? ` (p. ${src.page_number})` : '';
        const snippet = String(src?.chunk_text || '').replace(/\s+/g, ' ').trim();
        const snippetPart = snippet ? ` — "${snippet}"` : '';
        lines.push(`${index + 1}. [Source ${index + 1}] **${docTitle}**${page}${snippetPart}`);
      });
    }

    lines.push('', '---', '');
  }

  return `${lines.join('\n').trim()}\n`;
};

const legacyCopyText = (text) => {
  if (typeof document === 'undefined' || !document.body) return false;
  const previousFocus = document.activeElement;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0;';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    return Boolean(typeof document.execCommand === 'function' && document.execCommand('copy'));
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (previousFocus && typeof previousFocus.focus === 'function') {
      previousFocus.focus({ preventScroll: true });
    }
  }
};

export const copyTextToClipboard = async (rawText, deps = {}) => {
  const text = String(rawText || '').trim();
  if (!text) {
    return { ok: false, error: 'Nothing to copy' };
  }

  const clip = deps.clipboard ?? (typeof navigator !== 'undefined' ? navigator.clipboard : null);
  if (clip && typeof clip.writeText === 'function') {
    try {
      await clip.writeText(text);
      return { ok: true, method: 'clipboard' };
    } catch {
      // Fall back to synchronous execCommand copy inside click gesture
    }
  }

  if (typeof deps.legacyCopy === 'function' ? deps.legacyCopy(text) : legacyCopyText(text)) {
    return { ok: true, method: 'execCommand' };
  }

  return { ok: false, error: 'Clipboard access unavailable' };
};
