import mongoose from 'mongoose';

const documentSchema = new mongoose.Schema({
  owner: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  workspace: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Workspace',
    default: null
  },
  originalFilename: { type: String, required: true },
  storedFilename: { type: String, required: true },
  filePath: { type: String, default: null },
  storageProvider: {
    type: String,
    enum: ['local', 's3'],
    default: 'local'
  },
  storageKey: { type: String, default: null },
  storageBucket: { type: String, default: null },
  mimeType: { type: String },
  fileType: { type: String },
  fileSize: { type: Number },
  contentHash: { type: String, default: null },
  title: { type: String },
  description: { type: String },
  category: { type: String },
  folder: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Collection',
    default: null
  },
  tags: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Tag'
  }],
  status: {
    type: String,
    enum: ['uploaded', 'pending', 'processing', 'processed', 'completed', 'failed'],
    default: 'uploaded'
  },
  aiStatus: {
    type: String,
    enum: ['pending', 'extracting', 'extracted', 'analyzing', 'analyzed', 'indexing', 'indexed', 'completed', 'failed'],
    default: 'pending'
  },
  processingStage: {
    type: String,
    enum: ['queued', 'extracting', 'processing', 'embedding', 'indexing', 'completed', 'failed', null],
    default: null
  },
  retryCount: { type: Number, default: 0 },
  extractedText: { type: String },
  metadata: { type: Object, default: {} },
  summary: {
    text: { type: String, default: null },
    keyPoints: { type: [String], default: [] },
    generatedAt: { type: Date, default: null },
    model: { type: String, default: null },
    provider: { type: String, default: null },
    maxLength: { type: Number, default: null },
    revisionNumber: { type: Number, default: null },
  },
  predictedCategory: { type: String },
  classificationConfidence: { type: Number },
  classificationTimestamp: { type: Date },
  isOcrProcessed: { type: Boolean, default: false },
  ocrStatus: { type: String },
  pageCount: { type: Number },
  chunkCount: { type: Number },
  embeddingModel: { type: String, default: null },
  embeddingDimensions: { type: Number, default: null },
  indexVersion: { type: String, default: null },
  indexedCollection: { type: String, default: null },
  currentRevisionNumber: { type: Number, default: 1, min: 1 },
  activeRevisionId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'DocumentRevision',
    default: null
  },
  originalFile: {
    storageProvider: { type: String, enum: ['local', 's3', null], default: null },
    storageKey: { type: String, default: null },
    storageBucket: { type: String, default: null },
    filePath: { type: String, default: null },
    storedFilename: { type: String, default: null },
    fileSize: { type: Number, default: null },
    contentHash: { type: String, default: null },
    mimeType: { type: String, default: null },
    fileType: { type: String, default: null }
  },
  isStudioCreated: { type: Boolean, default: false },
  annotationCount: { type: Number, default: 0, min: 0 },
  revisionIndexingStatus: {
    type: String,
    enum: ['pending', 'indexing', 'indexed', 'failed', null],
    default: null
  },
  revisionIndexingError: { type: String, default: null },
  processingError: { type: String },
  processedAt: { type: Date }
}, { timestamps: true });

documentSchema.index({ owner: 1, status: 1 });
documentSchema.index({ _id: 1, currentRevisionNumber: 1 });
documentSchema.index({ owner: 1, createdAt: -1 });
documentSchema.index({ owner: 1, status: 1, createdAt: -1 });
documentSchema.index({ workspace: 1, status: 1, createdAt: -1 });
documentSchema.index({ workspace: 1, owner: 1, createdAt: -1 });
documentSchema.index({ workspace: 1, fileType: 1 });
documentSchema.index({ workspace: 1, category: 1 });
documentSchema.index({ workspace: 1, folder: 1, createdAt: -1 });
documentSchema.index({ workspace: 1, tags: 1, createdAt: -1 });
documentSchema.index(
  { workspace: 1, contentHash: 1 },
  {
    unique: true,
    partialFilterExpression: {
      workspace: { $type: 'objectId' },
      contentHash: { $type: 'string' }
    }
  }
);
documentSchema.index({ owner: 1, folder: 1 });
documentSchema.index({ owner: 1, tags: 1 });
documentSchema.index({ owner: 1, fileType: 1 });
documentSchema.index({ owner: 1, category: 1 });
documentSchema.index({ owner: 1, predictedCategory: 1 });
documentSchema.index({ owner: 1, storageProvider: 1 });
documentSchema.index({ storageProvider: 1, _id: 1 });
documentSchema.index({ status: 1, indexVersion: 1, _id: 1 });
documentSchema.index({ category: 1 });
documentSchema.index({ title: 'text', 'metadata.keywords': 'text', extractedText: 'text' });

const Document = mongoose.model('Document', documentSchema);
export default Document;
