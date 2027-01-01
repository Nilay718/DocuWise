import mongoose from 'mongoose';

export const TAG_COLORS = ['slate', 'blue', 'emerald', 'amber', 'rose', 'violet'];

export const normalizeTagName = (name = '') => (
  String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
);

const tagSchema = new mongoose.Schema({
  workspace: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Workspace',
    required: true,
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  name: {
    type: String,
    required: true,
    trim: true,
    minlength: 1,
    maxlength: 50,
  },
  normalizedName: {
    type: String,
    required: true,
    trim: true,
    lowercase: true,
  },
  color: {
    type: String,
    enum: TAG_COLORS,
    default: 'slate',
  },
}, { timestamps: true });

tagSchema.index({ workspace: 1, normalizedName: 1 }, { unique: true });
tagSchema.index({ workspace: 1, createdBy: 1, name: 1 });

const Tag = mongoose.model('Tag', tagSchema);
export default Tag;
