import {
  FileText,
  FileType,
  FileSpreadsheet,
  Presentation,
  FileCode2,
  File,
  Image,
} from 'lucide-react';

export const MAX_UPLOAD_FILE_SIZE = 50 * 1024 * 1024;
export const ACCEPTED_FILE_EXTENSIONS = '.pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.jpg,.jpeg,.png';

export const FORMAT_META = {
  pdf: { label: 'PDF', icon: FileText },
  docx: { label: 'DOCX', icon: FileType },
  xlsx: { label: 'XLSX', icon: FileSpreadsheet },
  pptx: { label: 'PPTX', icon: Presentation },
  md: { label: 'MD', icon: FileCode2 },
  csv: { label: 'CSV', icon: FileSpreadsheet },
  txt: { label: 'TXT', icon: File },
  jpg: { label: 'JPG', icon: Image },
  jpeg: { label: 'JPEG', icon: Image },
  png: { label: 'PNG', icon: Image },
};

export const UPLOAD_FORMAT_PILLS = ['PDF', 'DOCX', 'XLSX', 'PPTX', 'MD', 'CSV', 'TXT', 'JPG', 'PNG'];

const MIME_MAP = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/x-markdown': 'md',
  'text/csv': 'csv',
  'application/csv': 'csv',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

const EXT_TO_TYPE = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.xlsx': 'xlsx',
  '.pptx': 'pptx',
  '.md': 'md',
  '.csv': 'csv',
  '.txt': 'txt',
  '.jpg': 'jpg',
  '.jpeg': 'jpeg',
  '.png': 'png',
};

export const getFileExtension = (filename = '') => {
  const idx = String(filename).lastIndexOf('.');
  return idx >= 0 ? String(filename).slice(idx).toLowerCase() : '';
};

export const detectFileType = (file) => {
  if (!file) return '';
  if (typeof file.fileType === 'string' && file.fileType) {
    return file.fileType.toLowerCase();
  }
  const ext = getFileExtension(file.name || file.originalFilename || '');
  if (EXT_TO_TYPE[ext]) return EXT_TO_TYPE[ext];
  const mime = String(file.type || '').split(';')[0].trim().toLowerCase();
  return MIME_MAP[mime] || '';
};

export const getFileIconComponent = (fileType = '') => (
  FORMAT_META[String(fileType).toLowerCase()]?.icon || File
);

export const formatFileSize = (bytes) => {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) return '0 B';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

export const validateUploadFileClient = (file) => {
  if (!file) return 'No file selected.';
  const ext = getFileExtension(file.name);
  const mime = String(file.type || '').split(';')[0].trim().toLowerCase();

  if (ext === '.ppt' || mime === 'application/vnd.ms-powerpoint') {
    return 'Legacy binary .ppt files are not safely supported. Please save as .pptx or .pdf before uploading.';
  }

  const extType = EXT_TO_TYPE[ext];
  if (!extType) {
    return `Unsupported file extension "${ext || 'none'}". Allowed: PDF, DOCX, XLSX, PPTX, MD, CSV, TXT, JPG, PNG.`;
  }

  if (mime) {
    if (extType === 'md' && !['text/markdown', 'text/x-markdown', 'text/plain', 'application/octet-stream'].includes(mime)) {
      return `Unexpected MIME type "${mime}" for Markdown file.`;
    }
    if (extType === 'csv' && !['text/csv', 'application/csv', 'application/vnd.ms-excel', 'text/plain', 'application/octet-stream'].includes(mime)) {
      return `Unexpected MIME type "${mime}" for CSV file.`;
    }
    if (!['md', 'csv'].includes(extType) && MIME_MAP[mime] && MIME_MAP[mime] !== (extType === 'jpeg' ? 'jpg' : extType)) {
      return `File extension "${ext}" does not match MIME type "${mime}".`;
    }
  }

  if (file.size > MAX_UPLOAD_FILE_SIZE) {
    return `File is too large (${formatFileSize(file.size)}). Maximum size is ${formatFileSize(MAX_UPLOAD_FILE_SIZE)}.`;
  }
  return null;
};

export const PROCESSING_STAGE_STEPS = [
  { key: 'queued', label: 'Queued' },
  { key: 'extracting', label: 'Extracting content' },
  { key: 'processing', label: 'Processing' },
  { key: 'embedding', label: 'Generating embeddings' },
  { key: 'indexing', label: 'Indexing' },
  { key: 'completed', label: 'Completed' },
];

export const getProcessingStageLabel = (stage, status) => {
  if (status === 'failed' || stage === 'failed') return 'Failed';
  if (status === 'processed' || status === 'completed' || stage === 'completed') return 'Completed';
  const match = PROCESSING_STAGE_STEPS.find((s) => s.key === stage);
  if (match) return match.label;
  if (status === 'processing') return 'Processing';
  if (status === 'uploaded' || status === 'pending') return 'Queued';
  return 'Uploading';
};

export const getStageIndex = (stage, status) => {
  if (status === 'processed' || status === 'completed' || stage === 'completed') {
    return PROCESSING_STAGE_STEPS.length - 1;
  }
  const idx = PROCESSING_STAGE_STEPS.findIndex((s) => s.key === stage);
  if (idx >= 0) return idx;
  if (status === 'processing') return 1;
  return 0;
};

export const isEditableElement = (target) => {
  if (!target || typeof target !== 'object') return false;
  const tagName = String(target.tagName || '').toLowerCase();
  if (['input', 'textarea', 'select'].includes(tagName)) return true;
  if (target.isContentEditable) return true;
  if (typeof target.closest === 'function' && target.closest('[contenteditable="true"]')) {
    return true;
  }
  return false;
};

export const mergeQuickSearchResults = (titleDocs = [], searchHits = []) => {
  const seenDocIds = new Set();
  const merged = [];

  for (const hit of searchHits) {
    const id = hit.document_id ? String(hit.document_id) : null;
    if (!id || seenDocIds.has(id)) continue;
    seenDocIds.add(id);
    merged.push({
      id,
      title: hit.document_title || 'Document',
      fileType: hit.file_type || '',
      pageNumber: hit.page_number || null,
      snippet: hit.chunk_text || '',
      matchKind: 'content',
      fileSize: null,
      status: 'processed',
      folderName: null,
    });
  }

  for (const doc of titleDocs) {
    const id = doc._id ? String(doc._id) : null;
    if (!id) continue;
    if (seenDocIds.has(id)) {
      const existing = merged.find((m) => m.id === id);
      if (existing) {
        existing.fileSize = doc.fileSize ?? existing.fileSize;
        existing.status = doc.status || existing.status;
        existing.folderName = doc.folder?.name || existing.folderName;
      }
      continue;
    }
    seenDocIds.add(id);
    merged.push({
      id,
      title: doc.title || doc.originalFilename || 'Untitled',
      fileType: doc.fileType || '',
      pageNumber: null,
      snippet: doc.description || '',
      matchKind: 'title',
      fileSize: doc.fileSize ?? null,
      status: doc.status || 'uploaded',
      folderName: doc.folder?.name || null,
    });
  }

  return merged.slice(0, 8);
};
