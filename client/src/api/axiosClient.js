import axios from 'axios';

export const getRefreshUrl = (apiBase = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_URL)) => {
  if (!apiBase) {
    return '/api/auth/refresh';
  }
  const cleanBase = apiBase.replace(/\/+$/, '');
  if (cleanBase.endsWith('/api')) {
    return `${cleanBase}/auth/refresh`;
  }
  return `${cleanBase}/api/auth/refresh`;
};

const axiosClient = axios.create({
  baseURL: import.meta.env?.VITE_API_URL || '/api',
  headers: {
    'Content-Type': 'application/json',
  },
});

axiosClient.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

axiosClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    const requestUrl = originalRequest?.url || '';
    const isAuthEndpoint =
      requestUrl.includes('/auth/login') ||
      requestUrl.includes('/auth/register') ||
      requestUrl.includes('/auth/refresh');

    if (error.response?.status === 401 && !isAuthEndpoint && !originalRequest?._retry) {
      originalRequest._retry = true;
      try {
        const refreshToken = localStorage.getItem('refreshToken');
        if (!refreshToken) throw new Error('No refresh token');
        const refreshUrl = getRefreshUrl();
        const res = await axios.post(refreshUrl, { refreshToken });
        const newToken = res.data?.data?.accessToken;
        if (!newToken) throw new Error('No access token returned on refresh');
        localStorage.setItem('token', newToken);
        if (res.data?.data?.refreshToken) localStorage.setItem('refreshToken', res.data.data.refreshToken);
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        return axiosClient(originalRequest);
      } catch (refreshError) {
        localStorage.removeItem('token');
        localStorage.removeItem('refreshToken');
        if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
          window.location.href = '/login';
        }
        return Promise.reject(refreshError);
      }
    }
    return Promise.reject(error);
  }
);

export default axiosClient;
