import React, { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  UploadCloud,
  FileText,
  Search,
  MessageSquare,
  ArrowRight,
  ChevronDown,
  LogOut,
  Check,
  Sparkles,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import BrandMark from '../components/common/BrandMark';
import ThemeToggle from '../components/common/ThemeToggle';
import Button from '../components/common/Button';
import { markOnboardingCompleted } from '../utils/onboarding';
import WorkflowDiagram from '../components/welcome/WorkflowDiagram';
import SearchIntelligenceDemo from '../components/welcome/SearchIntelligenceDemo';
import RagShowcaseDemo from '../components/welcome/RagShowcaseDemo';

const prefersReducedMotion = () => {
  if (typeof window === 'undefined') return true;
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
};

const RevealSection = ({ id, className = '', children }) => {
  const ref = useRef(null);
  const [visible, setVisible] = useState(() => {
    if (typeof window === 'undefined') return true;
    if (typeof IntersectionObserver === 'undefined') return true;
    return prefersReducedMotion();
  });

  useEffect(() => {
    if (visible || !ref.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.08, rootMargin: '0px 0px -30px 0px' }
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [visible]);

  return (
    <section
      ref={ref}
      id={id}
      className={`scroll-mt-24 transition-[opacity,transform] duration-500 ease-out motion-reduce:transition-none motion-reduce:opacity-100 motion-reduce:transform-none ${
        visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'
      } ${className}`}
    >
      {children}
    </section>
  );
};

const CAPABILITIES = [
  {
    step: '01',
    path: '/documents',
    actionLabel: 'Open Documents',
    title: 'Document Upload & Management',
    description:
      'Store PDF, DOCX, XLSX, PPTX, MD, CSV, TXT, and scanned images inside a structured, owner-isolated vault.',
    icon: UploadCloud,
    demo: (
      <div className="mt-4 rounded-xl border border-[#1F1B16]/8 bg-[#F7F4EE]/80 dark:border-[#93C5FD]/10 dark:bg-[#0B1120]/85 p-3 space-y-2 text-[11px] font-mono pointer-events-none">
        <div className="flex items-center justify-between text-[#5E554A] dark:text-[#94A3B8]">
          <span className="truncate">Annual_Compliance_Memo.pdf</span>
          <span className="px-1.5 py-0.5 rounded bg-[#ECFDF3] text-[#15803D] dark:bg-[#132920] dark:text-[#5CD693]">
            Indexed
          </span>
        </div>
        <div className="flex items-center justify-between text-[#7B7266] dark:text-[#64748B]">
          <span className="truncate">Scanned_Circular_Hi.png</span>
          <span className="group-hover:text-[#1E40AF] dark:group-hover:text-[#60A5FA] transition-colors">
            Owner Private
          </span>
        </div>
      </div>
    ),
  },
  {
    step: '02',
    path: '/upload',
    actionLabel: 'Upload Documents',
    title: 'Multi-Format Extraction & Hindi-English OCR',
    description:
      'Extracts structured text from PDF, DOCX, XLSX, PPTX, MD, CSV, and TXT files, and routes scanned images through bilingual English and Hindi OCR.',
    icon: FileText,
    demo: (
      <div className="mt-4 rounded-xl border border-[#1F1B16]/8 bg-[#F7F4EE]/80 dark:border-[#93C5FD]/10 dark:bg-[#0B1120]/85 p-3 space-y-1.5 text-[11px] pointer-events-none">
        <div className="flex items-center justify-between font-mono text-[#7B7266] dark:text-[#64748B]">
          <span>Scan → Extract</span>
          <span className="text-[#1E40AF] dark:text-[#60A5FA]">eng + hin</span>
        </div>
        <p className="text-[#5E554A] dark:text-[#CBD5E1] truncate">
          प्रमाण पत्र संख्या · Verified archival record
        </p>
      </div>
    ),
  },
  {
    step: '03',
    path: '/search',
    actionLabel: 'Open Search',
    title: 'Keyword, Semantic & Hybrid Search',
    description:
      'Combine exact BM25 lexical matching for IDs and names with dense vector embeddings fused via Reciprocal Rank Fusion.',
    icon: Search,
    demo: (
      <div className="mt-4 rounded-xl border border-[#1F1B16]/8 bg-[#F7F4EE]/80 dark:border-[#93C5FD]/10 dark:bg-[#0B1120]/85 p-3 flex flex-wrap gap-1.5 text-[10px] font-mono pointer-events-none">
        <span className="px-2 py-0.5 rounded border border-[#1F1B16]/10 bg-[#FDFBF7] text-[#5E554A] dark:border-[#93C5FD]/15 dark:bg-[#11192C] dark:text-[#94A3B8]">
          Keyword (BM25)
        </span>
        <span className="px-2 py-0.5 rounded border border-[#1F1B16]/10 bg-[#FDFBF7] text-[#5E554A] dark:border-[#93C5FD]/15 dark:bg-[#11192C] dark:text-[#94A3B8]">
          Semantic (BGE)
        </span>
        <span className="px-2 py-0.5 rounded border border-[#1E40AF]/25 bg-[#EEF2FA] text-[#1E40AF] dark:border-[#60A5FA]/35 dark:bg-[#1E3A8A]/40 dark:text-[#93C5FD] group-hover:bg-[#1E40AF] group-hover:text-white dark:group-hover:bg-[#2563EB] transition-colors">
          Hybrid + RRF
        </span>
      </div>
    ),
  },
  {
    step: '04',
    path: '/chat',
    actionLabel: 'Open AI Chat',
    title: 'AI-powered Q&A with Source Citations',
    description:
      'Ask natural-language questions across your uploaded corpus and verify every answer through linked page citations or honest abstention.',
    icon: MessageSquare,
    demo: (
      <div className="mt-4 rounded-xl border border-[#1F1B16]/8 bg-[#F7F4EE]/80 dark:border-[#93C5FD]/10 dark:bg-[#0B1120]/85 p-3 flex items-center justify-between gap-2 text-[11px] pointer-events-none">
        <span className="text-[#5E554A] dark:text-[#CBD5E1] truncate">
          Grounded context verified
        </span>
        <span className="font-mono px-1.5 py-0.5 rounded bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E3A8A]/40 dark:text-[#93C5FD] flex-shrink-0">
          [Doc · p. 4]
        </span>
      </div>
    ),
  },
];

const NAV_ANCHORS = [
  { id: 'capabilities', label: 'Capabilities' },
  { id: 'workflow', label: 'How It Works' },
  { id: 'search-demo', label: 'Search' },
  { id: 'rag-demo', label: 'AI Q&A' },
];

const WelcomePage = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  if (user?.role === 'admin') {
    return <Navigate to="/admin" replace />;
  }

  const firstName = user?.name?.trim()?.split(/\s+/)[0];

  const handleGetStarted = () => {
    markOnboardingCompleted(user);
    navigate('/', { replace: true });
  };

  const scrollToSection = (sectionId) => {
    const el = document.getElementById(sectionId);
    if (!el) return;
    el.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start',
    });
  };

  return (
    <div className="relative min-h-screen flex flex-col overflow-x-hidden bg-[#F7F4EE] text-[#1F1B16] dark:bg-[#0B1120] dark:text-[#E8EDF4] transition-colors duration-200">
      {/* Subtle Ambient Blue Top Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[540px] bg-[radial-gradient(ellipse_80%_55%_at_50%_-10%,rgba(30,64,175,0.08),transparent_72%)] dark:bg-[radial-gradient(ellipse_85%_55%_at_50%_-10%,rgba(59,130,246,0.18),transparent_72%)]"
      />

      {/* Sticky Header */}
      <header className="sticky top-0 z-30 border-b border-[#1F1B16]/8 dark:border-[#93C5FD]/10 bg-[#FDFBF7]/85 dark:bg-[#0B1120]/82 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <BrandMark />
            <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-md border border-[#1E40AF]/15 bg-[#EEF2FA] text-[#1E40AF] dark:border-[#60A5FA]/20 dark:bg-[#1E3A8A]/30 dark:text-[#93C5FD] font-mono text-[10px] tracking-[0.06em] uppercase">
              Product Tour
            </span>
          </div>

          <nav className="hidden lg:flex items-center gap-6" aria-label="Page sections">
            {NAV_ANCHORS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => scrollToSection(item.id)}
                className="text-xs font-medium text-[#5E554A] hover:text-[#1E40AF] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] transition-colors duration-150 cursor-pointer"
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2.5 sm:gap-3 flex-shrink-0">
            {firstName && (
              <span className="hidden md:inline-block text-xs text-[#5E554A] dark:text-[#94A3B8] pr-1 truncate max-w-[140px]">
                Hi, <span className="font-medium text-[#1F1B16] dark:text-[#E2E8F0]">{firstName}</span>
              </span>
            )}
            <ThemeToggle />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={logout}
              leftIcon={<LogOut className="h-3.5 w-3.5" strokeWidth={1.6} />}
            >
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <main className="relative z-10 flex-1">
        {/* 1. Hero Section */}
        <section className="max-w-6xl mx-auto px-5 sm:px-8 pt-12 pb-16 sm:pt-16 sm:pb-20 lg:pt-20 lg:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            {/* Hero Copy */}
            <div className="lg:col-span-6 animate-welcomeEnter">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-[#1E40AF]/20 bg-[#EEF2FA]/90 text-[#1E40AF] dark:border-[#60A5FA]/25 dark:bg-[#172554]/60 dark:text-[#93C5FD] font-mono text-[11px] uppercase tracking-[0.12em]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#1E40AF] dark:bg-[#60A5FA]" />
                YOUR INTELLIGENT WORKSPACE
              </div>

              <h1 className="mt-5 font-serif text-[38px] sm:text-[48px] lg:text-[54px] font-normal leading-[1.08] tracking-[-0.025em] text-[#1F1B16] dark:text-[#F8FAFC]">
                Every document. One intelligent workspace.
              </h1>

              <p className="mt-4 text-[16px] sm:text-[17px] text-[#5E554A] dark:text-[#94A3B8] leading-[1.65] max-w-xl">
                DocuWise brings together private document management, bilingual English and Hindi OCR, hybrid keyword-semantic retrieval, and AI answers verified against source page citations.
              </p>

              <div className="mt-8 flex flex-col sm:flex-row sm:items-center gap-3">
                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  onClick={handleGetStarted}
                  className="group w-full sm:w-auto px-6 shadow-[0_6px_18px_rgba(30,64,175,0.22)] dark:bg-[#2563EB] dark:hover:bg-[#3B82F6] dark:shadow-[0_6px_22px_rgba(37,99,235,0.32)]"
                  rightIcon={
                    <ArrowRight
                      className="h-4 w-4 transition-transform duration-200 ease-out group-hover:translate-x-1 motion-reduce:transform-none"
                      strokeWidth={1.75}
                    />
                  }
                >
                  Get Started
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={() => scrollToSection('capabilities')}
                  className="w-full sm:w-auto dark:bg-[#11192C]/80 dark:border-[#93C5FD]/15 dark:hover:bg-[#17223B] dark:hover:border-[#60A5FA]/35"
                  rightIcon={<ChevronDown className="h-4 w-4 opacity-75" strokeWidth={1.6} />}
                >
                  Explore Features
                </Button>
              </div>
            </div>

            {/* Hero Animated Workspace Illustration */}
            <div className="lg:col-span-6 animate-welcomeEnter" style={{ animationDelay: '100ms' }}>
              <div className="relative rounded-2xl border border-[#1F1B16]/10 bg-[#FDFBF7]/95 dark:border-[#93C5FD]/15 dark:bg-[#11192C]/90 dark:backdrop-blur-md p-5 sm:p-6 shadow-[0_14px_38px_rgba(31,27,22,0.08)] dark:shadow-[0_20px_50px_rgba(2,6,23,0.65)]">
                {/* Simulated Search Pill */}
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[#1F1B16]/10 bg-[#F7F4EE] dark:border-[#60A5FA]/20 dark:bg-[#0B1120] px-3.5 py-2.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <Search className="h-3.5 w-3.5 text-[#1E40AF] dark:text-[#60A5FA] flex-shrink-0" strokeWidth={1.7} />
                    <span className="font-mono text-xs text-[#1F1B16] dark:text-[#CBD5E1] truncate">
                      Hybrid · &ldquo;termination notice Clause 14.2&rdquo;
                    </span>
                  </div>
                  <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E3A8A]/45 dark:text-[#93C5FD] flex-shrink-0">
                    BM25 + RRF
                  </span>
                </div>

                {/* Floating Indexed File Card */}
                <div className="mt-4 animate-welcomeFloat rounded-xl border border-[#1F1B16]/10 bg-[#F7F4EE]/85 dark:border-[#93C5FD]/12 dark:bg-[#0E1629] p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="h-4 w-4 text-[#1E40AF] dark:text-[#60A5FA] flex-shrink-0" strokeWidth={1.6} />
                      <span className="text-xs font-medium text-[#1F1B16] dark:text-[#F1F5F9] truncate">
                        Master_Services_Agreement.pdf
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#ECFDF3] text-[#15803D] dark:bg-[#132920] dark:text-[#5CD693] font-mono text-[10px] flex-shrink-0">
                      <Check className="h-3 w-3" strokeWidth={1.75} /> Indexed
                    </span>
                  </div>
                  <p className="text-xs text-[#5E554A] dark:text-[#94A3B8] leading-relaxed">
                    &ldquo;Either party may terminate for convenience upon 30 calendar days prior written notice...&rdquo;
                  </p>
                </div>

                {/* Grounded AI Citation Block */}
                <div className="mt-3.5 rounded-xl border border-[#1E40AF]/20 bg-[#EEF2FA]/65 dark:border-[#38BDF8]/25 dark:bg-[#122240]/85 p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1E40AF] dark:text-[#7DD3FC]">
                      <Sparkles className="h-3.5 w-3.5" strokeWidth={1.7} />
                      Grounded AI Synthesis
                    </span>
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#FDFBF7] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#0B1120] dark:text-[#93C5FD] dark:border-[#60A5FA]/30">
                      p. 14 cited
                    </span>
                  </div>
                  <p className="text-xs text-[#1F1B16] dark:text-[#E2E8F0] leading-relaxed">
                    Notice period is 30 calendar days in writing prior to termination, linked directly to Section 14.2.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 2. Core Capabilities */}
        <RevealSection
          id="capabilities"
          className="border-t border-[#1F1B16]/8 dark:border-[#93C5FD]/10 bg-[#EFE9DF]/40 dark:bg-[#0D1426]/70 py-16 sm:py-20"
        >
          <div className="max-w-6xl mx-auto px-5 sm:px-8">
            <div className="max-w-2xl mb-10">
              <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#1E40AF] dark:text-[#60A5FA]">
                Core Capabilities
              </p>
              <h2 className="mt-2 font-serif text-3xl sm:text-[36px] font-normal tracking-[-0.02em] text-[#1F1B16] dark:text-[#F8FAFC]">
                Built for structured files, scans, and verifiable answers
              </h2>
              <p className="mt-2.5 text-sm sm:text-[15px] text-[#5E554A] dark:text-[#94A3B8] leading-relaxed">
                Four connected modules handle ingestion, bilingual recognition, hybrid search, and source-grounded reasoning.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {CAPABILITIES.map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.step}
                    to={item.path}
                    aria-label={`${item.title} — ${item.actionLabel}`}
                    className="group h-full flex flex-col justify-between rounded-2xl border border-[#1F1B16]/10 bg-[#FDFBF7]/95 p-6 shadow-[0_1px_2px_rgba(31,27,22,0.04)] cursor-pointer hover:-translate-y-0.5 hover:border-[#1E40AF]/40 hover:shadow-[0_12px_28px_rgba(30,64,175,0.1)] active:translate-y-0 active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E40AF]/50 focus-visible:ring-offset-2 focus-visible:ring-offset-[#EFE9DF] dark:border-[#93C5FD]/12 dark:bg-[#11192C]/85 dark:backdrop-blur-md dark:shadow-[0_4px_20px_rgba(2,6,23,0.45)] dark:hover:border-[#60A5FA]/45 dark:hover:bg-[#152038]/95 dark:hover:shadow-[0_14px_32px_rgba(2,6,23,0.7)] dark:focus-visible:ring-[#60A5FA]/60 dark:focus-visible:ring-offset-[#0D1426] transition-[transform,border-color,box-shadow,background-color] duration-200 ease-out motion-reduce:transform-none"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-3">
                        <div className="h-10 w-10 rounded-xl border border-[#1E40AF]/15 bg-[#EEF2FA] text-[#1E40AF] group-hover:bg-[#1E40AF] group-hover:text-white group-focus-visible:bg-[#1E40AF] group-focus-visible:text-white dark:border-[#60A5FA]/20 dark:bg-[#1E3A8A]/25 dark:text-[#60A5FA] dark:group-hover:bg-[#2563EB] dark:group-hover:text-white dark:group-focus-visible:bg-[#2563EB] dark:group-focus-visible:text-white flex items-center justify-center transition-colors duration-200">
                          <Icon className="h-4.5 w-4.5" strokeWidth={1.6} />
                        </div>
                        <span className="font-mono text-[11px] text-[#7B7266] dark:text-[#64748B] tabular-nums">
                          Module {item.step}
                        </span>
                      </div>

                      <h3 className="mt-5 text-base font-medium text-[#1F1B16] dark:text-[#F1F5F9] group-hover:text-[#1E40AF] dark:group-hover:text-[#93C5FD] transition-colors duration-200">
                        {item.title}
                      </h3>
                      <p className="mt-2 text-sm text-[#5E554A] dark:text-[#94A3B8] leading-relaxed">
                        {item.description}
                      </p>

                      {item.demo}
                    </div>

                    <div className="mt-4 pt-3 border-t border-[#1F1B16]/8 dark:border-[#93C5FD]/10 flex items-center justify-between text-xs font-medium text-[#5E554A] group-hover:text-[#1E40AF] group-focus-visible:text-[#1E40AF] dark:text-[#94A3B8] dark:group-hover:text-[#93C5FD] dark:group-focus-visible:text-[#93C5FD] transition-colors duration-200">
                      <span>{item.actionLabel}</span>
                      <ArrowRight
                        className="h-4 w-4 transition-transform duration-200 ease-out group-hover:translate-x-1 group-focus-visible:translate-x-1 motion-reduce:transform-none"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    </div>
                  </Link>
                );
              })}
            </div>
          </div>
        </RevealSection>

        {/* 3. How DocuWise Works */}
        <RevealSection
          id="workflow"
          className="border-t border-[#1F1B16]/8 dark:border-[#93C5FD]/10 py-16 sm:py-20"
        >
          <div className="max-w-6xl mx-auto px-5 sm:px-8">
            <div className="max-w-2xl mb-10">
              <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#1E40AF] dark:text-[#60A5FA]">
                How DocuWise Works
              </p>
              <h2 className="mt-2 font-serif text-3xl sm:text-[36px] font-normal tracking-[-0.02em] text-[#1F1B16] dark:text-[#F8FAFC]">
                From raw upload to verified page citations
              </h2>
              <p className="mt-2.5 text-sm sm:text-[15px] text-[#5E554A] dark:text-[#94A3B8] leading-relaxed">
                Documents are indexed once into dual lexical and vector stores, then queried in real time through Reciprocal Rank Fusion and grounded Gemini synthesis.
              </p>
            </div>

            <WorkflowDiagram />
          </div>
        </RevealSection>

        {/* 4. Explore Search Intelligence */}
        <RevealSection
          id="search-demo"
          className="border-t border-[#1F1B16]/8 dark:border-[#93C5FD]/10 bg-[#EFE9DF]/40 dark:bg-[#0D1426]/70 py-16 sm:py-20"
        >
          <div className="max-w-6xl mx-auto px-5 sm:px-8">
            <div className="max-w-2xl mb-10">
              <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#1E40AF] dark:text-[#60A5FA]">
                Explore Search Intelligence
              </p>
              <h2 className="mt-2 font-serif text-3xl sm:text-[36px] font-normal tracking-[-0.02em] text-[#1F1B16] dark:text-[#F8FAFC]">
                Three retrieval modes tailored to how you search
              </h2>
              <p className="mt-2.5 text-sm sm:text-[15px] text-[#5E554A] dark:text-[#94A3B8] leading-relaxed">
                Switch between Keyword, Semantic, and Hybrid modes below to see how exact document codes and natural-language concepts are matched.
              </p>
            </div>

            <SearchIntelligenceDemo />
          </div>
        </RevealSection>

        {/* 5. AI Question Answering / RAG Demonstration */}
        <RevealSection
          id="rag-demo"
          className="border-t border-[#1F1B16]/8 dark:border-[#93C5FD]/10 py-16 sm:py-20"
        >
          <div className="max-w-6xl mx-auto px-5 sm:px-8">
            <div className="max-w-2xl mb-10">
              <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#1E40AF] dark:text-[#60A5FA]">
                AI Question Answering &amp; Grounding
              </p>
              <h2 className="mt-2 font-serif text-3xl sm:text-[36px] font-normal tracking-[-0.02em] text-[#1F1B16] dark:text-[#F8FAFC]">
                Answers backed by evidence, never guesswork
              </h2>
              <p className="mt-2.5 text-sm sm:text-[15px] text-[#5E554A] dark:text-[#94A3B8] leading-relaxed">
                Inspect how DocuWise links every supported claim directly to its source page—and cleanly abstains without fake citations when documents lack evidence.
              </p>
            </div>

            <RagShowcaseDemo />
          </div>
        </RevealSection>

        {/* Final CTA */}
        <RevealSection className="border-t border-[#1F1B16]/8 dark:border-[#93C5FD]/10 bg-[#EFE9DF]/40 dark:bg-[#0D1426]/70 py-16 sm:py-22">
          <div className="max-w-4xl mx-auto px-5 sm:px-8 text-center">
            <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#1E40AF] dark:text-[#60A5FA]">
              Ready When You Are
            </p>
            <h2 className="mt-3 font-serif text-3xl sm:text-[42px] font-normal tracking-[-0.025em] text-[#1F1B16] dark:text-[#F8FAFC] leading-tight">
              Your documents deserve a smarter workspace.
            </h2>
            <p className="mt-3.5 text-sm sm:text-[16px] text-[#5E554A] dark:text-[#94A3B8] max-w-xl mx-auto leading-relaxed">
              Enter your private DocuWise workspace to upload files, inspect bilingual OCR output, search across your corpus, and ask cited AI questions.
            </p>
            <div className="mt-8 flex justify-center">
              <Button
                type="button"
                variant="primary"
                size="lg"
                onClick={handleGetStarted}
                className="group px-7 shadow-[0_8px_24px_rgba(30,64,175,0.24)] dark:bg-[#2563EB] dark:hover:bg-[#3B82F6] dark:shadow-[0_8px_28px_rgba(37,99,235,0.34)]"
                rightIcon={
                  <ArrowRight
                    className="h-4 w-4 transition-transform duration-200 ease-out group-hover:translate-x-1 motion-reduce:transform-none"
                    strokeWidth={1.75}
                  />
                }
              >
                Get Started
              </Button>
            </div>
          </div>
        </RevealSection>
      </main>

      {/* Footer */}
      <footer className="relative z-10 border-t border-[#1F1B16]/8 dark:border-[#93C5FD]/10 py-8 bg-[#FDFBF7]/70 dark:bg-[#090E1A]">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#7B7266] dark:text-[#64748B]">
          <BrandMark size={22} />
          <div className="flex flex-wrap items-center justify-center gap-5">
            {NAV_ANCHORS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => scrollToSection(item.id)}
                className="hover:text-[#1F1B16] dark:hover:text-[#CBD5E1] transition-colors cursor-pointer"
              >
                {item.label}
              </button>
            ))}
          </div>
          <p className="font-mono tabular-nums">&copy; {new Date().getFullYear()} DocuWise</p>
        </div>
      </footer>
    </div>
  );
};

export default WelcomePage;
