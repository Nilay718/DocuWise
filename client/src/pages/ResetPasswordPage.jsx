import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Lock, KeyRound, CheckCircle2, ArrowLeft } from 'lucide-react';
import toast from 'react-hot-toast';
import { authApi } from '../api/authApi';
import { validateResetPassword } from '../utils/authValidation';
import BrandMark from '../components/common/BrandMark';
import ThemeToggle from '../components/common/ThemeToggle';
import Input from '../components/common/Input';
import Button from '../components/common/Button';

const ResetPasswordPage = () => {
  const [searchParams] = useSearchParams();
  const initialToken = (searchParams.get('token') || '').trim();

  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [completed, setCompleted] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const check = validateResetPassword({ token, newPassword, confirmPassword });
    if (!check.valid) {
      toast.error(check.error);
      return;
    }

    setSubmitting(true);
    try {
      await authApi.resetPassword(token.trim(), newPassword);
      setCompleted(true);
      toast.success('Password reset successfully');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Reset token is invalid or has expired');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-between p-6 sm:p-10 bg-[#F7F4EE] text-[#1F1B16] dark:bg-[#0F141B] dark:text-[#E8EDF4]">
      <div className="flex items-center justify-between">
        <Link to="/" className="inline-block focus:outline-none">
          <BrandMark />
        </Link>
        <ThemeToggle />
      </div>

      <div className="flex-1 flex items-center justify-center py-8">
        <div className="w-full max-w-md bg-[#FDFBF7] dark:bg-[#161D27] rounded-2xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 p-6 sm:p-8 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
          {completed ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-[#15803D] dark:text-[#5CD693]">
                <CheckCircle2 className="h-5 w-5" strokeWidth={1.5} />
                <h2 className="text-xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Password updated</h2>
              </div>
              <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">
                Your password has been reset and all previous sessions have been signed out.
              </p>
              <Link
                to="/login"
                className="inline-flex items-center justify-center w-full h-10 rounded-lg bg-[#1F1B16] text-[#FDFBF7] dark:bg-[#6B93EA] dark:text-[#0F141B] text-sm font-medium"
              >
                Continue to sign in
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Choose a new password</h2>
                <p className="mt-1.5 text-sm text-[#5E554A] dark:text-[#A5B1C2]">
                  Enter a password with at least 8 characters.
                </p>
              </div>

              {!initialToken && (
                <Input
                  label="Reset token"
                  type="text"
                  placeholder="Paste your single-use reset token"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  leftIcon={<KeyRound className="h-4 w-4" strokeWidth={1.5} />}
                  required
                />
              )}

              <Input
                label="New password"
                type="password"
                placeholder="At least 8 characters"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                leftIcon={<Lock className="h-4 w-4" strokeWidth={1.5} />}
                required
              />

              <Input
                label="Confirm new password"
                type="password"
                placeholder="Repeat your new password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                leftIcon={<Lock className="h-4 w-4" strokeWidth={1.5} />}
                required
              />

              <Button type="submit" className="w-full" size="lg" isLoading={submitting}>
                Update password
              </Button>

              <div className="text-center pt-1">
                <Link
                  to="/login"
                  className="inline-flex items-center gap-1.5 text-sm text-[#5E554A] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4]"
                >
                  <ArrowLeft className="h-4 w-4" strokeWidth={1.5} /> Back to sign in
                </Link>
              </div>
            </form>
          )}
        </div>
      </div>

      <p className="text-center text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C]">
        &copy; {new Date().getFullYear()} DocuWise
      </p>
    </div>
  );
};

export default ResetPasswordPage;
