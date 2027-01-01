import api from './axiosClient';

export const getCurrentWorkspace = () => api.get('/workspaces/current');
export const getWorkspaceStorage = () => api.get('/workspaces/current/storage');
