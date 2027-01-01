import mongoose from 'mongoose';

export const COLLECTION_COLORS = ['slate', 'blue', 'emerald', 'amber', 'rose', 'violet'];

export const normalizeCollectionName = (name = '') => (
  String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
);

const collectionSchema = new mongoose.Schema({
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
    maxlength: 80,
  },
  normalizedName: {
    type: String,
    required: true,
    trim: true,
    lowercase: true,
  },
  description: {
    type: String,
    trim: true,
    maxlength: 300,
    default: '',
  },
  color: {
    type: String,
    enum: COLLECTION_COLORS,
    default: 'blue',
  },
}, { timestamps: true });

collectionSchema.index({ workspace: 1, normalizedName: 1 }, { unique: true });
collectionSchema.index({ workspace: 1, createdBy: 1, name: 1 });

const Collection = mongoose.model('Collection', collectionSchema);
export default Collection;
