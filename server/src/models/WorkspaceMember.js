import mongoose from 'mongoose';

const workspaceMemberSchema = new mongoose.Schema({
  workspace: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Workspace',
    required: true,
  },
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  role: {
    type: String,
    enum: ['owner', 'admin', 'editor', 'viewer'],
    required: true,
    default: 'owner',
  },
  status: {
    type: String,
    enum: ['active', 'removed'],
    required: true,
    default: 'active',
  },
  joinedAt: {
    type: Date,
    default: Date.now,
  },
}, { timestamps: true });

workspaceMemberSchema.index({ workspace: 1, user: 1 }, { unique: true });
workspaceMemberSchema.index({ user: 1, status: 1, workspace: 1 });

const WorkspaceMember = mongoose.model('WorkspaceMember', workspaceMemberSchema);
export default WorkspaceMember;
