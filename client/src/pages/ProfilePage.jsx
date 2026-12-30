import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { User, Shield, Calendar, Lock, Save, Loader, Eye, EyeOff, MailCheck, AlertCircle } from 'lucide-react';
import Card from '../components/common/Card';
import Button from '../components/common/Button';
import api from '../api/axiosClient';
import { authApi } from '../api/authApi';
import { MIN_PASSWORD_LENGTH, validatePasswordUpdate } from '../utils/authValidation';
import toast from 'react-hot-toast';

const ProfilePage = () => {
  const { user, setUser, logout } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState(user?.name || '');
  const [email, setEmail] = useState(user?.email || '');
  const [saving, setSaving] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPw, setChangingPw] = useState(false);
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [sendingVerification, setSendingVerification] = useState(false);
  const [verificationRequested, setVerificationRequested] = useState(false);

  const getInitials = (n) => (n ? n.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2) : 'U');

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    if (!name.trim()) return toast.error('Name is required');
    setSaving(true);
    try {
      const res = await api.put('/users/profile', { name, email });
      const updated = res.data?.data;
      if (setUser) {
        setUser(prev => ({
          ...prev,
          ...(updated && typeof updated === 'object' ? updated : {}),
          name: updated?.name || name,
          email: updated?.email || email,
        }));
      }
      toast.success('Profile updated');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update profile');
    }
    setSaving(false);
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    const check = validatePasswordUpdate({ newPassword, confirmPassword });
    if (!check.valid) return toast.error(check.error);
    setChangingPw(true);
    try {
      await api.put('/users/password', { currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.success('Password updated. Please sign in again.');
      if (logout) {
        await logout();
        navigate('/login', { replace: true });
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to change password');
    }
    setChangingPw(false);
  };

  const handleRequestVerification = async () => {
    if (!user?.email) return;
    setSendingVerification(true);
    try {
      await authApi.requestVerification(user.email);
      setVerificationRequested(true);
      toast.success('Verification request submitted');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to request email verification');
    } finally {
      setSendingVerification(false);
    }
  };

  const pwStrength = (pw) => {
    if (!pw) return { label: '', color: '', scale: 0 };
    let score = 0;
    if (pw.length >= MIN_PASSWORD_LENGTH) score++;
    if (pw.length >= 12) score++;
    if (/[A-Z]/.test(pw)) score++;
    if (/[0-9]/.test(pw)) score++;
    if (/[^A-Za-z0-9]/.test(pw)) score++;
    const levels = [
      { label: 'Very weak', color: 'bg-[#DC2626] dark:bg-[#F87171]', scale: 0.2 },
      { label: 'Weak', color: 'bg-[#D97706] dark:bg-[#F59E0B]', scale: 0.4 },
      { label: 'Fair', color: 'bg-[#CA8A04] dark:bg-[#EAB308]', scale: 0.6 },
      { label: 'Strong', color: 'bg-[#16A34A] dark:bg-[#34D399]', scale: 0.8 },
      { label: 'Very strong', color: 'bg-[#15803D] dark:bg-[#34D399]', scale: 1 },
    ];
    return levels[Math.min(score, 4)];
  };

  const strength = pwStrength(newPassword);

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Profile</h2>

      {/* User Info Card */}
      <Card className="p-6">
        <div className="flex flex-col sm:flex-row sm:items-center gap-5">
          <div className="h-16 w-16 rounded-xl bg-[#1F1B16] dark:bg-[#243248] flex items-center justify-center text-[#FDFBF7] dark:text-[#E8EDF4] text-lg font-medium flex-shrink-0">
            {getInitials(user?.name)}
          </div>
          <div>
            <h3 className="text-lg font-medium text-[#1F1B16] dark:text-[#E8EDF4]">{user?.name}</h3>
            <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2]">{user?.email}</p>
            <div className="flex flex-wrap items-center gap-3 mt-2.5">
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-medium ${
                  user?.role === 'admin'
                    ? 'bg-[#EEF2FA] text-[#1E40AF] border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25'
                    : 'bg-[#EFE9DF] text-[#5E554A] border-[#1F1B16]/10 dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/12'
                }`}
              >
                <Shield className="h-3 w-3" strokeWidth={1.5} />
                {user?.role === 'admin' ? 'Admin' : 'Member'}
              </span>
              <span className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] flex items-center gap-1.5 tabular-nums">
                <Calendar className="h-3.5 w-3.5" strokeWidth={1.5} />
                Member since{' '}
                {user?.createdAt
                  ? new Date(user.createdAt).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
                  : 'Recently'}
              </span>
              {user?.isEmailVerified ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-medium bg-[#ECFDF5] text-[#15803D] border-[#16A34A]/25 dark:bg-[#132A22] dark:text-[#5CD693] dark:border-[#34D399]/25">
                  <MailCheck className="h-3 w-3" strokeWidth={1.5} />
                  Email verified
                </span>
              ) : (
                <span className="inline-flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-medium bg-[#FEF3C7] text-[#92400E] border-[#D97706]/25 dark:bg-[#2B2111] dark:text-[#FBBF24] dark:border-[#F59E0B]/25">
                    <AlertCircle className="h-3 w-3" strokeWidth={1.5} />
                    Email unverified
                  </span>
                  <button
                    type="button"
                    onClick={handleRequestVerification}
                    disabled={sendingVerification || verificationRequested}
                    className="text-xs font-medium text-[#1E40AF] hover:underline dark:text-[#7FA4F0] disabled:opacity-60"
                  >
                    {verificationRequested ? 'Verification requested' : sendingVerification ? 'Sending...' : 'Verify email'}
                  </button>
                </span>
              )}
            </div>
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Edit Profile */}
        <Card className="p-6">
          <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-4 flex items-center gap-2">
            <User className="h-4 w-4 text-[#5E554A] dark:text-[#A5B1C2]" strokeWidth={1.5} /> Account details
          </h3>
          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div>
              <label className="block text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-1.5">Full name</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full h-10 px-3.5 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-1.5">Email</label>
              <input
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                type="email"
                className="w-full h-10 px-3.5 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
              />
            </div>
            <Button
              type="submit"
              disabled={saving}
              leftIcon={saving ? <Loader className="h-4 w-4 animate-spin" strokeWidth={1.5} /> : <Save className="h-4 w-4" strokeWidth={1.5} />}
            >
              {saving ? 'Saving' : 'Save profile'}
            </Button>
          </form>
        </Card>

        {/* Change Password */}
        <Card className="p-6">
          <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-4 flex items-center gap-2">
            <Lock className="h-4 w-4 text-[#5E554A] dark:text-[#A5B1C2]" strokeWidth={1.5} /> Password
          </h3>
          <form onSubmit={handleChangePassword} className="space-y-4">
            <div>
              <label className="block text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-1.5">Current password</label>
              <div className="relative">
                <input
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  type={showCurrent ? 'text' : 'password'}
                  className="w-full h-10 px-3.5 pr-10 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
                />
                <button
                  type="button"
                  onClick={() => setShowCurrent(!showCurrent)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4]"
                  aria-label={showCurrent ? 'Hide current password' : 'Show current password'}
                >
                  {showCurrent ? <EyeOff className="h-4 w-4" strokeWidth={1.5} /> : <Eye className="h-4 w-4" strokeWidth={1.5} />}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-1.5">New password</label>
              <div className="relative">
                <input
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  type={showNew ? 'text' : 'password'}
                  className="w-full h-10 px-3.5 pr-10 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
                />
                <button
                  type="button"
                  onClick={() => setShowNew(!showNew)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4]"
                  aria-label={showNew ? 'Hide new password' : 'Show new password'}
                >
                  {showNew ? <EyeOff className="h-4 w-4" strokeWidth={1.5} /> : <Eye className="h-4 w-4" strokeWidth={1.5} />}
                </button>
              </div>
              {newPassword && (
                <div className="mt-2">
                  <div className="h-1.5 bg-[#EFE9DF] dark:bg-[#1C2533] rounded-sm overflow-hidden">
                    <div
                      className={`h-full ${strength.color} origin-left transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]`}
                      style={{ transform: `scaleX(${strength.scale})` }}
                    />
                  </div>
                  <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C] mt-1">{strength.label}</p>
                </div>
              )}
            </div>

            <div>
              <label className="block text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-1.5">Confirm new password</label>
              <input
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                type="password"
                className={`w-full h-10 px-3.5 bg-[#FDFBF7] dark:bg-[#161D27] border rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:ring-2 ${
                  confirmPassword && confirmPassword !== newPassword
                    ? 'border-[#B91C1C]/60 focus:border-[#B91C1C] focus:ring-[#B91C1C]/15 dark:border-[#F87171]/60 dark:focus:border-[#F87171] dark:focus:ring-[#F87171]/25'
                    : 'border-[#1F1B16]/15 focus:border-[#1E40AF] focus:ring-[#1E40AF]/15 dark:border-[#E6EBF2]/15 dark:focus:border-[#6B93EA] dark:focus:ring-[#6B93EA]/25'
                }`}
              />
              {confirmPassword && confirmPassword !== newPassword && (
                <p className="text-xs text-[#B91C1C] dark:text-[#F88B8B] mt-1">Passwords do not match</p>
              )}
            </div>

            <Button
              type="submit"
              disabled={changingPw}
              leftIcon={changingPw ? <Loader className="h-4 w-4 animate-spin" strokeWidth={1.5} /> : <Lock className="h-4 w-4" strokeWidth={1.5} />}
            >
              {changingPw ? 'Changing' : 'Change password'}
            </Button>
          </form>
        </Card>
      </div>
    </div>
  );
};

export default ProfilePage;
