import React, { useState, useEffect } from 'react';
import {
  UploadCloud,
  ScanText,
  Layers,
  Database,
  GitMerge,
  Sparkles,
  CheckCircle2,
  ArrowRight,
  ArrowDown,
  Pause,
  Play,
} from 'lucide-react';

const STAGES = [
  {
    id: 'upload',
    step: '01',
    phase: 'indexing',
    title: 'Document Upload',
    shortLabel: 'PDF · DOCX · TXT · Images',
    description:
      'Files enter through Express with owner metadata stored in MongoDB so every document remains strictly scoped to your account.',
    icon: UploadCloud,
  },
  {
    id: 'extract',
    step: '02',
    phase: 'indexing',
    title: 'Text Extraction / OCR',
    shortLabel: 'PyMuPDF + English & Hindi OCR',
    description:
      'Native digital text is extracted per page; scanned PDFs and images automatically route through bilingual English and Hindi Tesseract OCR.',
    icon: ScanText,
  },
  {
    id: 'chunk',
    step: '03',
    phase: 'indexing',
    title: 'Chunking & Embeddings',
    shortLabel: 'Overlapping chunks + BGE vectors',
    description:
      'Cleaned page text is split into overlapping semantic chunks and encoded into 384-dimensional BAAI/bge-small-en-v1.5 vectors.',
    icon: Layers,
  },
  {
    id: 'index',
    step: '04',
    phase: 'indexing',
    title: 'Qdrant + BM25 Indexing',
    shortLabel: 'Dual dense & lexical indexes',
    description:
      'Chunks and page metadata are persisted in Qdrant for dense similarity search alongside a normalized BM25 inverted lexical index.',
    icon: Database,
  },
  {
    id: 'retrieve',
    step: '05',
    phase: 'retrieval',
    title: 'Hybrid Retrieval / RRF',
    shortLabel: 'BM25 + Vector + RRF fusion',
    description:
      'Queries run across owner-filtered BM25 and Qdrant indexes, then combine cleanly using Reciprocal Rank Fusion without duplicate boosting.',
    icon: GitMerge,
  },
  {
    id: 'gemini',
    step: '06',
    phase: 'retrieval',
    title: 'Gemini AI',
    shortLabel: 'Context-only reasoning',
    description:
      'Only validated retrieved passages are passed to Gemini with strict grounding rules to synthesize a faithful response or abstain if unsupported.',
    icon: Sparkles,
  },
  {
    id: 'answer',
    step: '07',
    phase: 'retrieval',
    title: 'Grounded Answer with Citations',
    shortLabel: 'Verified source pages',
    description:
      'Responses return inline citations pointing directly to supporting document titles and page numbers—omitting unrelated sources.',
    icon: CheckCircle2,
  },
];

