import mongoose from 'mongoose';
import Document from '../models/Document.js';
import PdfAnnotation from '../models/PdfAnnotation.js';
import ApiError from '../utils/ApiError.js';
import documentService from './documentService.js';

class PdfAnnotationService {
  _deps(options = {}) {
    return {
      docService: options.documentService || documentService,
      DocumentModel: options.DocumentModel || Document,
      AnnotationModel: options.AnnotationModel || PdfAnnotation,
    };
  }

  async _syncAnnotationCount(documentId, { DocumentModel, AnnotationModel }) {
    const count = await AnnotationModel.countDocuments({ documentId });
    await DocumentModel.updateOne({ _id: documentId }, { $set: { annotationCount: count } }).catch(() => {});
    return count;
  }

  async listAnnotations(documentId, userId, role, options = {}) {
    const { docService, AnnotationModel } = this._deps(options);
    const doc = await docService.getDocumentById(documentId, userId, role, options);
    if (String(doc.fileType || '').toLowerCase() !== 'pdf') {
      throw new ApiError(400, 'Annotations are only supported for PDF documents', 'NOT_A_PDF');
    }
    const filter = { documentId: doc._id };
    if (options.pageNumber !== undefined && options.pageNumber !== null) {
      filter.pageNumber = Number(options.pageNumber);
    }
    return await AnnotationModel.find(filter).sort({ pageNumber: 1, createdAt: 1 }).lean();
  }

  async createAnnotation(documentId, userId, role, payload = {}, options = {}) {
    const { docService, DocumentModel, AnnotationModel } = this._deps(options);
    const doc = await docService.getDocumentById(documentId, userId, role, options);
    if (String(doc.fileType || '').toLowerCase() !== 'pdf') {
      throw new ApiError(400, 'Annotations are only supported for PDF documents', 'NOT_A_PDF');
    }

    const pageNumber = Number(payload.pageNumber);
    if (doc.pageCount && pageNumber > doc.pageCount) {
      throw new ApiError(400, `Page ${pageNumber} exceeds document page count (${doc.pageCount})`, 'INVALID_PAGE_NUMBER');
    }

    const created = await AnnotationModel.create({
      documentId: doc._id,
      workspace: doc.workspace,
      revisionNumber: doc.currentRevisionNumber || 1,
      pageNumber,
      type: payload.type,
      color: payload.color || '#FEF08A',
      coordinates: payload.coordinates,
      selectedText: String(payload.selectedText || '').trim(),
      comment: String(payload.comment || '').trim(),
      author: userId,
      authorName: String(options.authorName || payload.authorName || '').trim(),
    });

    const annotationCount = await this._syncAnnotationCount(doc._id, { DocumentModel, AnnotationModel });
    return { annotation: created, annotationCount };
  }

  async updateAnnotation(documentId, annotationId, userId, role, payload = {}, options = {}) {
    const { docService, AnnotationModel } = this._deps(options);
    if (!mongoose.Types.ObjectId.isValid(String(annotationId || ''))) {
      throw new ApiError(400, 'Invalid annotation ID format', 'INVALID_ID');
    }
    const doc = await docService.getDocumentById(documentId, userId, role, options);
    const existing = await AnnotationModel.findOne({ _id: annotationId, documentId: doc._id });
    if (!existing) {
      throw new ApiError(404, 'Annotation not found', 'ANNOTATION_NOT_FOUND');
    }

    if (payload.comment !== undefined) existing.comment = String(payload.comment).trim();
    if (payload.color !== undefined) existing.color = payload.color;
    if (payload.selectedText !== undefined) existing.selectedText = String(payload.selectedText).trim();
    if (payload.coordinates !== undefined) existing.coordinates = payload.coordinates;

    await existing.save();
    return existing;
  }

  async deleteAnnotation(documentId, annotationId, userId, role, options = {}) {
    const { docService, DocumentModel, AnnotationModel } = this._deps(options);
    if (!mongoose.Types.ObjectId.isValid(String(annotationId || ''))) {
      throw new ApiError(400, 'Invalid annotation ID format', 'INVALID_ID');
    }
    const doc = await docService.getDocumentById(documentId, userId, role, options);
    const deleted = await AnnotationModel.findOneAndDelete({ _id: annotationId, documentId: doc._id });
    if (!deleted) {
      throw new ApiError(404, 'Annotation not found', 'ANNOTATION_NOT_FOUND');
    }
    const annotationCount = await this._syncAnnotationCount(doc._id, { DocumentModel, AnnotationModel });
    return { deletedId: deleted._id, annotationCount };
  }
}

export default new PdfAnnotationService();
