import mongoose from 'mongoose';

const migrationFailureSchema = new mongoose.Schema({
  documentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Document', required: true },
  originalFilename: { type: String, default: null },
  error: { type: String, required: true },
  errorCode: { type: String, default: null },
  attempts: { type: Number, default: 1 },
  failedAt: { type: Date, default: Date.now },
}, { _id: false });

const indexMigrationRunSchema = new mongoose.Schema({
  targetCollection: { type: String, required: true },
  targetIndexVersion: { type: String, required: true },
  embeddingModel: { type: String, required: true },
  embeddingDimensions: { type: Number, required: true },
  sourceCollection: { type: String, default: null },
  aliasName: { type: String, default: 'docuwise_chunks' },
  status: {
    type: String,
    enum: ['pending', 'running', 'verifying', 'completed', 'failed', 'cancelled'],
    default: 'pending',
  },
  totalDocuments: { type: Number, default: 0 },
  processedCount: { type: Number, default: 0 },
  succeededCount: { type: Number, default: 0 },
  failedCount: { type: Number, default: 0 },
  skippedCount: { type: Number, default: 0 },
  failures: { type: [migrationFailureSchema], default: [] },
  aliasSwitched: { type: Boolean, default: false },
  lastError: { type: String, default: null },
  startedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
}, { timestamps: true });

indexMigrationRunSchema.index({ targetCollection: 1, targetIndexVersion: 1, status: 1 });

const IndexMigrationRun = mongoose.model('IndexMigrationRun', indexMigrationRunSchema);
export default IndexMigrationRun;