const WorkflowDiagram = () => {
  const [activeIndex, setActiveIndex] = useState(0);
  const [isAutoPlaying, setIsAutoPlaying] = useState(() => {
    if (typeof window === 'undefined') return true;
    return !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  });

  useEffect(() => {
    if (!isAutoPlaying) return;
    const timer = setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % STAGES.length);
    }, 2600);
    return () => clearInterval(timer);
  }, [isAutoPlaying]);

  const indexingStages = STAGES.filter((s) => s.phase === 'indexing');
  const retrievalStages = STAGES.filter((s) => s.phase === 'retrieval');
  const activeStage = STAGES[activeIndex];

  const renderNode = (stage) => {
    const idx = STAGES.findIndex((s) => s.id === stage.id);
    const isActive = idx === activeIndex;
    const isPassed = idx < activeIndex;
    const Icon = stage.icon;
    const isRetrieval = stage.phase === 'retrieval';

    return (
      <button
        key={stage.id}
        type="button"
        onClick={() => {
          setActiveIndex(idx);
          setIsAutoPlaying(false);
        }}
        aria-pressed={isActive}
        className={`group relative flex-1 min-w-0 text-left rounded-xl border p-4 transition-[transform,border-color,background-color,box-shadow] duration-200 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]/40 ${
          isActive
            ? isRetrieval
              ? 'border-[#0EA5E9]/60 bg-[#EEF6FF] shadow-[0_8px_24px_rgba(14,165,233,0.12)] dark:border-[#38BDF8]/60 dark:bg-[#0F2744]/90 dark:shadow-[0_10px_28px_rgba(56,189,248,0.16)] -translate-y-0.5 motion-reduce:transform-none'
              : 'border-[#1E40AF]/55 bg-[#EEF2FA] shadow-[0_8px_24px_rgba(30,64,175,0.12)] dark:border-[#60A5FA]/60 dark:bg-[#172554]/85 dark:shadow-[0_10px_28px_rgba(59,130,246,0.18)] -translate-y-0.5 motion-reduce:transform-none'
            : isPassed
            ? 'border-[#1E40AF]/25 bg-[#FDFBF7]/90 dark:border-[#60A5FA]/25 dark:bg-[#11192C]/80'
            : 'border-[#1F1B16]/10 bg-[#FDFBF7]/75 hover:border-[#1E40AF]/30 dark:border-[#93C5FD]/10 dark:bg-[#11192C]/65 dark:hover:border-[#60A5FA]/30'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div
            className={`h-8 w-8 rounded-lg flex items-center justify-center transition-colors duration-200 ${
              isActive
                ? isRetrieval
                  ? 'bg-[#0284C7] text-white dark:bg-[#0EA5E9]'
                  : 'bg-[#1E40AF] text-white dark:bg-[#2563EB]'
                : 'bg-[#EFE9DF] text-[#5E554A] dark:bg-[#1E293B] dark:text-[#94A3B8] group-hover:text-[#1E40AF] dark:group-hover:text-[#60A5FA]'
            }`}
          >
            <Icon className="h-4 w-4" strokeWidth={1.6} />
          </div>
          <span
            className={`font-mono text-[11px] tabular-nums ${
              isActive
                ? 'text-[#1E40AF] dark:text-[#93C5FD] font-medium'
                : 'text-[#7B7266] dark:text-[#64748B]'
            }`}
          >
            {stage.step}
          </span>
        </div>

        <p className="mt-3 text-sm font-medium text-[#1F1B16] dark:text-[#F1F5F9] leading-snug">
          {stage.title}
        </p>
        <p className="mt-1 text-[11px] font-mono text-[#7B7266] dark:text-[#94A3B8] leading-relaxed">
          {stage.shortLabel}
        </p>
      </button>
    );
  };

  return (
    <div className="space-y-6">
      {/* Phase Legend & Playback Control */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md border border-[#1E40AF]/20 bg-[#EEF2FA] text-[#1E40AF] dark:border-[#60A5FA]/25 dark:bg-[#172554]/60 dark:text-[#93C5FD] font-mono text-[11px]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#1E40AF] dark:bg-[#60A5FA]" />
            Phase 1 · Indexing Pipeline (01–04)
          </span>
          <span className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md border border-[#0284C7]/20 bg-[#EEF6FF] text-[#0369A1] dark:border-[#38BDF8]/25 dark:bg-[#0C2D48]/70 dark:text-[#7DD3FC] font-mono text-[11px]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#0284C7] dark:bg-[#38BDF8]" />
            Phase 2 · Retrieval &amp; Grounded Generation (05–07)
          </span>
        </div>

        <button
          type="button"
          onClick={() => setIsAutoPlaying((prev) => !prev)}
          className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-[#1F1B16]/12 bg-[#FDFBF7] text-xs font-medium text-[#5E554A] hover:text-[#1F1B16] dark:border-[#93C5FD]/15 dark:bg-[#11192C] dark:text-[#94A3B8] dark:hover:text-[#F1F5F9] cursor-pointer transition-colors duration-150"
        >
          {isAutoPlaying ? (
            <>
              <Pause className="h-3.5 w-3.5" strokeWidth={1.6} />
              Pause flow
            </>
          ) : (
            <>
              <Play className="h-3.5 w-3.5" strokeWidth={1.6} />
              Auto-play flow
            </>
          )}
        </button>
      </div>

      {/* Connected Pipeline Tracks */}
      <div className="space-y-4">
        {/* Track 1: Indexing */}
        <div className="rounded-2xl border border-[#1F1B16]/10 bg-[#FDFBF7]/70 dark:border-[#93C5FD]/12 dark:bg-[#0E1629]/80 p-4 sm:p-5">
          <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-[#7B7266] dark:text-[#64748B] mb-3.5">
            Asynchronous Document Indexing
          </p>
          <div className="flex flex-col lg:flex-row lg:items-stretch gap-2.5">
            {indexingStages.map((stage, i) => {
              const globalIdx = STAGES.findIndex((s) => s.id === stage.id);
              const connectorActive = activeIndex >= globalIdx + 1;
              return (
                <React.Fragment key={stage.id}>
                  {renderNode(stage)}
                  {i < indexingStages.length - 1 && (
                    <div className="flex items-center justify-center py-0.5 lg:py-0 lg:px-0.5 flex-shrink-0" aria-hidden="true">
                      <ArrowRight
                        className={`hidden lg:block h-4 w-4 transition-colors duration-200 ${
                          connectorActive
                            ? 'text-[#1E40AF] dark:text-[#60A5FA]'
                            : 'text-[#7B7266]/45 dark:text-[#475569]'
                        }`}
                        strokeWidth={1.75}
                      />
                      <ArrowDown
                        className={`lg:hidden h-4 w-4 transition-colors duration-200 ${
                          connectorActive
                            ? 'text-[#1E40AF] dark:text-[#60A5FA]'
                            : 'text-[#7B7266]/45 dark:text-[#475569]'
                        }`}
                        strokeWidth={1.75}
                      />
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </div>

        {/* Bridge Connector from Indexing -> Retrieval */}
        <div className="flex items-center justify-center gap-2 text-xs font-mono text-[#7B7266] dark:text-[#64748B]" aria-hidden="true">
          <span className="h-5 w-px bg-[#1F1B16]/15 dark:bg-[#60A5FA]/25" />
          <ArrowDown
            className={`h-4 w-4 transition-colors duration-200 ${
              activeIndex >= 4 ? 'text-[#0284C7] dark:text-[#38BDF8]' : 'text-[#7B7266]/50 dark:text-[#475569]'
            }`}
            strokeWidth={1.75}
          />
          <span className="text-[11px]">Indexed Corpus Ready for Querying</span>
          <span className="h-5 w-px bg-[#1F1B16]/15 dark:bg-[#60A5FA]/25" />
        </div>

        {/* Track 2: Retrieval & Grounded Answer */}
        <div className="rounded-2xl border border-[#1F1B16]/10 bg-[#FDFBF7]/70 dark:border-[#38BDF8]/15 dark:bg-[#0D182D]/85 p-4 sm:p-5">
          <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-[#7B7266] dark:text-[#64748B] mb-3.5">
            Real-Time Retrieval &amp; Grounded Synthesis
          </p>
          <div className="flex flex-col lg:flex-row lg:items-stretch gap-2.5">
            {retrievalStages.map((stage, i) => {
              const globalIdx = STAGES.findIndex((s) => s.id === stage.id);
              const connectorActive = activeIndex >= globalIdx + 1;
              return (
                <React.Fragment key={stage.id}>
                  {renderNode(stage)}
                  {i < retrievalStages.length - 1 && (
                    <div className="flex items-center justify-center py-0.5 lg:py-0 lg:px-0.5 flex-shrink-0" aria-hidden="true">
                      <ArrowRight
                        className={`hidden lg:block h-4 w-4 transition-colors duration-200 ${
                          connectorActive
                            ? 'text-[#0284C7] dark:text-[#38BDF8]'
                            : 'text-[#7B7266]/45 dark:text-[#475569]'
                        }`}
                        strokeWidth={1.75}
                      />
                      <ArrowDown
                        className={`lg:hidden h-4 w-4 transition-colors duration-200 ${
                          connectorActive
                            ? 'text-[#0284C7] dark:text-[#38BDF8]'
                            : 'text-[#7B7266]/45 dark:text-[#475569]'
                        }`}
                        strokeWidth={1.75}
                      />
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </div>
      </div>

      {/* Stage Detail Inspector */}
      <div
        aria-live="polite"
        className="rounded-xl border border-[#1E40AF]/20 bg-[#EEF2FA]/75 dark:border-[#60A5FA]/20 dark:bg-[#111D35]/90 px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-[#1E40AF] text-white dark:bg-[#2563EB] tabular-nums">
              Stage {activeStage.step}
            </span>
            <h4 className="text-sm font-medium text-[#1F1B16] dark:text-[#F1F5F9]">
              {activeStage.title}
            </h4>
          </div>
          <p className="mt-1.5 text-sm text-[#5E554A] dark:text-[#94A3B8] leading-relaxed">
            {activeStage.description}
          </p>
        </div>
        <span className="font-mono text-[11px] text-[#7B7266] dark:text-[#64748B] flex-shrink-0">
          Click any stage to inspect
        </span>
      </div>
    </div>
  );
};

export default WorkflowDiagram;
