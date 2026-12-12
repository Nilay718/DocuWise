import mongoose from 'mongoose';

const documentSchema = new mongoose.Schema({
  owner: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  originalFilename: { type: String, required: true },
  storedFilename: { type: String, required: true },
  filePath: { type: String, required: true },
  mimeType: { type: String },
  fileType: { type: String },
  fileSize: { type: Number },
  title: { type: String },
  description: { type: String },
  category: { type: String },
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
  extractedText: { type: String },
  metadata: { type: Object, default: {} },
  predictedCategory: { type: String },
  classificationConfidence: { type: Number },
  classificationTimestamp: { type: Date },
  isOcrProcessed: { type: Boolean, default: false },
  ocrStatus: { type: String },
  pageCount: { type: Number },
  chunkCount: { type: Number },
  processingError: { type: String },
  processedAt: { type: Date }
}, { timestamps: true });

documentSchema.index({ owner: 1, status: 1 });
documentSchema.index({ category: 1 });
documentSchema.index({ title: 'text', 'metadata.keywords': 'text', extractedText: 'text' });

const Document = mongoose.model('Document', documentSchema);
export default Document;
