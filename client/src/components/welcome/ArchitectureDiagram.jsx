import React from 'react';
import { Monitor, Server, Cpu, HardDrive, Layers, GitMerge, Sparkles, ArrowRight, ArrowDown } from 'lucide-react';

const ArchitectureDiagram = () => {
  const aiEngines = [
    {
      name: 'Qdrant Vector Store',
      role: 'Dense Vector Storage',
      detail: 'Persists 384-d BAAI/bge-small-en-v1.5 embeddings and owner-filtered document payloads.',
      icon: Layers,
    },
    {
      name: 'BM25 + Embeddings',
      role: 'Hybrid Retrieval Engine',
      detail: 'Combines exact lexical token scoring with semantic vector similarity via Reciprocal Rank Fusion.',
      icon: GitMerge,
    },
    {
      name: 'Google Gemini',
      role: 'Grounded Answer Generation',
      detail: 'Synthesizes cited answers and document summaries exclusively from validated context passages.',
      icon: Sparkles,
    },
  ];

  return (
    <div className="rounded-2xl border border-[#1F1B16]/10 bg-[#FDFBF7]/90 dark:border-[#93C5FD]/12 dark:bg-[#11192C]/80 dark:backdrop-blur-md p-5 sm:p-7 space-y-6 shadow-[0_4px_20px_rgba(31,27,22,0.04)] dark:shadow-[0_12px_32px_rgba(2,6,23,0.5)]">
      {/* Primary Request & Persistence Tier */}
      <div className="grid grid-cols-1 lg:grid-cols-11 gap-3 items-stretch">
        {/* Frontend */}
        <div className="lg:col-span-3 rounded-xl border border-[#1F1B16]/10 bg-[#F7F4EE]/80 dark:border-[#60A5FA]/20 dark:bg-[#0B1120]/90 p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="h-8 w-8 rounded-lg bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E3A8A]/35 dark:text-[#60A5FA] flex items-center justify-center">
                <Monitor className="h-4 w-4" strokeWidth={1.6} />
              </div>
              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#7B7266] dark:text-[#64748B]">
                Client Layer
              </span>
            </div>
            <h4 className="mt-3 text-sm font-medium text-[#1F1B16] dark:text-[#F1F5F9]">
              React + Tailwind CSS
            </h4>
            <p className="mt-1 text-xs text-[#5E554A] dark:text-[#94A3B8] leading-relaxed">
              Interactive workspace UI, document previewer, search modes, and citation-linked AI chat.
            </p>
          </div>
        </div>

        <div className="lg:col-span-1 flex items-center justify-center" aria-hidden="true">
          <ArrowRight className="hidden lg:block h-4 w-4 text-[#1E40AF] dark:text-[#60A5FA]" strokeWidth={1.75} />
          <ArrowDown className="lg:hidden h-4 w-4 text-[#1E40AF] dark:text-[#60A5FA]" strokeWidth={1.75} />
        </div>

        {/* Backend + MongoDB */}
        <div className="lg:col-span-3 rounded-xl border border-[#1F1B16]/10 bg-[#F7F4EE]/80 dark:border-[#60A5FA]/20 dark:bg-[#0B1120]/90 p-4 space-y-3">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="h-8 w-8 rounded-lg bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E3A8A]/35 dark:text-[#60A5FA] flex items-center justify-center">
                <Server className="h-4 w-4" strokeWidth={1.6} />
              </div>
              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#7B7266] dark:text-[#64748B]">
                API Gateway
              </span>
            </div>
            <h4 className="mt-3 text-sm font-medium text-[#1F1B16] dark:text-[#F1F5F9]">
              Node.js + Express
            </h4>
            <p className="mt-1 text-xs text-[#5E554A] dark:text-[#94A3B8] leading-relaxed">
              JWT authentication, strict per-user document isolation, upload handling, and service orchestration.
            </p>
          </div>

          <div className="pt-2.5 border-t border-[#1F1B16]/8 dark:border-[#93C5FD]/10 flex items-start gap-2.5">
            <HardDrive className="h-4 w-4 text-[#1E40AF] dark:text-[#60A5FA] mt-0.5 flex-shrink-0" strokeWidth={1.6} />
            <div>
              <p className="text-xs font-medium text-[#1F1B16] dark:text-[#E2E8F0]">MongoDB</p>
              <p className="text-[11px] text-[#5E554A] dark:text-[#94A3B8]">
                Stores users, document metadata, OCR status, notifications, and chat history.
              </p>
            </div>
          </div>
        </div>

        <div className="lg:col-span-1 flex items-center justify-center" aria-hidden="true">
          <ArrowRight className="hidden lg:block h-4 w-4 text-[#0284C7] dark:text-[#38BDF8]" strokeWidth={1.75} />
          <ArrowDown className="lg:hidden h-4 w-4 text-[#0284C7] dark:text-[#38BDF8]" strokeWidth={1.75} />
        </div>

        {/* FastAPI AI Service */}
        <div className="lg:col-span-3 rounded-xl border border-[#1E40AF]/25 bg-[#EEF2FA]/60 dark:border-[#38BDF8]/30 dark:bg-[#0D1E3A]/90 p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="h-8 w-8 rounded-lg bg-[#1E40AF] text-white dark:bg-[#0284C7] flex items-center justify-center">
                <Cpu className="h-4 w-4" strokeWidth={1.6} />
              </div>
              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#1E40AF] dark:text-[#7DD3FC]">
                AI Microservice
              </span>
            </div>
            <h4 className="mt-3 text-sm font-medium text-[#1F1B16] dark:text-[#F1F5F9]">
              FastAPI AI Service
            </h4>
            <p className="mt-1 text-xs text-[#5E554A] dark:text-[#CBD5E1] leading-relaxed">
              Python microservice running PyMuPDF extraction, English/Hindi Tesseract OCR, chunking, and RAG pipelines.
            </p>
          </div>
        </div>
      </div>

      {/* Connector Divider */}
      <div className="flex items-center justify-center gap-2 text-[11px] font-mono text-[#7B7266] dark:text-[#64748B]" aria-hidden="true">
        <span className="h-px flex-1 bg-[#1F1B16]/10 dark:bg-[#93C5FD]/10" />
        <span>FastAPI AI Service Subsystems</span>
        <span className="h-px flex-1 bg-[#1F1B16]/10 dark:bg-[#93C5FD]/10" />
      </div>

      {/* AI Subsystems */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {aiEngines.map((engine) => {
          const Icon = engine.icon;
          return (
            <div
              key={engine.name}
              className="rounded-xl border border-[#1F1B16]/10 bg-[#F7F4EE]/75 dark:border-[#93C5FD]/12 dark:bg-[#0B1120]/85 p-4 hover:border-[#1E40AF]/35 dark:hover:border-[#60A5FA]/35 transition-colors duration-150"
            >
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-lg bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E3A8A]/30 dark:text-[#60A5FA] flex items-center justify-center flex-shrink-0">
                  <Icon className="h-4 w-4" strokeWidth={1.6} />
                </div>
                <div className="min-w-0">
                  <h4 className="text-sm font-medium text-[#1F1B16] dark:text-[#F1F5F9] truncate">
                    {engine.name}
                  </h4>
                  <p className="font-mono text-[10px] text-[#7B7266] dark:text-[#64748B]">
                    {engine.role}
                  </p>
                </div>
              </div>
              <p className="mt-2.5 text-xs text-[#5E554A] dark:text-[#94A3B8] leading-relaxed">
                {engine.detail}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default ArchitectureDiagram;
