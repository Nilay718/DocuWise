import React, { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import LoginForm from '../components/auth/LoginForm';
import BrandMark from '../components/common/BrandMark';
import ThemeToggle from '../components/common/ThemeToggle';
import { FileText, Search, Check } from 'lucide-react';
import { getPostAuthRoute } from '../utils/onboarding';

const LoginPage = () => {
  const { isAuthenticated, user } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (isAuthenticated) {
      navigate(getPostAuthRoute(user), { replace: true });
    }
  }, [isAuthenticated, user, navigate]);

  return (
    <div className="min-h-screen flex bg-[#F7F4EE] text-[#1F1B16] dark:bg-[#0F141B] dark:text-[#E8EDF4]">
      {/* Left side - Archival Dossier Preview */}
      <div className="hidden lg:flex lg:w-1/2 bg-[#EFE9DF] dark:bg-[#141B24] border-r border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 p-12 flex-col justify-between">
        <div>
          <Link to="/" className="inline-block focus:outline-none">
            <BrandMark />
          </Link>

          <div className="mt-16 max-w-md space-y-5">
            <h1 className="font-serif text-[38px] font-normal leading-[1.1] tracking-[-0.02em] text-[#1F1B16] dark:text-[#E8EDF4]">
              Your private archive of verified records
            </h1>
            <p className="text-[15px] text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">
              Sign in to access indexed PDFs, OCR scans, hybrid search results, and page-cited Q&A threads.
            </p>

            {/* Archival Index Slip Card */}
            <div className="mt-8 bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 p-5 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="h-4 w-4 text-[#1E40AF] dark:text-[#7FA4F0] flex-shrink-0" strokeWidth={1.5} />
                  <span className="text-xs font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">
                    Annual_Compliance_Memo.pdf
                  </span>
                </div>
                <span className="px-1.5 py-0.5 rounded bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25 font-mono text-[11px] tabular-nums">
                  p. 7
                </span>
              </div>
              <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">
                &quot;Retention schedules apply for seven fiscal years from final sign-off across regional audit folders.&quot;
              </p>
              <div className="pt-2 border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex items-center justify-between text-[11px] font-mono text-[#7B7266] dark:text-[#7D8A9C]">
                <span className="inline-flex items-center gap-1 text-[#15803D] dark:text-[#5CD693]">
                  <Check className="h-3 w-3" strokeWidth={1.75} /> Hybrid + OCR indexed
                </span>
                <span className="inline-flex items-center gap-1">
                  <Search className="h-3 w-3" strokeWidth={1.5} /> 18 ms
                </span>
              </div>
            </div>
          </div>
        </div>

        <p className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
          &copy; {new Date().getFullYear()} DocuWise
        </p>
      </div>

      {/* Right side - Sign In Form */}
      <div className="flex-1 flex flex-col justify-between p-6 sm:p-10 bg-[#F7F4EE] dark:bg-[#0F141B]">
        <div className="flex items-center justify-between">
          <div className="lg:hidden">
            <Link to="/" className="inline-block focus:outline-none">
              <BrandMark />
            </Link>
          </div>
          <div className="ml-auto">
            <ThemeToggle />
          </div>
        </div>

        <div className="flex-1 flex items-center justify-center py-8">
          <div className="w-full max-w-sm bg-[#FDFBF7] dark:bg-[#161D27] rounded-2xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 p-6 sm:p-8 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
            <LoginForm />
          </div>
        </div>

        <div className="lg:hidden text-center text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C]">
          &copy; {new Date().getFullYear()} DocuWise
        </div>
      </div>
    </div>
  );
};

export default LoginPage;
