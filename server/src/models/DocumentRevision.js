import mongoose from 'mongoose';

const documentRevisionSchema = new mongoose.Schema({
  documentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Document',
    required: true,
    index: true,
  },
  workspace: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Workspace',
    required: true,
    index: true,
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  revisionNumber: {
    type: Number,
    required: true,
    min: 1,
  },
  fileType: {
    type: String,
    required: true,
    enum: ['pdf', 'docx', 'txt', 'md', 'csv', 'xlsx', 'pptx', 'jpg', 'jpeg', 'png'],
  },
  mimeType: {
    type: String,
    default: 'application/octet-stream',
  },
  storageProvider: {
    type: String,
    enum: ['local', 's3'],
    default: 'local',
  },
  storageKey: {
    type: String,
    default: null,
  },
  storageBucket: {
    type: String,
    default: null,
  },
  filePath: {
    type: String,
    default: null,
  },
  storedFilename: {
    type: String,
    default: null,
  },
  fileSize: {
    type: Number,
    default: 0,
    min: 0,
  },
  contentHash: {
    type: String,
    default: null,
  },
  extractedText: {
    type: String,
    default: null,
  },
  metadata: {
    type: Object,
    default: {},
  },
  editorMeta: {
    type: Object,
    default: {},
  },
  changeSummary: {
    type: String,
    maxlength: 300,
    default: '',
  },
  source: {
    type: String,
    enum: ['upload', 'create', 'edit', 'restore'],
    default: 'edit',
    required: true,
  },
  restoredFromRevision: {
    type: Number,
    default: null,
  },
  indexingStatus: {
    type: String,
    enum: ['pending', 'indexing', 'indexed', 'failed'],
    default: 'pending',
  },
  indexingError: {
    type: String,
    default: null,
  },
  indexedAt: {
    type: Date,
    default: null,
  },
}, { timestamps: true });

documentRevisionSchema.index({ documentId: 1, revisionNumber: 1 }, { unique: true });
documentRevisionSchema.index({ workspace: 1, documentId: 1, createdAt: -1 });
documentRevisionSchema.index({ documentId: 1, indexingStatus: 1 });

const DocumentRevision = mongoose.model('DocumentRevision', documentRevisionSchema);
export default DocumentRevision;
