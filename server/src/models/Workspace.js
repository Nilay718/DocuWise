import mongoose from 'mongoose';

const workspaceSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 120,
    default: 'Personal Workspace',
  },
  type: {
    type: String,
    enum: ['personal', 'team'],
    required: true,
    default: 'personal',
  },
  owner: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  isDefault: {
    type: Boolean,
    default: true,
  },
  isActive: {
    type: Boolean,
    default: true,
  },
  backfilledAt: {
    type: Date,
    default: null,
  },
}, { timestamps: true });

workspaceSchema.index(
  { owner: 1, type: 1 },
  {
    unique: true,
    partialFilterExpression: { type: 'personal' },
  }
);
workspaceSchema.index({ owner: 1, isActive: 1 });

const Workspace = mongoose.model('Workspace', workspaceSchema);
export default Workspace;
