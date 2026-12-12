import React, { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import RegisterForm from '../components/auth/RegisterForm';
import BrandMark from '../components/common/BrandMark';
import ThemeToggle from '../components/common/ThemeToggle';
import { Lock, FileText, Globe } from 'lucide-react';
import { getPostAuthRoute } from '../utils/onboarding';

const RegisterPage = () => {
  const { isAuthenticated, user } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (isAuthenticated) {
      navigate(getPostAuthRoute(user), { replace: true });
    }
  }, [isAuthenticated, user, navigate]);

  const notes = [
    {
      icon: Lock,
      title: 'Isolated user vault',
      desc: 'Documents, search chunks, and chat histories stay private to your account.',
    },
    {
      icon: FileText,
      title: 'Structured & scanned files',
      desc: 'Supports PDF, DOCX, TXT, JPG, and PNG with page-level extraction metadata.',
    },
    {
      icon: Globe,
      title: 'Bilingual OCR warnings',
      desc: 'English and Hindi Tesseract recognition flags low-confidence scans automatically.',
    },
  ];

  return (
    <div className="min-h-screen flex bg-[#F7F4EE] text-[#1F1B16] dark:bg-[#0F141B] dark:text-[#E8EDF4]">
      {/* Left side - Form */}
      <div className="flex-1 flex flex-col justify-between p-6 sm:p-10 bg-[#F7F4EE] dark:bg-[#0F141B]">
        <div className="flex items-center justify-between">
          <div className="lg:hidden">
            <Link to="/" className="inline-block focus:outline-none">
              <BrandMark />
            </Link>
          </div>
          <div className="lg:hidden ml-auto">
            <ThemeToggle />
          </div>
        </div>

        <div className="flex-1 flex items-center justify-center py-8">
          <div className="w-full max-w-sm bg-[#FDFBF7] dark:bg-[#161D27] rounded-2xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 p-6 sm:p-8 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
            <RegisterForm />
          </div>
        </div>

        <div className="lg:hidden text-center text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C]">
          &copy; {new Date().getFullYear()} DocuWise
        </div>
      </div>

      {/* Right side - Archival Notes */}
      <div className="hidden lg:flex lg:w-1/2 bg-[#EFE9DF] dark:bg-[#141B24] border-l border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 p-12 flex-col justify-between">
        <div className="flex items-center justify-between">
          <ThemeToggle />
          <Link to="/" className="inline-block focus:outline-none">
            <BrandMark />
          </Link>
        </div>

        <div className="max-w-md ml-auto space-y-6">
          <h1 className="font-serif text-[38px] font-normal leading-[1.1] tracking-[-0.02em] text-[#1F1B16] dark:text-[#E8EDF4]">
            Set up your document archive
          </h1>
          <p className="text-[15px] text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">
            Create an account to upload files, verify OCR text, run hybrid searches, and inspect cited answers.
          </p>

          <div className="space-y-3 pt-2">
            {notes.map((item) => (
              <div
                key={item.title}
                className="flex items-start gap-3.5 bg-[#FDFBF7] dark:bg-[#161D27] p-4 rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12"
              >
                <div className="h-8 w-8 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center text-[#1F1B16] dark:text-[#E8EDF4] flex-shrink-0 mt-0.5">
                  <item.icon className="h-4 w-4" strokeWidth={1.5} />
                </div>
                <div>
                  <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">{item.title}</h3>
                  <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] mt-0.5 leading-relaxed">{item.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        <p className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] text-right tabular-nums">
          &copy; {new Date().getFullYear()} DocuWise
        </p>
      </div>
    </div>
  );
};

export default RegisterPage;
