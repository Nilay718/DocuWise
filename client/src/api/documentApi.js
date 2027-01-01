import api from './axiosClient';

export const getDocuments = (params = {}) => api.get('/documents', { params });
export const getDocument = (id) => api.get(`/documents/${id}`);
export const getDocumentStats = () => api.get('/documents/stats');
export const uploadDocument = (formData, onProgress) => 
  api.post('/documents', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress: onProgress
  });
export const updateDocument = (id, data) => api.put(`/documents/${id}`, data);
export const bulkMoveDocuments = (documentIds, folderId) =>
  api.post('/documents/bulk/move', { documentIds, folderId });
export const bulkTagDocuments = (documentIds, { addTagIds = [], removeTagIds = [] } = {}) =>
  api.post('/documents/bulk/tags', { documentIds, addTagIds, removeTagIds });
export const deleteDocument = (id) => api.delete(`/documents/${id}`);
export const downloadDocument = (id) => 
  api.get(`/documents/${id}/download`, { responseType: 'blob' });
export const viewDocumentFile = (id) => 
  api.get(`/documents/${id}/view`, { responseType: 'blob' });
export const getDocumentStatus = (id) => api.get(`/documents/${id}/status`);
export const getDocumentSummary = (id) => api.get(`/documents/${id}/summary`);
export const summarizeDocument = (id, data = {}) => api.post(`/documents/${id}/summarize`, data);
export const reprocessDocument = (id) => api.post(`/documents/${id}/reprocess`);
