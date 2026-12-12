import React, { useState } from 'react';
import { Search, FileText, Hash, Sparkles, GitMerge } from 'lucide-react';

const MODES = {
  keyword: {
    id: 'keyword',
    label: 'Keyword Search',
    badge: 'BM25 Exact Lexical',
    icon: Hash,
    query: 'INV-2026-4409 compliance addendum',
    summary:
      'Matches exact words, document codes, handles, and technical tokens using BM25 scoring. Ideal when precise terminology or alphanumeric identifiers matter.',
    explanation:
      'Pure lexical token matching ensures exact document codes surface immediately without semantic drift, while rejecting unrelated documents that lack those terms.',
    results: [
      {
        doc: 'Vendor_Compliance_Addendum.pdf',
        page: 'p. 3',
        tag: 'Exact Token Match',
        snippet:
          'Reference code INV-2026-4409 governs the regional retention addendum signed across procurement records.',
      },
      {
        doc: 'Audit_Log_Summary_2026.docx',
        page: 'p. 8',
        tag: 'Keyword Match',
        snippet:
          'Filing updated under compliance addendum verification checklist prior to quarterly archive seal.',
      },
    ],
  },
  semantic: {
    id: 'semantic',
    label: 'Semantic Search',
    badge: 'Qdrant Dense Vectors',
    icon: Sparkles,
    query: 'How long are vendor invoices stored before archival cleanup?',
    summary:
      'Embeds natural-language queries with BAAI/bge-small-en-v1.5 and searches Qdrant by meaning—surfacing related passages even when wording differs.',
    explanation:
      'Captures conceptual similarity (e.g., "invoices stored" matching "retention period for billing records"), with similarity thresholds filtering out unrelated noise.',
    results: [
      {
        doc: 'Records_Retention_Policy.pdf',
        page: 'p. 11',
        tag: 'Conceptual Match',
        snippet:
          'Financial billing ledgers and supplier statements must remain preserved for seven fiscal years from final settlement.',
      },
      {
        doc: 'Governance_Handbook_Hindi_Eng.png',
        page: 'p. 2',
        tag: 'Meaning + OCR',
        snippet:
          'विभागीय लेखा अभिलेखों का संरक्षण निर्धारित अवधि तक सुरक्षित रखा जाएगा। (Departmental accounting records preserved for the scheduled term.)',
      },
    ],
  },
  hybrid: {
    id: 'hybrid',
    label: 'Hybrid Search',
    badge: 'BM25 + Semantic + RRF',
    icon: GitMerge,
    query: 'What notice applies under Clause 14.2 for vendor termination?',
    summary:
      'Executes Keyword (BM25) and Semantic (Qdrant) retrieval in parallel, merging rankings with Reciprocal Rank Fusion (RRF) for balanced recall and precision.',
    explanation:
      'Passages containing both exact clause identifiers ("Clause 14.2") and conceptual phrasing ("vendor termination notice") rise consistently to the top.',
    results: [
      {
        doc: 'Master_Services_Agreement.pdf',
        page: 'p. 14',
        tag: 'Dual BM25 + Semantic Match',
        snippet:
          'Clause 14.2 (Termination for Convenience): Either party may end an active Statement of Work with 30 calendar days written notice.',
      },
      {
        doc: 'Procurement_FAQ_Notes.docx',
        page: 'p. 4',
        tag: 'Semantic Context',
        snippet:
          'Early vendor exit requires settling accrued invoices prior to the conclusion of the notice period.',
      },
    ],
  },
};

