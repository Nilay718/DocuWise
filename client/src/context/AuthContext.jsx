import React, { createContext, useState, useEffect, useContext } from 'react';
import { authApi } from '../api/authApi';

const AuthContext = createContext();
const USER_CACHE_KEY = 'docuwise_user_cache_v1';

const readCachedUser = () => {
  try {
    const raw = sessionStorage.getItem(USER_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const writeCachedUser = (u) => {
  try {
    if (u) {
      sessionStorage.setItem(USER_CACHE_KEY, JSON.stringify(u));
    } else {
      sessionStorage.removeItem(USER_CACHE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
};

export const useAuth = () => useContext(AuthContext);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    checkAuth();
  }, []);

  const checkAuth = async () => {
    const token = localStorage.getItem('token');
    if (!token) {
      writeCachedUser(null);
      setLoading(false);
      return;
    }
    try {
      const { data } = await authApi.getMe();
      // getMe controller: success('...', req.user) → { success, data: <user object> }
      setUser(data.data);
      writeCachedUser(data.data);
    } catch (error) {
      const status = error?.response?.status;
      if (status === 401 || status === 403) {
        localStorage.removeItem('token');
        localStorage.removeItem('refreshToken');
        writeCachedUser(null);
      } else {
        const cached = readCachedUser();
        if (cached) {
          setUser(cached);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const login = async (email, password) => {
    const { data } = await authApi.login(email, password);
    // Server returns: { success, data: { user, accessToken, refreshToken } }
    localStorage.setItem('token', data.data.accessToken);
    if (data.data.refreshToken) localStorage.setItem('refreshToken', data.data.refreshToken);
    setUser(data.data.user);
    writeCachedUser(data.data.user);
    return data;
  };

  const register = async (name, email, password) => {
    const { data } = await authApi.register(name, email, password);
    if (data?.data?.accessToken && !data?.data?.verificationRequired) {
      localStorage.setItem('token', data.data.accessToken);
      if (data.data.refreshToken) localStorage.setItem('refreshToken', data.data.refreshToken);
      setUser(data.data.user);
      writeCachedUser(data.data.user);
    } else {
      localStorage.removeItem('token');
      localStorage.removeItem('refreshToken');
      writeCachedUser(null);
      setUser(null);
    }
    return data;
  };

  const logout = async () => {
    try {
      await authApi.logout();
    } catch (_err) {
      // Ignore logout request errors while clearing local auth state
    }
    localStorage.removeItem('token');
    localStorage.removeItem('refreshToken');
    writeCachedUser(null);
    try {
      sessionStorage.removeItem('docuwise_upload_tracker_v1');
    } catch {
      // Ignore storage cleanup errors
    }
    setUser(null);
  };

  const value = {
    user,
    setUser,
    loading,
    isAuthenticated: !!user,
    login,
    register,
    logout
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};
