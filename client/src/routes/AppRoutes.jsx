import React from 'react';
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
import DashboardPage from '../pages/DashboardPage';
import DocumentsPage from '../pages/DocumentsPage';
import UploadPage from '../pages/UploadPage';
import DocumentDetailPage from '../pages/DocumentDetailPage';
import SearchPage from '../pages/SearchPage';
import ChatPage from '../pages/ChatPage';
import ProfilePage from '../pages/ProfilePage';
import AdminDashboardPage from '../pages/AdminDashboardPage';
import UserManagementPage from '../pages/UserManagementPage';
import FeedbackPage from '../pages/FeedbackPage';
import AdminFeedbackPage from '../pages/AdminFeedbackPage';
import NotFoundPage from '../pages/NotFoundPage';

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
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/documents" element={<DocumentsPage />} />
          <Route path="/upload" element={<UploadPage />} />
          <Route path="/documents/:id" element={<DocumentDetailPage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/chat" element={<ChatPage />} />
          <Route path="/feedback" element={<FeedbackPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          
          <Route element={<AdminRoute />}>
            <Route path="/admin" element={<AdminDashboardPage />} />
            <Route path="/admin/users" element={<UserManagementPage />} />
            <Route path="/admin/feedback" element={<AdminFeedbackPage />} />
          </Route>
        </Route>
      </Route>
      
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
};

export default AppRoutes;