const SearchIntelligenceDemo = () => {
  const [selectedMode, setSelectedMode] = useState('hybrid');
  const active = MODES[selectedMode];
  const ActiveIcon = active.icon;

  return (
    <div className="rounded-2xl border border-[#1F1B16]/10 bg-[#FDFBF7]/90 dark:border-[#93C5FD]/12 dark:bg-[#11192C]/80 dark:backdrop-blur-md overflow-hidden shadow-[0_4px_20px_rgba(31,27,22,0.04)] dark:shadow-[0_12px_32px_rgba(2,6,23,0.5)]">
      {/* Top Mode Bar */}
      <div className="px-5 py-4 border-b border-[#1F1B16]/8 dark:border-[#93C5FD]/10 bg-[#EFE9DF]/55 dark:bg-[#0D1526]/90 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div role="tablist" aria-label="Search intelligence modes" className="inline-flex flex-wrap gap-1.5 rounded-xl bg-[#FDFBF7] dark:bg-[#0B1120] p-1 border border-[#1F1B16]/10 dark:border-[#93C5FD]/12">
          {Object.values(MODES).map((mode) => {
            const Icon = mode.icon;
            const isSelected = selectedMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => setSelectedMode(mode.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors duration-150 cursor-pointer ${
                  isSelected
                    ? 'bg-[#1E40AF] text-white dark:bg-[#2563EB] shadow-xs'
                    : 'text-[#5E554A] hover:text-[#1F1B16] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" strokeWidth={1.6} />
                {mode.label}
              </button>
            );
          })}
        </div>

        <span className="font-mono text-[11px] px-2.5 py-1 rounded-md border border-[#1F1B16]/10 bg-[#FDFBF7] text-[#5E554A] dark:border-[#93C5FD]/12 dark:bg-[#0B1120] dark:text-[#94A3B8] w-fit">
          Illustrative demonstration · Static sample data
        </span>
      </div>

      {/* Body */}
      <div className="p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Mode explanation & query */}
        <div className="lg:col-span-5 space-y-4">
          <div className="inline-flex items-center gap-2 font-mono text-[11px] text-[#1E40AF] dark:text-[#60A5FA]">
            <ActiveIcon className="h-3.5 w-3.5" strokeWidth={1.7} />
            <span>{active.badge}</span>
          </div>

          <h4 className="text-lg font-medium text-[#1F1B16] dark:text-[#F1F5F9]">{active.label}</h4>
          <p className="text-sm text-[#5E554A] dark:text-[#94A3B8] leading-relaxed">{active.summary}</p>

          <div className="rounded-xl border border-[#1F1B16]/10 bg-[#F7F4EE] dark:border-[#93C5FD]/10 dark:bg-[#0B1120]/80 p-3.5">
            <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#7B7266] dark:text-[#64748B]">
              How it behaves
            </p>
            <p className="mt-1.5 text-xs text-[#5E554A] dark:text-[#CBD5E1] leading-relaxed">
              {active.explanation}
            </p>
          </div>
        </div>

        {/* Right: Simulated Search Box & Illustrative Results */}
        <div className="lg:col-span-7 space-y-3.5">
          <div className="flex items-center gap-2.5 rounded-xl border border-[#1F1B16]/12 bg-[#F7F4EE] dark:border-[#60A5FA]/20 dark:bg-[#0B1120] px-4 h-11">
            <Search className="h-4 w-4 text-[#1E40AF] dark:text-[#60A5FA] flex-shrink-0" strokeWidth={1.6} />
            <span className="text-sm text-[#1F1B16] dark:text-[#E2E8F0] truncate font-mono">
              {active.query}
            </span>
          </div>

          <div className="space-y-3">
            {active.results.map((res) => (
              <div
                key={`${active.id}-${res.doc}`}
                className="rounded-xl border border-[#1F1B16]/10 bg-[#F7F4EE]/75 dark:border-[#93C5FD]/10 dark:bg-[#0E1629]/85 p-4 space-y-2 transition-colors duration-150"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="h-3.5 w-3.5 text-[#1E40AF] dark:text-[#60A5FA] flex-shrink-0" strokeWidth={1.6} />
                    <span className="text-xs font-medium text-[#1F1B16] dark:text-[#F1F5F9] truncate">
                      {res.doc}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E3A8A]/35 dark:text-[#93C5FD] dark:border-[#60A5FA]/25 font-mono text-[10px] tabular-nums">
                      {res.page}
                    </span>
                  </div>
                  <span className="font-mono text-[10px] text-[#7B7266] dark:text-[#94A3B8] px-2 py-0.5 rounded border border-[#1F1B16]/10 dark:border-[#93C5FD]/12">
                    {res.tag}
                  </span>
                </div>
                <p className="text-xs text-[#5E554A] dark:text-[#94A3B8] leading-relaxed">
                  &ldquo;{res.snippet}&rdquo;
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default SearchIntelligenceDemo;
