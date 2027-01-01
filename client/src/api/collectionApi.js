import api from './axiosClient';

export const getCollections = () => api.get('/collections');
export const createCollection = (data) => api.post('/collections', data);
export const updateCollection = (id, data) => api.patch(`/collections/${id}`, data);
export const deleteCollection = (id) => api.delete(`/collections/${id}`);
