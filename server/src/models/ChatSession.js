import mongoose from 'mongoose';

const chatSessionSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  document: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Document'
  },
  title: { type: String, default: 'New Chat' },
  messageCount: { type: Number, default: 0 },
  lastMessageAt: { type: Date, default: null },
  pendingClarification: { type: mongoose.Schema.Types.Mixed, default: null },
  isActive: { type: Boolean, default: true }
}, { timestamps: true });

const ChatSession = mongoose.model('ChatSession', chatSessionSchema);
export default ChatSession;
