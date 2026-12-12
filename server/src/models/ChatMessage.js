import mongoose from 'mongoose';

const chatMessageSchema = new mongoose.Schema({
  session: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'ChatSession',
    required: true
  },
  role: {
    type: String,
    enum: ['user', 'assistant'],
    required: true
  },
  content: { type: String, required: true },
  sources: [{ type: Object }],
  metadata: { type: Object }
}, { timestamps: true });

chatMessageSchema.index({ session: 1, createdAt: 1, _id: 1 });

const ChatMessage = mongoose.model('ChatMessage', chatMessageSchema);
export default ChatMessage;
