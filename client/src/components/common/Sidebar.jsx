import React from 'react';
import { NavLink, Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import {
  Home,
  LayoutDashboard,
  Files,
  UploadCloud,
  Search,
  MessageSquare,
  Settings,
  Users,
  LogOut,
  LifeBuoy,
  Inbox,
  Edit3,
} from 'lucide-react';
import BrandMark from './BrandMark';

const Sidebar = ({ isOpen, onClose }) => {
  const { user, logout } = useAuth();

  const navItems = [
    { name: 'Home', path: '/', icon: Home },
    { name: 'Dashboard', path: '/dashboard', icon: LayoutDashboard },
    { name: 'Documents', path: '/documents', icon: Files },
    { name: 'Studio', path: '/studio/new', icon: Edit3 },
    { name: 'Upload', path: '/upload', icon: UploadCloud },
    { name: 'Search', path: '/search', icon: Search },
    { name: 'AI Chat', path: '/chat', icon: MessageSquare },
    { name: 'Feedback', path: '/feedback', icon: LifeBuoy },
  ];

  const visibleNavItems = user?.role === 'admin'
    ? navItems.filter((item) => item.path !== '/')
    : navItems;

  const adminItems = [
    { name: 'Admin Panel', path: '/admin', icon: Settings },
    { name: 'Users', path: '/admin/users', icon: Users },
    { name: 'Feedback Inbox', path: '/admin/feedback', icon: Inbox },
  ];

  const NavLinkItem = ({ item }) => {
    const Icon = item.icon;
    return (
      <NavLink
        to={item.path}
        onClick={onClose}
        end={item.path === '/' || item.path === '/dashboard' || item.path === '/admin'}
        className={({ isActive }) =>
          `flex items-center justify-between h-9 px-3 text-sm rounded-lg transition-[color,background-color,border-color] duration-150 ${
            isActive
              ? 'bg-[#FDFBF7] text-[#1F1B16] font-medium border border-[#1F1B16]/10 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:bg-[#161D27] dark:text-[#E8EDF4] dark:border-[#E6EBF2]/12 dark:shadow-[0_1px_2px_rgba(0,0,0,0.2)]'
              : 'text-[#5E554A] hover:bg-[#E7E0D3]/60 hover:text-[#1F1B16] border border-transparent dark:text-[#A5B1C2] dark:hover:bg-[#232E3F] dark:hover:text-[#E8EDF4]'
          }`
        }
      >
        {({ isActive }) => (
          <>
            <span className="flex items-center gap-2.5 min-w-0">
              <span className="w-4 flex items-center justify-center flex-shrink-0">
                <Icon
                  className={`h-4 w-4 ${isActive ? 'text-[#1E40AF] dark:text-[#7FA4F0]' : 'text-[#7B7266] dark:text-[#7D8A9C]'}`}
                  strokeWidth={1.5}
                />
              </span>
              <span className="truncate">{item.name}</span>
            </span>
            {isActive && <span className="w-1.5 h-1.5 rounded-full bg-[#1E40AF] dark:bg-[#7FA4F0] flex-shrink-0" />}
          </>
        )}
      </NavLink>
    );
  };

  return (
    <>
      {/* Mobile overlay */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-[#1F1B16]/40 dark:bg-black/60 lg:hidden"
          onClick={onClose}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-[#EFE9DF] dark:bg-[#141B24] border-r border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 text-[#1F1B16] dark:text-[#E8EDF4] transform transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] lg:translate-x-0 lg:static lg:inset-auto flex flex-col ${
          isOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Logo */}
        <div className="h-14 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex-shrink-0">
          <Link
            to={user?.role === 'admin' ? '/admin' : '/'}
            onClick={() => onClose?.()}
            aria-label={user?.role === 'admin' ? 'DocuWise Admin Dashboard' : 'DocuWise Home'}
            className="flex items-center w-full h-full px-5 cursor-pointer hover:bg-[#E7E0D3]/60 dark:hover:bg-[#232E3F] transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#1E40AF]/30 dark:focus-visible:ring-[#6B93EA]/40"
          >
            <BrandMark />
          </Link>
        </div>

        {/* Navigation */}
        <nav className="flex-1 overflow-y-auto px-3 py-4">
          <div>
            <p className="px-3 text-xs font-medium text-[#7B7266] dark:text-[#7D8A9C] mb-2">Workspace</p>
            <div className="space-y-1">
              {visibleNavItems.map((item) => (
                <NavLinkItem key={item.path} item={item} />
              ))}
            </div>
          </div>

          {user?.role === 'admin' && (
            <div className="mt-6">
              <p className="px-3 text-xs font-medium text-[#7B7266] dark:text-[#7D8A9C] mb-2">Administration</p>
              <div className="space-y-1">
                {adminItems.map((item) => (
                  <NavLinkItem key={item.path} item={item} />
                ))}
              </div>
            </div>
          )}
        </nav>

        {/* User profile & Logout */}
        <div className="p-3 border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#E8E1D5]/60 dark:bg-[#10161E]">
          <div className="flex items-center justify-between gap-2">
            <Link
              to="/profile"
              onClick={onClose}
              className="flex items-center gap-2.5 min-w-0 flex-1 rounded-lg px-1.5 py-1 hover:bg-[#FDFBF7]/70 dark:hover:bg-[#1C2533] transition-colors duration-150"
            >
              <div className="h-8 w-8 rounded-lg bg-[#1F1B16] dark:bg-[#243248] flex items-center justify-center text-[#FDFBF7] dark:text-[#E8EDF4] text-xs font-medium flex-shrink-0">
                {user?.name?.charAt(0).toUpperCase() || 'U'}
              </div>
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">{user?.name}</p>
                <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C] truncate">{user?.email}</p>
              </div>
            </Link>
            <button
              onClick={logout}
              className="p-2 text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4] rounded-lg hover:bg-[#FDFBF7]/80 dark:hover:bg-[#1C2533] transition-colors duration-150 flex-shrink-0"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>
        </div>
      </aside>
    </>
  );
};

export default Sidebar;
