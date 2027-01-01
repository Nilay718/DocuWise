import mongoose from 'mongoose';

const chatSessionSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  workspace: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Workspace',
    default: null
  },
  document: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Document'
  },
  scopedDocuments: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Document'
  }],
  title: { type: String, default: 'New Chat' },
  messageCount: { type: Number, default: 0 },
  lastMessageAt: { type: Date, default: null },
  pendingClarification: { type: mongoose.Schema.Types.Mixed, default: null },
  isActive: { type: Boolean, default: true }
}, { timestamps: true });

chatSessionSchema.index({ user: 1, updatedAt: -1 });
chatSessionSchema.index({ user: 1, workspace: 1, updatedAt: -1 });
chatSessionSchema.index({ user: 1, isActive: 1, updatedAt: -1 });

const ChatSession = mongoose.model('ChatSession', chatSessionSchema);
export default ChatSession;
