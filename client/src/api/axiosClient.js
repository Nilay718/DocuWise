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

let inFlightRefreshPromise = null;

const isTransientRefreshFailure = (err) => {
  const status = err?.response?.status;
  if (typeof status === 'number') {
    return status >= 500 || status === 429;
  }
  const transientCodes = ['ECONNABORTED', 'ERR_NETWORK', 'ETIMEDOUT', 'ECONNRESET', 'ENOTFOUND'];
  if (transientCodes.includes(err?.code)) {
    return true;
  }
  // Axios transport failures (network drop) carry isAxiosError/request without an HTTP response
  return Boolean(err?.isAxiosError && !err?.response);
};

const clearAuthAndRedirect = () => {
  localStorage.removeItem('token');
  localStorage.removeItem('refreshToken');
  if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
    window.location.href = '/login';
  }
};

const executeSingleRefresh = async () => {
  if (!inFlightRefreshPromise) {
    inFlightRefreshPromise = (async () => {
      try {
        const refreshToken = localStorage.getItem('refreshToken');
        if (!refreshToken) {
          const missingErr = new Error('No refresh token');
          missingErr.isCredentialRejection = true;
          throw missingErr;
        }

        const refreshUrl = getRefreshUrl();
        const res = await axios.post(refreshUrl, { refreshToken });
        const newToken = res.data?.data?.accessToken;
        if (!newToken) {
          const invalidPayloadErr = new Error('No access token returned on refresh');
          invalidPayloadErr.isCredentialRejection = true;
          throw invalidPayloadErr;
        }

        localStorage.setItem('token', newToken);
        if (res.data?.data?.refreshToken) {
          localStorage.setItem('refreshToken', res.data.data.refreshToken);
        }
        return newToken;
      } catch (refreshError) {
        // Clear stored session once ONLY on confirmed invalid/revoked credentials; preserve tokens on transient outages
        if (refreshError?.isCredentialRejection || !isTransientRefreshFailure(refreshError)) {
          clearAuthAndRedirect();
        }
        throw refreshError;
      }
    })().finally(() => {
      inFlightRefreshPromise = null;
    });
  }
  return inFlightRefreshPromise;
};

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
        const newToken = await executeSingleRefresh();
        originalRequest.headers = originalRequest.headers || {};
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        return axiosClient(originalRequest);
      } catch (refreshError) {
        return Promise.reject(refreshError);
      }
    }
    return Promise.reject(error);
  }
);

export default axiosClient;
