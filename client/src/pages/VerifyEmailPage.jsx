import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2, AlertCircle, MailCheck, Loader } from 'lucide-react';
import toast from 'react-hot-toast';
import { authApi } from '../api/authApi';
import { useAuth } from '../context/AuthContext';
import BrandMark from '../components/common/BrandMark';
import ThemeToggle from '../components/common/ThemeToggle';
import Input from '../components/common/Input';
import Button from '../components/common/Button';

const VerifyEmailPage = () => {
  const [searchParams] = useSearchParams();
  const tokenParam = (searchParams.get('token') || '').trim();
  const emailParam = (searchParams.get('email') || '').trim();
  const { user, setUser } = useAuth();

  const [manualToken, setManualToken] = useState(tokenParam);
  const [resendEmail, setResendEmail] = useState(user?.email || emailParam || '');
  const [status, setStatus] = useState(tokenParam ? 'verifying' : 'idle'); // idle | verifying | verified | error
  const [errorMsg, setErrorMsg] = useState('');
  const [resending, setResending] = useState(false);

  // Guard single-use token auto-submission against React 18 StrictMode double effect execution
  const attemptedTokenRef = useRef('');

  const runVerification = async (tokenValue) => {
    const clean = (tokenValue || '').trim();
    if (!clean) {
      setStatus('error');
      setErrorMsg('A valid verification token is required.');
      return;
    }
    setStatus('verifying');
    setErrorMsg('');
    try {
      await authApi.verifyEmail(clean);
      setStatus('verified');
      if (user && setUser) {
        setUser((prev) => (prev ? { ...prev, isEmailVerified: true } : prev));
      }
    } catch (err) {
      setStatus('error');
      setErrorMsg(err.response?.data?.message || 'Verification token is invalid or has expired.');
    }
  };

  useEffect(() => {
    if (tokenParam && attemptedTokenRef.current !== tokenParam) {
      attemptedTokenRef.current = tokenParam;
      runVerification(tokenParam);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokenParam]);

  const handleManualVerify = async (e) => {
    e.preventDefault();
    await runVerification(manualToken);
  };

  const handleResend = async (e) => {
    e.preventDefault();
    if (!resendEmail.trim()) {
      toast.error('Please enter your email address');
      return;
    }
    setResending(true);
    try {
      await authApi.requestVerification(resendEmail.trim());
      toast.success('If eligible, a verification request has been processed.');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Unable to request verification email');
    } finally {
      setResending(false);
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
        <div className="w-full max-w-md bg-[#FDFBF7] dark:bg-[#161D27] rounded-2xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 p-6 sm:p-8 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)] space-y-5">
          {status === 'verifying' && (
            <div className="flex flex-col items-center text-center py-4 space-y-3">
              <Loader className="h-6 w-6 animate-spin text-[#1E40AF] dark:text-[#7FA4F0]" strokeWidth={1.5} />
              <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2]">Verifying your email address...</p>
            </div>
          )}

          {status === 'verified' && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-[#15803D] dark:text-[#5CD693]">
                <CheckCircle2 className="h-5 w-5" strokeWidth={1.5} />
                <h2 className="text-xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Email verified</h2>
              </div>
              <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2]">
                Your email address has been verified successfully.
              </p>
              <Link
                to={user ? '/profile' : '/login'}
                className="inline-flex items-center justify-center w-full h-10 rounded-lg bg-[#1F1B16] text-[#FDFBF7] dark:bg-[#6B93EA] dark:text-[#0F141B] text-sm font-medium"
              >
                {user ? 'Return to profile' : 'Continue to sign in'}
              </Link>
            </div>
          )}

          {(status === 'idle' || status === 'error') && (
            <>
              <div>
                <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Verify email</h2>
                <p className="mt-1.5 text-sm text-[#5E554A] dark:text-[#A5B1C2]">
                  Confirm your email address using a verification token.
                </p>
              </div>

              {status === 'error' && errorMsg && (
                <div className="p-3 rounded-lg border border-[#B91C1C]/30 bg-[#FEF2F2] dark:bg-[#2C1414] dark:border-[#F87171]/30 flex items-start gap-2 text-xs text-[#991B1B] dark:text-[#FCA5A5]">
                  <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" strokeWidth={1.5} />
                  <span>{errorMsg}</span>
                </div>
              )}

              <form onSubmit={handleManualVerify} className="space-y-3">
                <Input
                  label="Verification token"
                  type="text"
                  placeholder="Paste verification token"
                  value={manualToken}
                  onChange={(e) => setManualToken(e.target.value)}
                  leftIcon={<MailCheck className="h-4 w-4" strokeWidth={1.5} />}
                  required
                />
                <Button type="submit" className="w-full">
                  Verify email token
                </Button>
              </form>

              <div className="border-t border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 pt-4">
                <form onSubmit={handleResend} className="space-y-3">
                  <Input
                    label="Need a fresh verification link?"
                    type="email"
                    placeholder="name@example.com"
                    value={resendEmail}
                    onChange={(e) => setResendEmail(e.target.value)}
                    required
                  />
                  <Button type="submit" variant="secondary" className="w-full" isLoading={resending}>
                    Request new verification email
                  </Button>
                </form>
              </div>

              <div className="text-center pt-1">
                <Link
                  to="/login"
                  className="text-sm font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5]"
                >
                  Back to sign in
                </Link>
              </div>
            </>
          )}
        </div>
      </div>

      <p className="text-center text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C]">
        &copy; {new Date().getFullYear()} DocuWise
      </p>
    </div>
  );
};

export default VerifyEmailPage;
