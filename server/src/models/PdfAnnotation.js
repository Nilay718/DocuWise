import mongoose from 'mongoose';

const coordinateRectSchema = new mongoose.Schema({
  x: { type: Number, required: true, min: 0, max: 1 },
  y: { type: Number, required: true, min: 0, max: 1 },
  width: { type: Number, required: true, min: 0, max: 1 },
  height: { type: Number, required: true, min: 0, max: 1 },
}, { _id: false });

const pdfAnnotationSchema = new mongoose.Schema({
  documentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Document',
    required: true,
    index: true,
  },
  workspace: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Workspace',
    required: true,
    index: true,
  },
  revisionNumber: {
    type: Number,
    default: 1,
    min: 1,
  },
  pageNumber: {
    type: Number,
    required: true,
    min: 1,
  },
  type: {
    type: String,
    enum: ['highlight', 'text', 'area'],
    required: true,
  },
  color: {
    type: String,
    default: '#FEF08A',
    match: /^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/,
  },
  coordinates: {
    x: { type: Number, required: true, min: 0, max: 1 },
    y: { type: Number, required: true, min: 0, max: 1 },
    width: { type: Number, required: true, min: 0, max: 1 },
    height: { type: Number, required: true, min: 0, max: 1 },
    rects: { type: [coordinateRectSchema], default: [] },
  },
  selectedText: {
    type: String,
    maxlength: 4000,
    default: '',
  },
  comment: {
    type: String,
    maxlength: 2000,
    default: '',
  },
  author: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  authorName: {
    type: String,
    maxlength: 120,
    default: '',
  },
}, { timestamps: true });

pdfAnnotationSchema.index({ workspace: 1, documentId: 1, pageNumber: 1, createdAt: 1 });
pdfAnnotationSchema.index({ documentId: 1, createdAt: 1 });

const PdfAnnotation = mongoose.model('PdfAnnotation', pdfAnnotationSchema);
export default PdfAnnotation;
