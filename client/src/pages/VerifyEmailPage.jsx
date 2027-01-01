import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, AlertCircle, Mail, MailCheck, Loader } from 'lucide-react';
import toast from 'react-hot-toast';
import { authApi } from '../api/authApi';
import { useAuth } from '../context/AuthContext';
import BrandMark from '../components/common/BrandMark';
import ThemeToggle from '../components/common/ThemeToggle';
import Input from '../components/common/Input';
import Button from '../components/common/Button';

// Module-scoped verification tracker so React 18 StrictMode double-mounting
// or re-renders never submit the same single-use verification token twice.
const tokenVerificationCache = new Map();
const sessionVerificationCache = new Map();
let sessionSequence = 0;

const VERIFICATION_OUTCOME_STORAGE_KEY = 'docuwise:emailVerificationOutcome';
const VERIFICATION_OUTCOME_TTL_MS = 15 * 60 * 1000;

const clearPersistedVerificationOutcome = () => {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(VERIFICATION_OUTCOME_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
};

const persistVerificationOutcome = (status, email = '') => {
  if (status !== 'verified' && status !== 'already_verified') return;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(
        VERIFICATION_OUTCOME_STORAGE_KEY,
        JSON.stringify({
          status,
          email: String(email || '').trim().toLowerCase(),
          recordedAt: Date.now(),
        })
      );
    }
  } catch {
    // Ignore storage access errors
  }
};

const readMatchingPersistedOutcome = ({ emailParam = '', user = null } = {}) => {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(VERIFICATION_OUTCOME_STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw);
    const validStatus = parsed?.status === 'verified' || parsed?.status === 'already_verified';
    const recordedAt = Number(parsed?.recordedAt || 0);
    if (!validStatus || !Number.isFinite(recordedAt) || Date.now() - recordedAt > VERIFICATION_OUTCOME_TTL_MS) {
      clearPersistedVerificationOutcome();
      return null;
    }

    const storedEmail = String(parsed?.email || '').trim().toLowerCase();
    const queryEmail = String(emailParam || '').trim().toLowerCase();
    const userEmail = String(user?.email || '').trim().toLowerCase();

    // Never display another user's or an unverified user's verification state
    if (user && !user.isEmailVerified) {
      clearPersistedVerificationOutcome();
      return null;
    }
    if (userEmail && storedEmail && userEmail !== storedEmail) {
      clearPersistedVerificationOutcome();
      return null;
    }
    if (queryEmail && storedEmail !== queryEmail) {
      clearPersistedVerificationOutcome();
      return null;
    }

    return {
      status: parsed.status,
      email: storedEmail,
    };
  } catch {
    clearPersistedVerificationOutcome();
    return null;
  }
};

const isAlreadyVerifiedError = (message = '') => (
  String(message).toLowerCase().includes('already verified')
);

const getOrStartLinkVerification = (rawToken) => {
  const cleanToken = String(rawToken || '').trim();
  if (!cleanToken) return null;

  if (tokenVerificationCache.has(cleanToken)) {
    return tokenVerificationCache.get(cleanToken);
  }

  // Bound in-memory cache size safely within long SPA sessions
  if (tokenVerificationCache.size >= 25) {
    const oldest = tokenVerificationCache.values().next().value;
    if (oldest) {
      tokenVerificationCache.delete(oldest.token);
      sessionVerificationCache.delete(oldest.sessionKey);
    }
  }

  sessionSequence += 1;
  const sessionKey = `verify-${sessionSequence}`;
  const entry = {
    token: cleanToken,
    sessionKey,
    status: 'verifying',
    errorMsg: '',
    promise: null,
  };

  entry.promise = authApi
    .verifyEmail(cleanToken)
    .then(() => {
      entry.status = 'verified';
      entry.errorMsg = '';
      return { status: 'verified', errorMsg: '' };
    })
    .catch((err) => {
      const msg = err.response?.data?.message || 'Verification token is invalid or has expired.';
      if (isAlreadyVerifiedError(msg)) {
        entry.status = 'already_verified';
        entry.errorMsg = msg;
        return { status: 'already_verified', errorMsg: msg };
      }
      entry.status = 'error';
      entry.errorMsg = msg;
      return { status: 'error', errorMsg: msg };
    });

  tokenVerificationCache.set(cleanToken, entry);
  sessionVerificationCache.set(sessionKey, entry);
  return entry;
};

