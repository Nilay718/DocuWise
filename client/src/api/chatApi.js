import api from './axiosClient';

export const createSession = (data) => api.post('/chat/sessions', data);
export const getSessions = () => api.get('/chat/sessions');
export const getSession = (id) => api.get(`/chat/sessions/${id}`);
export const updateSession = (id, data) => api.patch(`/chat/sessions/${id}`, data);
export const deleteSession = (id) => api.delete(`/chat/sessions/${id}`);
const buildBrowserTimeContext = () => {
  try {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const locale = typeof navigator !== 'undefined' ? navigator.language : undefined;
    const ctx = {};
    if (typeof timeZone === 'string' && timeZone.trim()) ctx.timeZone = timeZone.trim();
    if (typeof locale === 'string' && locale.trim()) ctx.locale = locale.trim();
    return Object.keys(ctx).length > 0 ? ctx : undefined;
  } catch {
    return undefined;
  }
};

export const sendMessage = (id, data = {}) => {
  const timeContext = data.timeContext || buildBrowserTimeContext();
  return api.post(`/chat/sessions/${id}/messages`, {
    ...data,
    ...(timeContext ? { timeContext } : {}),
  });
};
