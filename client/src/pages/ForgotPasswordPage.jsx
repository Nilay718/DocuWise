import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Mail, ArrowLeft, CheckCircle2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { authApi } from '../api/authApi';
import BrandMark from '../components/common/BrandMark';
import ThemeToggle from '../components/common/ThemeToggle';
import Input from '../components/common/Input';
import Button from '../components/common/Button';

const ForgotPasswordPage = () => {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!email.trim()) {
      toast.error('Please enter your email address');
      return;
    }

    setSubmitting(true);
    try {
      await authApi.forgotPassword(email.trim());
      setSubmitted(true);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Unable to process password reset request');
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
          {submitted ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-[#15803D] dark:text-[#5CD693]">
                <CheckCircle2 className="h-5 w-5" strokeWidth={1.5} />
                <h2 className="text-xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Check your email</h2>
              </div>
              <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">
                If an active account matches <span className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]">{email}</span> and email delivery is configured for this deployment, password reset instructions have been sent.
              </p>
              <div className="pt-2 flex flex-col gap-2">
                <Link
                  to="/reset-password"
                  className="text-sm font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5]"
                >
                  Have a reset token? Enter it here
                </Link>
                <Link
                  to="/login"
                  className="inline-flex items-center gap-1.5 text-sm text-[#5E554A] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4]"
                >
                  <ArrowLeft className="h-4 w-4" strokeWidth={1.5} /> Back to sign in
                </Link>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-5">
              <div>
                <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Reset password</h2>
                <p className="mt-1.5 text-sm text-[#5E554A] dark:text-[#A5B1C2]">
                  Enter your account email to request a single-use reset link.
                </p>
              </div>

              <Input
                label="Email address"
                type="email"
                placeholder="name@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                leftIcon={<Mail className="h-4 w-4" strokeWidth={1.5} />}
                required
              />

              <Button type="submit" className="w-full" size="lg" isLoading={submitting}>
                Send reset instructions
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

export default ForgotPasswordPage;
