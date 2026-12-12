import api from './axiosClient';

export const getStats = () => api.get('/admin/stats');
export const getUsers = (params) => api.get('/admin/users', { params });
export const updateUser = (id, data) => api.put(`/admin/users/${id}`, data);
export const deleteUser = (id) => api.delete(`/admin/users/${id}`);
export const bulkDeleteUsers = (userIds) => api.post('/admin/users/bulk-delete', { userIds });

