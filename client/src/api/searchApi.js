import api from './axiosClient';

export const search = (params) => api.get('/search', { params });
