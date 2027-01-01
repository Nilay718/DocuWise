import mongoose from 'mongoose';

const savedSearchSchema = new mongoose.Schema({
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
  name: {
    type: String,
    required: true,
    trim: true,
    minlength: 1,
    maxlength: 120,
  },
  query: {
    type: String,
    required: true,
    trim: true,
    minlength: 1,
    maxlength: 500,
  },
  searchType: {
    type: String,
    enum: ['hybrid', 'keyword', 'semantic'],
    default: 'hybrid',
  },
  filters: {
    fileType: { type: String, default: '' },
    category: { type: String, default: '' },
    dateFrom: { type: Date, default: null },
    dateTo: { type: Date, default: null },
    folderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Collection', default: null },
    unfiledOnly: { type: Boolean, default: false },
    tagIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Tag' }],
  },
}, { timestamps: true });

savedSearchSchema.index({ workspace: 1, user: 1, updatedAt: -1 });
savedSearchSchema.index({ user: 1, updatedAt: -1 });

const SavedSearch = mongoose.model('SavedSearch', savedSearchSchema);
export default SavedSearch;
