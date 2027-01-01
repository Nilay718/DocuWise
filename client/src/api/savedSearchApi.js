import api from './axiosClient';

export const getSavedSearches = () => api.get('/saved-searches');
export const createSavedSearch = (data) => api.post('/saved-searches', data);
export const updateSavedSearch = (id, data) => api.patch(`/saved-searches/${id}`, data);
export const deleteSavedSearch = (id) => api.delete(`/saved-searches/${id}`);
