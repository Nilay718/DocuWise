import React from 'react';
import { Link } from 'react-router-dom';
import { FileText, Search, MessageSquare, Shield, ArrowRight, Check } from 'lucide-react';
import Button from '../components/common/Button';
import BrandMark from '../components/common/BrandMark';
import ThemeToggle from '../components/common/ThemeToggle';

const LandingPage = () => {

  const capabilities = [
    {
      title: 'Multi-format & OCR extraction',
      description: 'Ingests PDF, DOCX, XLSX, PPTX, MD, CSV, TXT, and scanned JPG or PNG pages with English and Hindi OCR confidence warnings.',
      icon: FileText,
    },
    {
      title: 'Hybrid retrieval',
      description: 'Combines BM25 keyword matching and dense vector search so technical terms and phrasing both surface.',
      icon: Search,
    },
    {
      title: 'Page-cited answers',
      description: 'Every Q&A reply links straight to the source document title, folio page number, and quoted chunk.',
      icon: MessageSquare,
    },
    {
      title: 'Private user vaults',
      description: 'Documents, indexes, and chat threads stay scoped to each account and isolated from other users.',
      icon: Shield,
    },
  ];

  return (
    <div className="min-h-screen bg-[#F7F4EE] text-[#1F1B16] dark:bg-[#0F141B] dark:text-[#E8EDF4] flex flex-col">
      {/* Quiet Top Navigation */}
      <header className="border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#F7F4EE] dark:bg-[#0F141B]">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <Link to="/" className="focus:outline-none">
            <BrandMark />
          </Link>
          <div className="flex items-center gap-4 sm:gap-6">
            <ThemeToggle />
            <Link
              to="/login"
              className="text-sm font-medium text-[#5E554A] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4] transition-colors duration-150"
            >
              Sign in
            </Link>
            <Link to="/register">
              <Button variant="primary" size="sm">Create account</Button>
            </Link>
          </div>
        </div>
      </header>

      {/* Asymmetric Split Hero with Coded Product Preview */}
      <main className="flex-1">
        <section className="max-w-6xl mx-auto px-6 pt-14 pb-20 lg:pt-20 lg:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-10 items-center">
            {/* Left: Editorial Copy */}
            <div className="lg:col-span-6 space-y-6">
              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-[#EFE9DF] border border-[#1F1B16]/10 dark:bg-[#1C2533] dark:border-[#E6EBF2]/12 text-xs font-mono text-[#5E554A] dark:text-[#A5B1C2]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#1E40AF] dark:bg-[#7FA4F0]" />
                PDF · DOCX · XLSX · PPTX · MD · CSV · TXT · Hindi & English OCR
              </div>

              <h1 className="font-serif text-[40px] sm:text-[52px] lg:text-[58px] font-normal leading-[1.06] tracking-[-0.025em] text-[#1F1B16] dark:text-[#E8EDF4]">
                Read every document through exact page citations
              </h1>

              <p className="text-[17px] text-[#5E554A] dark:text-[#A5B1C2] leading-[1.6] max-w-lg">
                DocuWise indexes your uploaded PDFs, office files, and scanned images into a private archive where every answer points back to its folio page and verbatim excerpt.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <Link to="/register">
                  <Button size="lg" rightIcon={<ArrowRight className="h-4 w-4" strokeWidth={1.5} />}>
                    Create archive
                  </Button>
                </Link>
                <Link to="/login">
                  <Button variant="outline" size="lg">
                    Sign in
                  </Button>
                </Link>
              </div>
            </div>

            {/* Right: Moment #1 — Real Cited-Q&A Product Preview */}
            <div className="lg:col-span-6">
              <div className="bg-[#FDFBF7] dark:bg-[#161D27] rounded-2xl border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 shadow-[0_8px_24px_rgba(31,27,22,0.06)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.4)] overflow-hidden">
                {/* Preview Window Header */}
                <div className="px-5 py-3.5 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#EFE9DF]/70 dark:bg-[#1C2533] flex items-center justify-between">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileText className="h-4 w-4 text-[#1E40AF] dark:text-[#7FA4F0] flex-shrink-0" strokeWidth={1.5} />
                    <span className="text-xs font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">
                      Vendor_Master_Services_2026.pdf
                    </span>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0 font-mono text-[11px] text-[#5E554A] dark:text-[#A5B1C2] tabular-nums">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#ECFDF3] text-[#15803D] border border-[#15803D]/20 dark:bg-[#132920] dark:text-[#5CD693] dark:border-[#34D399]/25">
                      <Check className="h-3 w-3" strokeWidth={1.75} /> Indexed
                    </span>
                    <span>24 pages</span>
                  </div>
                </div>

                {/* Preview Body */}
                <div className="p-5 space-y-4">
                  {/* Question */}
                  <div className="flex justify-end">
                    <div className="bg-[#1F1B16] text-[#FDFBF7] dark:bg-[#243248] dark:text-[#E8EDF4] text-sm px-4 py-2.5 rounded-xl rounded-tr-sm max-w-[85%]">
                      What notice period applies if either party terminates for convenience?
                    </div>
                  </div>

                  {/* Grounded Answer + Folio Citation Slips */}
                  <div className="bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 rounded-xl rounded-tl-sm p-4 space-y-3.5">
                    <p className="text-sm text-[#1F1B16] dark:text-[#E8EDF4] leading-relaxed">
                      Either party may terminate for convenience with <span className="font-medium">30 calendar days</span> prior written notice, subject to settling undisputed invoices accrued through the effective date.
                    </p>

                    <div className="pt-3 border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 space-y-2">
                      <p className="text-xs font-medium text-[#7B7266] dark:text-[#7D8A9C]">Cited sources</p>

                      <div className="bg-[#FDFBF7] dark:bg-[#161D27] rounded-lg p-3 border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <FileText className="h-3.5 w-3.5 text-[#5E554A] dark:text-[#A5B1C2] flex-shrink-0" strokeWidth={1.5} />
                            <span className="text-xs font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">
                              Vendor_Master_Services_2026.pdf
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25 font-mono text-[11px] tabular-nums flex-shrink-0">
                              p. 11
                            </span>
                          </div>
                          <span className="font-mono text-[11px] text-[#7B7266] dark:text-[#7D8A9C] tabular-nums flex-shrink-0">
                            94% match
                          </span>
                        </div>
                        <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed line-clamp-2">
                          &quot;Section 14.2: Client or Provider may terminate any active Statement of Work for convenience upon thirty (30) calendar days written notice delivered under Section 18.&quot;
                        </p>
                      </div>

                      <div className="bg-[#FDFBF7] dark:bg-[#161D27] rounded-lg p-3 border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="h-3.5 w-3.5 text-[#5E554A] dark:text-[#A5B1C2] flex-shrink-0" strokeWidth={1.5} />
                          <span className="text-xs font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">
                            Scanned_Addendum_Hindi_Eng.png
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25 font-mono text-[11px] tabular-nums flex-shrink-0">
                            p. 1
                          </span>
                        </div>
                        <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#B45309] border border-[#B45309]/20 dark:bg-[#2A2112] dark:text-[#F5B951] dark:border-[#F59E0B]/25 font-mono text-[11px] flex-shrink-0">
                          Low OCR
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities Strip */}
        <section className="border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#EFE9DF]/45 dark:bg-[#141B24] py-16">
          <div className="max-w-6xl mx-auto px-6">
            <div className="max-w-xl mb-10">
              <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                Built for verifiable document work
              </h2>
              <p className="mt-2 text-sm text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">
                Upload raw scans or structured files, inspect extracted text alongside the original document, and verify every answer against its source page.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {capabilities.map((item) => (
                <div
                  key={item.title}
                  className="bg-[#FDFBF7] dark:bg-[#161D27] p-5 rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 space-y-3"
                >
                  <div className="h-9 w-9 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center text-[#1F1B16] dark:text-[#E8EDF4]">
                    <item.icon className="h-4 w-4" strokeWidth={1.5} />
                  </div>
                  <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">{item.title}</h3>
                  <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">{item.description}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#F7F4EE] dark:bg-[#0F141B] py-8">
        <div className="max-w-6xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#7B7266] dark:text-[#7D8A9C]">
          <BrandMark size={22} />
          <p className="font-mono tabular-nums">&copy; {new Date().getFullYear()} DocuWise</p>
        </div>
      </footer>
    </div>
  );
};

export default LandingPage;
