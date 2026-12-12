import React, { useState } from 'react';
import { FileText, MessageSquare, ShieldCheck, Check, AlertCircle } from 'lucide-react';

const SCENARIOS = {
  supported: {
    id: 'supported',
    label: 'Grounded Answer',
    question: 'What is required before terminating the vendor contract for convenience?',
    passages: [
      {
        id: 'p1',
        doc: 'Vendor_Master_Services_2026.pdf',
        page: 'p. 11',
        title: 'Section 14.2 — Termination for Convenience',
        excerpt:
          'Either party may terminate an active Statement of Work for convenience upon thirty (30) calendar days prior written notice.',
      },
      {
        id: 'p2',
        doc: 'Vendor_Master_Services_2026.pdf',
        page: 'p. 12',
        title: 'Section 14.4 — Final Settlement',
        excerpt:
          'Upon termination, Client shall settle all undisputed invoices for deliverables completed through the effective termination date.',
      },
    ],
    answerParts: [
      {
        text: 'Either party can terminate an active Statement of Work for convenience by providing 30 calendar days of prior written notice',
        cite: 'p1',
        citeLabel: '[Vendor_Master_Services_2026.pdf · p. 11]',
      },
      {
        text: ', provided that all undisputed invoices for work completed up to the effective termination date are settled',
        cite: 'p2',
        citeLabel: '[Vendor_Master_Services_2026.pdf · p. 12]',
      },
    ],
    citations: ['p1', 'p2'],
    statusLabel: 'Sufficient Document Context · 2 Supporting Citations',
  },
  unsupported: {
    id: 'unsupported',
    label: 'Strict Abstention',
    question: 'What is the vendor CEO’s personal phone number?',
    passages: [
      {
        id: 'p1',
        doc: 'Vendor_Master_Services_2026.pdf',
        page: 'p. 11',
        title: 'Section 14.2 — Termination for Convenience',
        excerpt:
          'Retrieved candidate checked against relevance grounding — does not contain personal contact details.',
      },
    ],
    answerParts: [
      {
        text: 'Your uploaded documents do not contain information about the vendor CEO’s personal phone number. DocuWise withholds unrelated citations when no passage genuinely supports the question.',
        cite: null,
        citeLabel: null,
      },
    ],
    citations: [],
    statusLabel: 'Insufficient Evidence · Empty Citations ([])',
  },
};

