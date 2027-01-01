import api from './axiosClient';

export const createStudioDocument = (data) =>
  api.post('/documents/studio', data);

export const openDocumentInStudio = (id) =>
  api.get(`/documents/${id}/editor`);

export const saveDocumentRevision = (id, data) =>
  api.post(`/documents/${id}/revisions`, data);

export const listDocumentRevisions = (id) =>
  api.get(`/documents/${id}/revisions`);

export const getDocumentRevision = (id, revisionNumber) =>
  api.get(`/documents/${id}/revisions/${revisionNumber}`);

export const restoreDocumentRevision = (id, revisionNumber, data = {}) =>
  api.post(`/documents/${id}/revisions/${revisionNumber}/restore`, data);

export const retryRevisionIndexing = (id, revisionNumber) =>
  api.post(`/documents/${id}/revisions/${revisionNumber}/retry-index`);

export const exportStudioDocument = (id, format, { includeAnnotations = true } = {}) =>
  api.get(`/documents/${id}/export`, {
    params: {
      ...(format ? { format } : {}),
      includeAnnotations: includeAnnotations ? 'true' : 'false',
    },
    responseType: 'blob',
  });

export const requestWritingAssist = (data) =>
  api.post('/documents/studio/writing-assist', data);

export const listPdfAnnotations = (id, pageNumber = null) =>
  api.get(`/documents/${id}/annotations`, {
    params: pageNumber ? { pageNumber } : {},
  });

export const createPdfAnnotation = (id, data) =>
  api.post(`/documents/${id}/annotations`, data);

export const updatePdfAnnotation = (id, annotationId, data) =>
  api.patch(`/documents/${id}/annotations/${annotationId}`, data);

export const deletePdfAnnotation = (id, annotationId) =>
  api.delete(`/documents/${id}/annotations/${annotationId}`);
