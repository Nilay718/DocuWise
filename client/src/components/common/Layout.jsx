import React, { useState, useEffect, useRef } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Menu, Bell, Check, XCircle, LifeBuoy,
  MessageSquare, RefreshCw, Trash2, Loader2, CheckCheck, Search,
} from 'lucide-react';
import Sidebar from './Sidebar';
import FeedbackModal from '../feedback/FeedbackModal';
import GlobalQuickSearchModal from './GlobalQuickSearchModal';
import { isEditableElement } from '../../utils/fileFormatUtils';
import Button from './Button';
import ThemeToggle from './ThemeToggle';
import {
  getNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  deleteNotification,
  clearReadNotifications,
  deleteAllNotifications,
} from '../../api/notificationApi';
import { useAuth } from '../../context/AuthContext';
import toast from 'react-hot-toast';

const Layout = ({ children }) => {
  const { user } = useAuth();
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [isGlobalFeedbackOpen, setIsGlobalFeedbackOpen] = useState(false);
  const [isQuickSearchOpen, setIsQuickSearchOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loadingNotifs, setLoadingNotifs] = useState(false);
  const [showDeleteAllConfirm, setShowDeleteAllConfirm] = useState(false);
  const [isDeletingAll, setIsDeletingAll] = useState(false);

  const isPollingRef = useRef(false);
  const location = useLocation();
  const navigate = useNavigate();

  const fetchNotificationData = async (silent = false) => {
    if (!user?._id) return;
    if (silent && isPollingRef.current) return;
    if (silent) isPollingRef.current = true;
    else setLoadingNotifs(true);

    try {
      const res = await getNotifications({ limit: 30 });
      const data = res.data?.data || {};
      setNotifications(data.notifications || []);
      setUnreadCount(typeof data.unreadCount === 'number' ? data.unreadCount : 0);
    } catch (error) {
      if (!silent) {
        console.error('Failed to load notifications', error);
      }
    } finally {
      if (silent) isPollingRef.current = false;
      else setLoadingNotifs(false);
    }
  };

  useEffect(() => {
    if (!user?._id) {
      setNotifications([]);
      setUnreadCount(0);
      return;
    }
    fetchNotificationData();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      fetchNotificationData(true);
    }, 30000);
    return () => clearInterval(interval);
  }, [user?._id]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        if (isEditableElement(e.target) && !isQuickSearchOpen) {
          return;
        }
        e.preventDefault();
        setIsNotificationsOpen(false);
        setIsQuickSearchOpen((prev) => !prev);
        return;
      }
      if (e.key === 'Escape' && isNotificationsOpen) {
        setIsNotificationsOpen(false);
        setShowDeleteAllConfirm(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isNotificationsOpen, isQuickSearchOpen]);

  const handleMarkAsRead = async (id, e) => {
    if (e) e.stopPropagation();
    setNotifications(prev => prev.map(n => n._id === id ? { ...n, isRead: true } : n));
    setUnreadCount(prev => Math.max(0, prev - 1));

    try {
      const res = await markNotificationAsRead(id);
      if (typeof res.data?.data?.unreadCount === 'number') {
        setUnreadCount(res.data.data.unreadCount);
      }
    } catch {
      fetchNotificationData(true);
    }
  };

  const handleMarkAllAsRead = async () => {
    setNotifications(prev => prev.map(n => ({ ...n, isRead: true })));
    setUnreadCount(0);

    try {
      await markAllNotificationsAsRead();
      toast.success('All notifications marked as read');
    } catch {
      fetchNotificationData(true);
    }
  };

  const handleDeleteNotification = async (id, e) => {
    if (e) e.stopPropagation();
    const target = notifications.find(n => n._id === id);
    const wasUnread = target && !target.isRead;

    setNotifications(prev => prev.filter(n => n._id !== id));
    if (wasUnread) {
      setUnreadCount(prev => Math.max(0, prev - 1));
    }

    try {
      const res = await deleteNotification(id);
      if (typeof res.data?.data?.unreadCount === 'number') {
        setUnreadCount(res.data.data.unreadCount);
      }
    } catch {
      toast.error('Failed to delete notification');
      fetchNotificationData(true);
    }
  };

  const handleClearRead = async () => {
    setNotifications(prev => prev.filter(n => !n.isRead));

    try {
      await clearReadNotifications();
      toast.success('Read notifications cleared');
    } catch {
      toast.error('Failed to clear read notifications');
      fetchNotificationData(true);
    }
  };

  const handleDeleteAll = async () => {
    setIsDeletingAll(true);
    try {
      await deleteAllNotifications();
      setNotifications([]);
      setUnreadCount(0);
      setShowDeleteAllConfirm(false);
      toast.success('All notifications deleted');
    } catch {
      toast.error('Failed to delete all notifications');
      fetchNotificationData(true);
    } finally {
      setIsDeletingAll(false);
    }
  };

  const handleNotificationClick = async (notif) => {
    if (!notif.isRead) {
      handleMarkAsRead(notif._id);
    }
    setIsNotificationsOpen(false);

    if (notif.link) {
      navigate(notif.link);
    } else if (notif.referenceType === 'document' && notif.referenceId) {
      navigate(`/documents/${notif.referenceId}`);
    } else if (notif.referenceType === 'feedback') {
      navigate(user?.role === 'admin' ? '/admin/feedback' : '/feedback');
    }
  };

  const getNotificationIcon = (type) => {
    switch (type) {
      case 'feedback_submitted':
        return (
          <div className="w-8 h-8 rounded-lg bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E2E4A] dark:text-[#7FA4F0] flex items-center justify-center flex-shrink-0">
            <LifeBuoy className="h-4 w-4" strokeWidth={1.5} />
          </div>
        );
      case 'feedback_status_changed':
        return (
          <div className="w-8 h-8 rounded-lg bg-[#EFE9DF] text-[#5E554A] dark:bg-[#1C2533] dark:text-[#A5B1C2] flex items-center justify-center flex-shrink-0">
            <RefreshCw className="h-4 w-4" strokeWidth={1.5} />
          </div>
        );
      case 'feedback_replied':
        return (
          <div className="w-8 h-8 rounded-lg bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E2E4A] dark:text-[#7FA4F0] flex items-center justify-center flex-shrink-0">
            <MessageSquare className="h-4 w-4" strokeWidth={1.5} />
          </div>
        );
      case 'document_processed':
        return (
          <div className="w-8 h-8 rounded-lg bg-[#ECFDF3] text-[#15803D] dark:bg-[#132920] dark:text-[#5CD693] flex items-center justify-center flex-shrink-0">
            <Check className="h-4 w-4" strokeWidth={1.5} />
          </div>
        );
      case 'document_failed':
        return (
          <div className="w-8 h-8 rounded-lg bg-[#FEF2F2] text-[#B91C1C] dark:bg-[#2C1619] dark:text-[#F88B8B] flex items-center justify-center flex-shrink-0">
            <XCircle className="h-4 w-4" strokeWidth={1.5} />
          </div>
        );
      default:
        return (
          <div className="w-8 h-8 rounded-lg bg-[#EFE9DF] text-[#7B7266] dark:bg-[#1C2533] dark:text-[#7D8A9C] flex items-center justify-center flex-shrink-0">
            <Bell className="h-4 w-4" strokeWidth={1.5} />
          </div>
        );
    }
  };

  const getPageTitle = () => {
    const path = location.pathname;
    if (path === '/') return 'Home';
    if (path === '/dashboard') return 'Dashboard';
    if (path === '/studio/new') return 'New document · Studio';
    if (/^\/documents\/[^/]+\/edit/.test(path)) return 'Document Studio';
    if (path.startsWith('/documents')) return 'Documents';
    if (path === '/upload') return 'Upload documents';
    if (path === '/search') return 'Search';
    if (path === '/chat') return 'AI Assistant';
    if (path === '/feedback') return 'Feedback & support';
    if (path === '/profile') return 'Profile';
    if (path === '/admin/feedback') return 'Feedback inbox';
    if (path === '/admin/users') return 'User management';
    if (path.startsWith('/admin')) return 'Administration';
    return '';
  };

  const hasReadNotifications = notifications.some(n => n.isRead);

  return (
    <div className="flex h-screen w-full max-w-full overflow-hidden bg-[#F7F4EE] text-[#1F1B16] dark:bg-[#0F141B] dark:text-[#E8EDF4]">
      <Sidebar isOpen={isSidebarOpen} onClose={() => setIsSidebarOpen(false)} />

      <div className="flex-1 flex flex-col min-w-0 w-full overflow-hidden">
        {/* Top Header */}
        <header className="bg-[#FDFBF7] dark:bg-[#161D27] border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 h-14 flex items-center justify-between px-4 sm:px-6 lg:px-8 z-10 flex-shrink-0">
          <div className="flex items-center min-w-0">
            <button
              onClick={() => setIsSidebarOpen(true)}
              className="p-2 -ml-2 mr-2 text-[#5E554A] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4] lg:hidden focus:outline-none rounded-lg hover:bg-[#EFE9DF] dark:hover:bg-[#1C2533] transition-colors duration-150"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" strokeWidth={1.5} />
            </button>
            <h1 className="text-sm sm:text-base font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">{getPageTitle()}</h1>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 relative">
            {/* Global Quick Search Trigger (Ctrl/Cmd + K) */}
            <button
              type="button"
              onClick={() => setIsQuickSearchOpen(true)}
              className="inline-flex items-center gap-2 px-2.5 sm:px-3 h-8 text-xs text-[#5E554A] bg-[#EFE9DF]/70 hover:bg-[#EFE9DF] hover:text-[#1F1B16] border border-[#1F1B16]/10 dark:text-[#A5B1C2] dark:bg-[#1C2533] dark:hover:bg-[#232E3F] dark:hover:text-[#E8EDF4] dark:border-[#E6EBF2]/12 rounded-lg transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E40AF]/30"
              aria-label="Quick search documents (Ctrl+K)"
              title="Quick search (Ctrl+K)"
            >
              <Search className="h-3.5 w-3.5 text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} />
              <span className="hidden sm:inline font-medium">Quick search</span>
              <kbd className="hidden md:inline-block px-1.5 py-0.5 font-mono text-[10px] rounded bg-[#FDFBF7] dark:bg-[#0F141B] border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 text-[#7B7266] dark:text-[#7D8A9C]">
                Ctrl+K
              </kbd>
            </button>

            <ThemeToggle />

            {/* Quick Feedback Button */}
            <button
              onClick={() => setIsGlobalFeedbackOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 h-8 text-xs font-medium text-[#5E554A] bg-[#EFE9DF]/80 hover:bg-[#EFE9DF] hover:text-[#1F1B16] border border-[#1F1B16]/8 dark:text-[#A5B1C2] dark:bg-[#1C2533] dark:hover:bg-[#232E3F] dark:hover:text-[#E8EDF4] dark:border-[#E6EBF2]/10 rounded-lg transition-colors duration-150 focus:outline-none"
              title="Report a bug or suggestion"
            >
              <LifeBuoy className="h-4 w-4 text-[#1E40AF] dark:text-[#7FA4F0]" strokeWidth={1.5} />
              <span className="hidden sm:inline">Feedback</span>
            </button>

            {/* Notification Bell */}
            <button
              className="h-8 w-8 inline-flex items-center justify-center text-[#5E554A] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4] relative focus:outline-none rounded-lg hover:bg-[#EFE9DF] dark:hover:bg-[#1C2533] transition-colors duration-150"
              onClick={() => setIsNotificationsOpen(!isNotificationsOpen)}
              aria-label="Notifications"
              aria-haspopup="true"
              aria-expanded={isNotificationsOpen}
            >
              <Bell className="h-4 w-4" strokeWidth={1.5} />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 inline-flex items-center justify-center min-w-[16px] h-4 px-1 font-mono text-[10px] font-medium leading-none text-[#FDFBF7] bg-[#1E40AF] dark:bg-[#3B63B8] rounded-md border border-[#FDFBF7] dark:border-[#161D27] tabular-nums">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>

            {/* Notification Dropdown Panel */}
            {isNotificationsOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setIsNotificationsOpen(false)}
                />
                <div className="absolute right-0 top-10 mt-1 w-80 sm:w-96 bg-[#FDFBF7] dark:bg-[#161D27] rounded-2xl shadow-[0_8px_24px_rgba(31,27,22,0.1)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 z-50 overflow-hidden flex flex-col max-h-[80vh] animate-fadeIn">
                  {/* Panel Header */}
                  <div className="px-4 py-3 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex justify-between items-center bg-[#F7F4EE] dark:bg-[#1C2533]">
                    <div className="flex items-center gap-2">
                      <h3 className="font-medium text-[#1F1B16] dark:text-[#E8EDF4] text-sm">Notifications</h3>
                      {unreadCount > 0 && (
                        <span className="bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E2E4A] dark:text-[#7FA4F0] font-mono text-xs px-2 py-0.5 rounded-md border border-[#1E40AF]/20 dark:border-[#7FA4F0]/25 tabular-nums">
                          {unreadCount} unread
                        </span>
                      )}
                    </div>
                    {unreadCount > 0 && (
                      <button
                        onClick={handleMarkAllAsRead}
                        className="text-xs text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5] font-medium flex items-center gap-1 transition-colors duration-150"
                        title="Mark all as read"
                      >
                        <CheckCheck className="h-3.5 w-3.5" strokeWidth={1.5} /> Mark all read
                      </button>
                    )}
                  </div>

                  {/* Panel Sub-actions Bar */}
                  {notifications.length > 0 && (
                    <div className="px-4 py-2 bg-[#EFE9DF]/50 dark:bg-[#1C2533]/60 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex items-center justify-between text-xs text-[#5E554A] dark:text-[#A5B1C2]">
                      <div>
                        {hasReadNotifications && (
                          <button
                            onClick={handleClearRead}
                            className="hover:text-[#1F1B16] dark:hover:text-[#E8EDF4] transition-colors duration-150"
                            title="Remove read notifications"
                          >
                            Clear read
                          </button>
                        )}
                      </div>
                      <button
                        onClick={() => setShowDeleteAllConfirm(true)}
                        className="text-[#B91C1C] hover:text-[#991B1B] dark:text-[#F88B8B] dark:hover:text-[#FCA5A5] transition-colors duration-150 font-medium ml-auto"
                        title="Delete all notifications"
                      >
                        Delete all
                      </button>
                    </div>
                  )}

                  {/* Panel Content */}
                  <div className="overflow-y-auto flex-1 divide-y divide-[#1F1B16]/8 dark:divide-[#E6EBF2]/10">
                    {loadingNotifs && notifications.length === 0 ? (
                      <div className="p-8 text-center flex items-center justify-center text-[#7B7266] dark:text-[#7D8A9C]">
                        <Loader2 className="h-5 w-5 animate-spin text-[#1E40AF] dark:text-[#7FA4F0]" strokeWidth={1.5} />
                      </div>
                    ) : notifications.length === 0 ? (
                      <div className="p-8 text-center flex flex-col items-center justify-center text-[#5E554A] dark:text-[#A5B1C2]">
                        <Bell className="h-7 w-7 text-[#7B7266] dark:text-[#7D8A9C] mb-3" strokeWidth={1.5} />
                        <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">No notifications</p>
                        <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C] mt-1 max-w-[240px] leading-relaxed">
                          Document processing updates and feedback replies will appear here.
                        </p>
                      </div>
                    ) : (
                      notifications.map(notif => (
                        <div
                          key={notif._id}
                          onClick={() => handleNotificationClick(notif)}
                          className={`p-3.5 hover:bg-[#EFE9DF]/45 dark:hover:bg-[#1C2533]/70 cursor-pointer transition-colors duration-150 group relative flex gap-3 ${
                            !notif.isRead ? 'bg-[#EEF2FA]/50 dark:bg-[#1E2E4A]/45' : ''
                          }`}
                        >
                          {getNotificationIcon(notif.type)}
                          <div className="flex-1 min-w-0 pr-12">
                            <div className="flex items-center gap-1.5">
                              <p className={`text-xs font-medium truncate ${!notif.isRead ? 'text-[#1F1B16] dark:text-[#E8EDF4]' : 'text-[#5E554A] dark:text-[#A5B1C2]'}`}>
                                {notif.title}
                              </p>
                              {!notif.isRead && (
                                <span className="w-1.5 h-1.5 bg-[#1E40AF] dark:bg-[#7FA4F0] rounded-full flex-shrink-0" />
                              )}
                            </div>
                            <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] mt-0.5 line-clamp-2 leading-relaxed">
                              {notif.message}
                            </p>
                            <p className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] mt-1 tabular-nums">
                              {new Date(notif.createdAt).toLocaleString(undefined, {
                                month: 'short',
                                day: 'numeric',
                                hour: 'numeric',
                                minute: '2-digit',
                              })}
                            </p>
                          </div>

                          {/* Quick item actions */}
                          <div className="absolute right-2.5 top-3 flex items-center gap-1 opacity-70 group-hover:opacity-100 transition-opacity duration-150">
                            {!notif.isRead && (
                              <button
                                onClick={(e) => handleMarkAsRead(notif._id, e)}
                                className="p-1 text-[#7B7266] hover:text-[#1E40AF] hover:bg-[#EEF2FA] dark:text-[#7D8A9C] dark:hover:text-[#7FA4F0] dark:hover:bg-[#1E2E4A] rounded transition-colors duration-150"
                                title="Mark as read"
                                aria-label="Mark as read"
                              >
                                <Check className="h-3.5 w-3.5" strokeWidth={1.5} />
                              </button>
                            )}
                            <button
                              onClick={(e) => handleDeleteNotification(notif._id, e)}
                              className="p-1 text-[#7B7266] hover:text-[#B91C1C] hover:bg-[#FEF2F2] dark:text-[#7D8A9C] dark:hover:text-[#F88B8B] dark:hover:bg-[#2C1619] rounded transition-colors duration-150"
                              title="Delete notification"
                              aria-label="Delete notification"
                            >
                              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </header>

        {/* Main Content Area */}
        <main className="flex-1 relative overflow-y-auto overflow-x-hidden focus:outline-none bg-[#F7F4EE] dark:bg-[#0F141B] p-3.5 sm:p-6 lg:p-8">
          <div className="max-w-[1440px] mx-auto w-full min-w-0">
            {children || <Outlet />}
          </div>
        </main>
      </div>

      {/* Global Quick Search Modal (Ctrl/Cmd + K) */}
      <GlobalQuickSearchModal
        isOpen={isQuickSearchOpen}
        onClose={() => setIsQuickSearchOpen(false)}
      />

      {/* Global Feedback Modal */}
      <FeedbackModal
        isOpen={isGlobalFeedbackOpen}
        onClose={() => setIsGlobalFeedbackOpen(false)}
      />

      {/* Delete All Notifications Confirmation Modal */}
      {showDeleteAllConfirm && (
        <div
          className="fixed inset-0 z-50 bg-[#1F1B16]/45 dark:bg-black/65 flex items-center justify-center p-4"
          onClick={() => !isDeletingAll && setShowDeleteAllConfirm(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Delete all notifications?"
            className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl p-6 max-w-sm w-full shadow-[0_8px_24px_rgba(31,27,22,0.12)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 mb-2">
              <div className="h-9 w-9 rounded-lg bg-[#FEF2F2] border border-[#B91C1C]/20 dark:bg-[#2C1619] dark:border-[#F87171]/25 flex items-center justify-center flex-shrink-0 text-[#B91C1C] dark:text-[#F88B8B]">
                <Trash2 className="h-4 w-4" strokeWidth={1.5} />
              </div>
              <h3 className="font-medium text-[#1F1B16] dark:text-[#E8EDF4] text-base">Delete all notifications?</h3>
            </div>
            <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-2 leading-relaxed">
              This removes all notifications permanently. Your feedback tickets and uploaded documents are not affected.
            </p>
            <div className="flex gap-2.5 mt-5 justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowDeleteAllConfirm(false)}
                disabled={isDeletingAll}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={handleDeleteAll}
                isLoading={isDeletingAll}
              >
                Delete all
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Layout;