const RagShowcaseDemo = () => {
  const [scenarioId, setScenarioId] = useState('supported');
  const [highlightedPassage, setHighlightedPassage] = useState('p1');
  const scenario = SCENARIOS[scenarioId];

  return (
    <div className="rounded-2xl border border-[#1F1B16]/10 bg-[#FDFBF7]/90 dark:border-[#93C5FD]/12 dark:bg-[#11192C]/80 dark:backdrop-blur-md overflow-hidden shadow-[0_4px_20px_rgba(31,27,22,0.04)] dark:shadow-[0_12px_32px_rgba(2,6,23,0.5)]">
      {/* Header Bar */}
      <div className="px-5 py-4 border-b border-[#1F1B16]/8 dark:border-[#93C5FD]/10 bg-[#EFE9DF]/55 dark:bg-[#0D1526]/90 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl bg-[#FDFBF7] dark:bg-[#0B1120] p-1 border border-[#1F1B16]/10 dark:border-[#93C5FD]/12">
          {Object.values(SCENARIOS).map((item) => {
            const active = scenarioId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setScenarioId(item.id);
                  setHighlightedPassage(item.passages[0]?.id || null);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors duration-150 cursor-pointer ${
                  active
                    ? 'bg-[#1E40AF] text-white dark:bg-[#2563EB]'
                    : 'text-[#5E554A] hover:text-[#1F1B16] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#5E554A] dark:text-[#94A3B8]">
          <ShieldCheck className="h-3.5 w-3.5 text-[#15803D] dark:text-[#34D399]" strokeWidth={1.75} />
          Illustrative RAG Preview · Static sample passages
        </span>
      </div>

      {/* Split View */}
      <div className="p-5 sm:p-7 grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Sample Document + Retrieved Passages */}
        <div className="lg:col-span-6 space-y-3">
          <div className="flex items-center justify-between">
            <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-[#7B7266] dark:text-[#64748B]">
              Retrieved Source Passages
            </p>
            <span className="font-mono text-[11px] text-[#7B7266] dark:text-[#64748B]">
              Owner-scoped corpus
            </span>
          </div>

          <div className="space-y-3">
            {scenario.passages.map((p) => {
              const isHighlighted = highlightedPassage === p.id && scenario.citations.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setHighlightedPassage(p.id)}
                  className={`w-full text-left rounded-xl border p-4 transition-[border-color,background-color] duration-150 cursor-pointer ${
                    isHighlighted
                      ? 'border-[#1E40AF]/45 bg-[#EEF2FA]/90 dark:border-[#60A5FA]/50 dark:bg-[#172554]/70'
                      : 'border-[#1F1B16]/10 bg-[#F7F4EE]/75 dark:border-[#93C5FD]/10 dark:bg-[#0E1629]/85 hover:border-[#1E40AF]/25 dark:hover:border-[#60A5FA]/25'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="h-3.5 w-3.5 text-[#1E40AF] dark:text-[#60A5FA] flex-shrink-0" strokeWidth={1.6} />
                      <span className="text-xs font-medium text-[#1F1B16] dark:text-[#F1F5F9] truncate">
                        {p.doc}
                      </span>
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-[#FDFBF7] dark:bg-[#0B1120] border border-[#1F1B16]/10 dark:border-[#60A5FA]/25 font-mono text-[10px] text-[#1E40AF] dark:text-[#93C5FD] flex-shrink-0">
                      {p.page}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] font-mono text-[#7B7266] dark:text-[#64748B]">
                    {p.title}
                  </p>
                  <p className="mt-1.5 text-xs text-[#5E554A] dark:text-[#CBD5E1] leading-relaxed">
                    &ldquo;{p.excerpt}&rdquo;
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Question + Grounded AI Response + Citations */}
        <div className="lg:col-span-6 flex flex-col justify-between rounded-xl border border-[#1F1B16]/10 bg-[#F7F4EE]/80 dark:border-[#93C5FD]/12 dark:bg-[#0B1120]/85 p-5 space-y-4">
          <div className="space-y-4">
            <div className="flex justify-end">
              <div className="rounded-xl rounded-tr-sm bg-[#1F1B16] text-[#FDFBF7] dark:bg-[#1E3A8A] dark:text-[#F8FAFC] px-4 py-2.5 text-sm max-w-[90%]">
                {scenario.question}
              </div>
            </div>

            <div className="rounded-xl rounded-tl-sm border border-[#1F1B16]/10 bg-[#FDFBF7] dark:border-[#93C5FD]/12 dark:bg-[#11192C] p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-medium text-[#1E40AF] dark:text-[#60A5FA]">
                <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>DocuWise AI Response</span>
              </div>

              <p className="text-sm text-[#1F1B16] dark:text-[#E2E8F0] leading-relaxed">
                {scenario.answerParts.map((part, idx) => (
                  <React.Fragment key={idx}>
                    {part.text}
                    {part.cite && (
                      <button
                        type="button"
                        onClick={() => setHighlightedPassage(part.cite)}
                        className="inline-flex items-center mx-1 px-1.5 py-0.5 rounded bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E3A8A]/45 dark:text-[#93C5FD] dark:border-[#60A5FA]/30 font-mono text-[11px] hover:underline cursor-pointer"
                      >
                        {part.citeLabel}
                      </button>
                    )}
                  </React.Fragment>
                ))}
                {scenario.id === 'supported' && '.'}
              </p>

              <div className="pt-2.5 border-t border-[#1F1B16]/8 dark:border-[#93C5FD]/10 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                <span
                  className={`inline-flex items-center gap-1.5 ${
                    scenario.citations.length > 0
                      ? 'text-[#15803D] dark:text-[#34D399]'
                      : 'text-[#B45309] dark:text-[#FBBF24]'
                  }`}
                >
                  {scenario.citations.length > 0 ? (
                    <Check className="h-3.5 w-3.5" strokeWidth={1.75} />
                  ) : (
                    <AlertCircle className="h-3.5 w-3.5" strokeWidth={1.75} />
                  )}
                  {scenario.statusLabel}
                </span>
                {scenario.citations.length > 0 && (
                  <span className="text-[#7B7266] dark:text-[#64748B]">Click citation to highlight passage</span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default RagShowcaseDemo;
