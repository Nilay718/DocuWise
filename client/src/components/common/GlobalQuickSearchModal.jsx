import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, X, ArrowRight, Loader, Folder, File } from 'lucide-react';
import { search } from '../../api/searchApi';
import { getDocuments } from '../../api/documentApi';
import {
  formatFileSize,
  getFileIconComponent,
  mergeQuickSearchResults,
} from '../../utils/fileFormatUtils';
import StatusBadge from './StatusBadge';

const GlobalQuickSearchModal = ({ isOpen, onClose }) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const inputRef = useRef(null);
  const requestIdRef = useRef(0);
  const navigate = useNavigate();

  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    setResults([]);
    setActiveIndex(0);
    setError(null);
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 10);
    return () => clearTimeout(timer);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setError(null);
      setLoading(false);
      return;
    }

    const reqId = ++requestIdRef.current;
    const debounce = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const [docsRes, searchRes] = await Promise.allSettled([
          getDocuments({ search: trimmed, limit: 5, sort: '-createdAt' }),
          search({ q: trimmed, type: 'hybrid', limit: 6 }),
        ]);
        if (reqId !== requestIdRef.current) return;

        const titleDocs = docsRes.status === 'fulfilled' ? (docsRes.value.data?.data || []) : [];
        const searchHits = searchRes.status === 'fulfilled'
          ? (searchRes.value.data?.data?.results || searchRes.value.data?.results || [])
          : [];

        if (docsRes.status === 'rejected' && searchRes.status === 'rejected') {
          setError('Unable to search workspace right now.');
          setResults([]);
        } else {
          const combined = mergeQuickSearchResults(titleDocs, searchHits);
          setResults(combined);
          setActiveIndex(0);
        }
      } catch {
        if (reqId === requestIdRef.current) {
          setError('Unable to search workspace right now.');
          setResults([]);
        }
      } finally {
        if (reqId === requestIdRef.current) {
          setLoading(false);
        }
      }
    }, 180);

    return () => clearTimeout(debounce);
  }, [isOpen, query]);

  const openItem = useCallback((item) => {
    if (!item?.id) return;
    onClose?.();
    const pageSuffix = item.pageNumber ? `?page=${item.pageNumber}` : '';
    navigate(`/documents/${item.id}${pageSuffix}`);
  }, [navigate, onClose]);

  const openFullSearch = useCallback(() => {
    const trimmed = query.trim();
    onClose?.();
    if (trimmed) {
      navigate(`/search?q=${encodeURIComponent(trimmed)}&type=hybrid`);
    } else {
      navigate('/search');
    }
  }, [navigate, onClose, query]);

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose?.();
      return;
    }
    if (e.key === 'ArrowDown') {
      if (results.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % results.length);
      return;
    }
    if (e.key === 'ArrowUp') {
      if (results.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + results.length) % results.length);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (results.length > 0 && results[activeIndex]) {
        openItem(results[activeIndex]);
      } else if (query.trim()) {
        openFullSearch();
      }
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#1F1B16]/45 dark:bg-black/65 flex items-start justify-center p-3 sm:p-6 pt-10 sm:pt-20"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-search-title"
      onClick={() => onClose?.()}
    >
      <div
        className="w-full max-w-2xl bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl shadow-[0_12px_36px_rgba(31,27,22,0.16)] dark:shadow-[0_16px_40px_rgba(0,0,0,0.5)] overflow-hidden flex flex-col max-h-[85vh]"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <h2 id="quick-search-title" className="sr-only">
          Quick search workspace documents
        </h2>

        {/* Search Input Header */}
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[#1F1B16]/10 dark:border-[#E6EBF2]/10">
          <Search className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C] flex-shrink-0" strokeWidth={1.5} />
          <input
            ref={inputRef}
            id="global-quick-search-input"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search documents by title, content, sheet, or slide..."
            aria-label="Search workspace documents"
            aria-autocomplete="list"
            aria-controls="quick-search-listbox"
            aria-activedescendant={results[activeIndex] ? `quick-result-${results[activeIndex].id}` : undefined}
            autoComplete="off"
            className="flex-1 bg-transparent text-sm text-[#1F1B16] dark:text-[#E8EDF4] placeholder:text-[#7B7266]/70 dark:placeholder:text-[#7D8A9C]/70 focus:outline-none"
          />
          {loading && (
            <Loader className="h-4 w-4 animate-spin text-[#1E40AF] dark:text-[#7FA4F0] flex-shrink-0" strokeWidth={1.5} />
          )}
          <button
            type="button"
            onClick={() => onClose?.()}
            aria-label="Close quick search"
            className="p-1.5 rounded-lg text-[#7B7266] hover:text-[#1F1B16] hover:bg-[#EFE9DF] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4] dark:hover:bg-[#1C2533] transition-colors"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Results Body */}
        <div className="overflow-y-auto flex-1 p-2" role="region" aria-live="polite">
          {!query.trim() && (
            <div className="py-10 px-4 text-center text-xs text-[#5E554A] dark:text-[#A5B1C2] space-y-1.5">
              <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                Search your active workspace
              </p>
              <p>
                Match titles, PDF pages, spreadsheets, slides, or Markdown notes. Use Arrow keys to select and Enter to open.
              </p>
            </div>
          )}

          {query.trim() && error && (
            <div className="py-8 px-4 text-center text-xs text-[#B91C1C] dark:text-[#F88B8B]">
              {error}
            </div>
          )}

          {query.trim() && !error && !loading && results.length === 0 && (
            <div className="py-10 px-4 text-center text-xs text-[#5E554A] dark:text-[#A5B1C2] space-y-2">
              <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                No matching documents
              </p>
              <p>Try another keyword or open full Search for filter controls.</p>
            </div>
          )}

          {results.length > 0 && (
            <ul id="quick-search-listbox" role="listbox" className="space-y-1">
              {results.map((item, idx) => {
                const Icon = getFileIconComponent(item.fileType) || File;
                const isSelected = idx === activeIndex;
                return (
                  <li
                    key={item.id}
                    id={`quick-result-${item.id}`}
                    role="option"
                    aria-selected={isSelected}
                  >
                    <button
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => openItem(item)}
                      className={`w-full flex items-start gap-3 px-3 py-2.5 rounded-xl text-left transition-colors ${
                        isSelected
                          ? 'bg-[#EEF2FA] dark:bg-[#1E2E4A]'
                          : 'hover:bg-[#EFE9DF]/60 dark:hover:bg-[#1C2533]'
                      }`}
                    >
                      <div className="h-8 w-8 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center flex-shrink-0 text-[#5E554A] dark:text-[#A5B1C2] mt-0.5">
                        <Icon className="h-4 w-4" strokeWidth={1.5} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">
                            {item.title}
                          </span>
                          {item.fileType && (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#EFE9DF] dark:bg-[#1C2533] text-[#5E554A] dark:text-[#A5B1C2]">
                              {item.fileType.toUpperCase()}
                            </span>
                          )}
                          {item.pageNumber && (
                            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#EEF2FA] text-[#1E40AF] dark:bg-[#1E2E4A] dark:text-[#7FA4F0]">
                              p. {item.pageNumber}
                            </span>
                          )}
                          {item.folderName && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-[#5E554A] dark:text-[#A5B1C2]">
                              <Folder className="h-3 w-3" strokeWidth={1.5} />
                              {item.folderName}
                            </span>
                          )}
                        </div>
                        {item.snippet && (
                          <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] line-clamp-1 mt-0.5">
                            {item.snippet}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0 self-center">
                        {item.fileSize !== null && (
                          <span className="hidden sm:inline font-mono text-[11px] text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                            {formatFileSize(item.fileSize)}
                          </span>
                        )}
                        <StatusBadge status={item.status} />
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Footer Hints */}
        <div className="px-4 py-2.5 border-t border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 bg-[#F7F4EE] dark:bg-[#1C2533]/60 flex items-center justify-between gap-2 text-xs text-[#5E554A] dark:text-[#A5B1C2]">
          <div className="hidden sm:flex items-center gap-3 font-mono text-[11px]">
            <span>↑↓ Select</span>
            <span>↵ Open</span>
            <span>Esc Close</span>
          </div>
          <button
            type="button"
            onClick={openFullSearch}
            className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5]"
          >
            Open full search <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.5} />
          </button>
        </div>
      </div>
    </div>
  );
};

export default GlobalQuickSearchModal;
