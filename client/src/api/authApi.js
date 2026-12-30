import axiosClient from './axiosClient';

export const authApi = {
  login: (email, password) => axiosClient.post('/auth/login', { email, password }),
  register: (name, email, password) => axiosClient.post('/auth/register', { name, email, password }),
  getMe: () => axiosClient.get('/auth/me'),
  logout: () => {
    const refreshToken = typeof localStorage !== 'undefined' ? localStorage.getItem('refreshToken') : null;
    return axiosClient.post('/auth/logout', refreshToken ? { refreshToken } : {});
  },
  forgotPassword: (email) => axiosClient.post('/auth/forgot-password', { email }),
  resetPassword: (token, newPassword) => axiosClient.post('/auth/reset-password', { token, newPassword }),
  requestVerification: (email) => axiosClient.post('/auth/request-verification', email ? { email } : {}),
  verifyEmail: (token) => axiosClient.post('/auth/verify-email', { token }),
};
