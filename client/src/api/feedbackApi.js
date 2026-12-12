import api from './axiosClient';

// User endpoints
export const submitFeedback = (data) => api.post('/feedback', data);
export const getMyFeedback = (params) => api.get('/feedback/my', { params });

// Admin endpoints
export const getAdminFeedback = (params) => api.get('/admin/feedback', { params });
export const updateAdminFeedback = (id, data) => api.patch(`/admin/feedback/${id}`, data);