const VerifyEmailPage = () => {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const tokenParam = (searchParams.get('token') || '').trim();
  const emailParam = (searchParams.get('email') || '').trim();
  const isPostRegistration = Boolean(
    !tokenParam &&
    (location.state?.justRegistered || searchParams.get('sent') === '1') &&
    (location.state?.registeredEmail || emailParam)
  );
  const allowManualFallback = searchParams.get('manual') === '1';
  const registeredEmail = (location.state?.registeredEmail || emailParam || '').trim();
  const activeSessionKey = location.state?.verifySessionKey || '';
  const cachedSession = activeSessionKey ? sessionVerificationCache.get(activeSessionKey) : null;
  const { user, setUser } = useAuth();
  const initialPersistedOutcome = !tokenParam && !cachedSession && !isPostRegistration
    ? readMatchingPersistedOutcome({ emailParam, user })
    : null;

  const [manualToken, setManualToken] = useState('');
  const [resendEmail, setResendEmail] = useState(
    user?.email || registeredEmail || initialPersistedOutcome?.email || ''
  );
  const [openedFromLink, setOpenedFromLink] = useState(
    Boolean(tokenParam || cachedSession || location.state?.openedFromLink)
  );
  const [status, setStatus] = useState(() => {
    if (tokenParam) {
      return tokenVerificationCache.get(tokenParam)?.status || 'verifying';
    }
    if (cachedSession) {
      return cachedSession.status;
    }
    if (isPostRegistration) {
      return 'pending_inbox';
    }
    if (initialPersistedOutcome) {
      return initialPersistedOutcome.status;
    }
    if (user?.isEmailVerified) {
      return 'already_verified';
    }
    return 'idle';
  }); // pending_inbox | idle | verifying | verified | already_verified | error
  const [errorMsg, setErrorMsg] = useState(() => (
    cachedSession?.status === 'error' ? cachedSession.errorMsg : ''
  ));
  const [resending, setResending] = useState(false);
  const [resendCooldownSec, setResendCooldownSec] = useState(0);

  const headingRef = useRef(null);
  const prevStatusRef = useRef(status);

  useEffect(() => {
    if (resendCooldownSec <= 0) return undefined;
    const timer = window.setInterval(() => {
      setResendCooldownSec((sec) => (sec > 1 ? sec - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldownSec]);

  useEffect(() => {
    if (prevStatusRef.current === 'verifying' && status !== 'verifying') {
      headingRef.current?.focus();
    }
    prevStatusRef.current = status;
  }, [status]);

  const applyVerificationOutcome = useCallback(
    (outcome, contextEmail = '') => {
      if (!outcome) return;
      setStatus(outcome.status);
      setErrorMsg(outcome.errorMsg || '');
      if (outcome.status === 'verified' || outcome.status === 'already_verified') {
        persistVerificationOutcome(outcome.status, contextEmail);
        if (setUser) {
          setUser((prev) => (prev && !prev.isEmailVerified ? { ...prev, isEmailVerified: true } : prev));
        }
      } else {
        clearPersistedVerificationOutcome();
      }
    },
    [setUser]
  );

  // Sync verified / mismatch state once auth user loads or if another user opens /verify-email without a token.
  useEffect(() => {
    if (tokenParam || activeSessionKey) return;
    if (isPostRegistration) {
      clearPersistedVerificationOutcome();
      return;
    }
    const persisted = readMatchingPersistedOutcome({ emailParam, user });
    if (persisted) {
      if (status === 'idle') {
        setStatus(persisted.status);
      }
      return;
    }
    if (user?.isEmailVerified && status === 'idle') {
      setStatus('already_verified');
      return;
    }
    if ((status === 'verified' || status === 'already_verified') && !user?.isEmailVerified) {
      setStatus('idle');
    }
  }, [tokenParam, activeSessionKey, isPostRegistration, emailParam, user, status]);

  // Automatic link verification: capture URL token once, strip it from browser URL, and resolve state.
  useEffect(() => {
    let active = true;
    let sessionEntry = null;
    const contextEmail = emailParam || user?.email || '';

    if (tokenParam) {
      clearPersistedVerificationOutcome();
      setOpenedFromLink(true);
      sessionEntry = getOrStartLinkVerification(tokenParam);

      // Clean sensitive token from URL bar while preserving optional email context
      const cleanParams = new URLSearchParams(location.search);
      cleanParams.delete('token');
      cleanParams.delete('sent');
      const nextSearch = cleanParams.toString();
      navigate(
        {
          pathname: location.pathname,
          search: nextSearch ? `?${nextSearch}` : '',
        },
        {
          replace: true,
          state: {
            ...(location.state && typeof location.state === 'object' ? location.state : {}),
            justRegistered: false,
            verifySessionKey: sessionEntry.sessionKey,
            openedFromLink: true,
          },
        }
      );
    } else if (activeSessionKey) {
      sessionEntry = sessionVerificationCache.get(activeSessionKey) || null;
      if (sessionEntry) {
        setOpenedFromLink(true);
      }
    }

    if (!sessionEntry) {
      return undefined;
    }

    if (sessionEntry.status !== 'verifying') {
      setStatus((prev) => (prev === sessionEntry.status ? prev : sessionEntry.status));
      setErrorMsg(sessionEntry.errorMsg || '');
      if (sessionEntry.status === 'verified' || sessionEntry.status === 'already_verified') {
        persistVerificationOutcome(sessionEntry.status, contextEmail);
      }
      return undefined;
    }

    setStatus('verifying');
    setErrorMsg('');
    sessionEntry.promise.then((outcome) => {
      if (active) {
        applyVerificationOutcome(outcome, contextEmail);
      }
    });

    return () => {
      active = false;
    };
  }, [tokenParam, activeSessionKey, emailParam, user?.email, location.pathname, location.search, location.state, navigate, applyVerificationOutcome]);

  const handleManualVerify = async (e) => {
    e.preventDefault();
    const clean = manualToken.trim();
    clearPersistedVerificationOutcome();
    setOpenedFromLink(false);
    if (!clean) {
      setStatus('error');
      setErrorMsg('A valid verification token is required.');
      return;
    }
    setStatus('verifying');
    setErrorMsg('');
    const entry = getOrStartLinkVerification(clean);
    const outcome = await entry.promise;
    applyVerificationOutcome(outcome, resendEmail || emailParam || user?.email || '');
  };

  const handleResend = async (e) => {
    if (e?.preventDefault) e.preventDefault();
    const targetEmail = (status === 'pending_inbox' ? registeredEmail : resendEmail).trim();
    if (!targetEmail) {
      toast.error('Please enter your email address');
      return;
    }
    clearPersistedVerificationOutcome();
    setResending(true);
    try {
      await authApi.requestVerification(targetEmail);
      toast.success('If eligible, a verification request has been processed.');
      setResendCooldownSec(60);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Unable to request verification email');
    } finally {
      setResending(false);
    }
  };

  const showLegacyManualForm = allowManualFallback && (status === 'idle' || status === 'error');

  return (
    <div className="min-h-screen flex flex-col justify-between p-6 sm:p-10 bg-[#F7F4EE] text-[#1F1B16] dark:bg-[#0F141B] dark:text-[#E8EDF4]">
      <header className="flex items-center justify-between">
        <Link to="/" className="inline-block focus:outline-none">
          <BrandMark />
        </Link>
        <ThemeToggle />
      </header>

      <main className="flex-1 flex items-center justify-center py-8">
        <div className="w-full max-w-md bg-[#FDFBF7] dark:bg-[#161D27] rounded-2xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 p-6 sm:p-8 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)] space-y-5">
          {status === 'verifying' && (
            <div role="status" aria-live="polite" className="flex flex-col items-center text-center py-6 space-y-3">
              <Loader
                className="h-7 w-7 animate-spin text-[#1E40AF] dark:text-[#7FA4F0]"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <h1 className="text-lg font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                Verifying your email address...
              </h1>
              <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2]">
                Please wait a moment while we confirm your verification link.
              </p>
            </div>
          )}

          {status === 'verified' && (
            <div role="status" aria-live="polite" className="space-y-4">
              <div className="flex items-center gap-2.5 text-[#15803D] dark:text-[#5CD693]">
                <CheckCircle2 className="h-6 w-6 flex-shrink-0" strokeWidth={1.75} aria-hidden="true" />
                <h1
                  ref={headingRef}
                  tabIndex={-1}
                  className="text-xl font-medium text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none"
                >
                  Email verified successfully!
                </h1>
              </div>
              <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2]">
                Your email address has been verified. Your DocuWise account is ready.
              </p>
              <Link
                to="/login"
                onClick={clearPersistedVerificationOutcome}
                className="inline-flex items-center justify-center w-full h-10 rounded-lg bg-[#1F1B16] hover:bg-[#342D25] text-[#FDFBF7] dark:bg-[#6B93EA] dark:hover:bg-[#7FA4F0] dark:text-[#0F141B] text-sm font-medium transition-colors"
              >
                Continue to Sign in
              </Link>
              {user && (
                <div className="text-center pt-1">
                  <Link
                    to="/profile"
                    onClick={clearPersistedVerificationOutcome}
                    className="text-sm font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5]"
                  >
                    Return to profile
                  </Link>
                </div>
              )}
            </div>
          )}

          {status === 'already_verified' && (
            <div role="status" aria-live="polite" className="space-y-4">
              <div className="flex items-center gap-2.5 text-[#15803D] dark:text-[#5CD693]">
                <CheckCircle2 className="h-6 w-6 flex-shrink-0" strokeWidth={1.75} aria-hidden="true" />
                <h1
                  ref={headingRef}
                  tabIndex={-1}
                  className="text-xl font-medium text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none"
                >
                  Email already verified
                </h1>
              </div>
              <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2]">
                This email address has already been verified. Your DocuWise account is ready.
              </p>
              <Link
                to="/login"
                onClick={clearPersistedVerificationOutcome}
                className="inline-flex items-center justify-center w-full h-10 rounded-lg bg-[#1F1B16] hover:bg-[#342D25] text-[#FDFBF7] dark:bg-[#6B93EA] dark:hover:bg-[#7FA4F0] dark:text-[#0F141B] text-sm font-medium transition-colors"
              >
                Continue to Sign in
              </Link>
              {user && (
                <div className="text-center pt-1">
                  <Link
                    to="/documents"
                    onClick={clearPersistedVerificationOutcome}
                    className="text-sm font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5]"
                  >
                    Go to workspace
                  </Link>
                </div>
              )}
            </div>
          )}

          {status === 'pending_inbox' && (
            <div role="status" aria-live="polite" className="space-y-5">
              <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[#1E40AF]/10 text-[#1E40AF] dark:bg-[#6B93EA]/15 dark:text-[#7FA4F0]">
                <Mail className="h-6 w-6" strokeWidth={1.75} aria-hidden="true" />
              </div>

              <div>
                <h1 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                  Check your inbox
                </h1>
                <p className="mt-2 text-sm leading-relaxed text-[#5E554A] dark:text-[#A5B1C2]">
                  We&apos;ve sent a verification link to{' '}
                  <span className="font-medium text-[#1F1B16] dark:text-[#E8EDF4] break-all">
                    {registeredEmail}
                  </span>
                  . Click the link in your email to verify your account and activate DocuWise.
                </p>
                <p className="mt-2 text-xs text-[#7B7266] dark:text-[#7D8A9C]">
                  Did not receive the message? Check your spam or promotions folder, or request another link below.
                </p>
              </div>

              <div className="space-y-3 pt-1">
                <Button
                  type="button"
                  onClick={handleResend}
                  className="w-full"
                  isLoading={resending}
                  disabled={resendCooldownSec > 0}
                >
                  {resendCooldownSec > 0
                    ? `Resend available in ${resendCooldownSec}s`
                    : 'Resend verification email'}
                </Button>

                <div className="text-center pt-1">
                  <Link
                    to="/login"
                    className="text-sm font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5]"
                  >
                    Back to sign in
                  </Link>
                </div>
              </div>
            </div>
          )}

          {(status === 'idle' || status === 'error') && (
            <>
              <div className="flex items-start gap-3">
                {status !== 'error' && (
                  <div className="mt-0.5 inline-flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-[#1E40AF]/10 text-[#1E40AF] dark:bg-[#6B93EA]/15 dark:text-[#7FA4F0]">
                    <MailCheck className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                  </div>
                )}
                <div>
                  <h1
                    ref={headingRef}
                    tabIndex={-1}
                    className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none"
                  >
                    {status === 'error' && openedFromLink ? 'Verification link expired or invalid' : 'Verify your email'}
                  </h1>
                  <p className="mt-1.5 text-sm text-[#5E554A] dark:text-[#A5B1C2]">
                    {status === 'error' && openedFromLink
                      ? 'Your verification link may have expired or already been used. Request a fresh verification link below.'
                      : 'Open the verification link from your inbox to activate your account, or request a fresh verification link below.'}
                  </p>
                </div>
              </div>

              {status === 'error' && errorMsg && (
                <div
                  role="alert"
                  className="p-3 rounded-lg border border-[#B91C1C]/30 bg-[#FEF2F2] dark:bg-[#2C1414] dark:border-[#F87171]/30 flex items-start gap-2 text-xs text-[#991B1B] dark:text-[#FCA5A5]"
                >
                  <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" strokeWidth={1.5} aria-hidden="true" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {showLegacyManualForm && (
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
              )}

              <div className={showLegacyManualForm ? 'border-t border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 pt-4' : 'pt-1'}>
                <form onSubmit={handleResend} className="space-y-3">
                  <Input
                    label="Email address"
                    type="email"
                    placeholder="name@example.com"
                    value={resendEmail}
                    onChange={(e) => setResendEmail(e.target.value)}
                    autoComplete="email"
                    required
                  />
                  <Button
                    type="submit"
                    variant={showLegacyManualForm ? 'secondary' : 'primary'}
                    className="w-full"
                    isLoading={resending}
                    disabled={resendCooldownSec > 0}
                  >
                    {resendCooldownSec > 0
                      ? `Request again in ${resendCooldownSec}s`
                      : 'Request new verification email'}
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
      </main>

      <footer className="text-center text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C]">
        &copy; {new Date().getFullYear()} DocuWise
      </footer>
    </div>
  );
};

export default VerifyEmailPage;
