import React, { lazy, Suspense } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import ProtectedRoute from './ProtectedRoute';
import AdminRoute from './AdminRoute';
import Layout from '../components/common/Layout';
import LoadingSpinner from '../components/common/LoadingSpinner';
import { useAuth } from '../context/AuthContext';
import { needsOnboarding } from '../utils/onboarding';

import LandingPage from '../pages/LandingPage';
import HomePage from '../pages/HomePage';
import LoginPage from '../pages/LoginPage';
import RegisterPage from '../pages/RegisterPage';
import ForgotPasswordPage from '../pages/ForgotPasswordPage';
import ResetPasswordPage from '../pages/ResetPasswordPage';
import VerifyEmailPage from '../pages/VerifyEmailPage';
import WelcomePage from '../pages/WelcomePage';
import NotFoundPage from '../pages/NotFoundPage';

const DashboardPage = lazy(() => import('../pages/DashboardPage'));
const DocumentsPage = lazy(() => import('../pages/DocumentsPage'));
const UploadPage = lazy(() => import('../pages/UploadPage'));
const DocumentDetailPage = lazy(() => import('../pages/DocumentDetailPage'));
const DocumentStudioPage = lazy(() => import('../pages/DocumentStudioPage'));
const SearchPage = lazy(() => import('../pages/SearchPage'));
const ChatPage = lazy(() => import('../pages/ChatPage'));
const ProfilePage = lazy(() => import('../pages/ProfilePage'));
const AdminDashboardPage = lazy(() => import('../pages/AdminDashboardPage'));
const UserManagementPage = lazy(() => import('../pages/UserManagementPage'));
const FeedbackPage = lazy(() => import('../pages/FeedbackPage'));
const AdminFeedbackPage = lazy(() => import('../pages/AdminFeedbackPage'));

const RouteFallback = () => (
  <div className="flex items-center justify-center py-20">
    <LoadingSpinner size="md" message="Loading view..." />
  </div>
);

const LazyRoute = ({ children }) => (
  <Suspense fallback={<RouteFallback />}>{children}</Suspense>
);

const HomeRoute = () => {
  const { isAuthenticated, user, loading } = useAuth();
  const hasStoredToken = (() => {
    if (typeof window === 'undefined') return false;
    try {
      return Boolean(window.localStorage.getItem('token'));
    } catch {
      return false;
    }
  })();

  if (loading && hasStoredToken) {
    return (
      <div className="h-screen w-full flex items-center justify-center bg-[#F7F4EE] dark:bg-[#0F141B]">
        <LoadingSpinner size="lg" message="Loading..." />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <LandingPage />;
  }

  if (user?.role === 'admin') {
    return <Navigate to="/admin" replace />;
  }

  if (needsOnboarding(user)) {
    return <Navigate to="/welcome" replace />;
  }

  return (
    <Layout>
      <HomePage />
    </Layout>
  );
};

const AppRoutes = () => {
  return (
    <Routes>
      <Route path="/" element={<HomeRoute />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      
      <Route element={<ProtectedRoute />}>
        <Route path="/welcome" element={<WelcomePage />} />
        <Route element={<Layout />}>
          <Route path="/dashboard" element={<LazyRoute><DashboardPage /></LazyRoute>} />
          <Route path="/documents" element={<LazyRoute><DocumentsPage /></LazyRoute>} />
          <Route path="/studio/new" element={<LazyRoute><DocumentStudioPage /></LazyRoute>} />
          <Route path="/documents/:id/edit" element={<LazyRoute><DocumentStudioPage /></LazyRoute>} />
          <Route path="/upload" element={<LazyRoute><UploadPage /></LazyRoute>} />
          <Route path="/documents/:id" element={<LazyRoute><DocumentDetailPage /></LazyRoute>} />
          <Route path="/search" element={<LazyRoute><SearchPage /></LazyRoute>} />
          <Route path="/chat" element={<LazyRoute><ChatPage /></LazyRoute>} />
          <Route path="/feedback" element={<LazyRoute><FeedbackPage /></LazyRoute>} />
          <Route path="/profile" element={<LazyRoute><ProfilePage /></LazyRoute>} />
          
          <Route element={<AdminRoute />}>
            <Route path="/admin" element={<LazyRoute><AdminDashboardPage /></LazyRoute>} />
            <Route path="/admin/users" element={<LazyRoute><UserManagementPage /></LazyRoute>} />
            <Route path="/admin/feedback" element={<LazyRoute><AdminFeedbackPage /></LazyRoute>} />
          </Route>
        </Route>
      </Route>
      
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
};

export default AppRoutes;
