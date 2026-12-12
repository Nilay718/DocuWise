import React, { useState, useEffect, useRef } from 'react';
import {
  Search as SearchIcon, FileText, FileType, File, Image, ArrowRight, Loader, AlertCircle, RotateCcw,
} from 'lucide-react';
import { search } from '../api/searchApi';
import Button from '../components/common/Button';
import Card from '../components/common/Card';
import EmptyState from '../components/common/EmptyState';
import Pagination from '../components/common/Pagination';
import { useNavigate, useSearchParams } from 'react-router-dom';

export const SEARCH_PAGE_SIZE = 20;

const HIGHLIGHT_STOPWORDS = new Set([
  'an', 'as', 'at', 'by', 'do', 'go', 'he', 'if', 'in', 'is', 'it',
  'me', 'my', 'no', 'of', 'on', 'or', 'so', 'to', 'up', 'us', 'we',
]);

const SEARCH_TYPES = [
  {
    id: 'hybrid',
    label: 'Hybrid',
    desc: 'Combines keyword matching and semantic understanding to find documents using both exact terms and related meaning. Best for balanced, comprehensive searches.',
    emptyHint: 'Try different keywords or describe your query in more detail.',
  },
  {
    id: 'keyword',
    label: 'Keyword',
    desc: 'Finds documents containing your exact words, phrases, or document codes. Best for names, IDs, technical terms, and precise matches.',
    emptyHint: 'Try different exact terms, phrases, or document codes.',
  },
  {
    id: 'semantic',
    label: 'Semantic',
    desc: 'Understands the meaning and context of your query to find conceptually related passages, even when the exact words are different. Best for natural-language questions.',
    emptyHint: 'Try a more descriptive query or switch to Keyword or Hybrid search.',
  },
];

const FILE_TYPE_ICONS = {
  pdf: FileText,
  docx: FileType,
  txt: File,
  jpg: Image,
  jpeg: Image,
  png: Image,
};

export const formatScoreLabel = (score, mode) => {
  if (typeof score !== 'number' || score <= 0) return null;
  if (mode === 'keyword') {
    return `BM25 Score: ${score.toFixed(2)}`;
  }
  if (mode === 'hybrid') {
    return `RRF Score: ${score.toFixed(4)}`;
  }
  if (score <= 1) {
    return `Similarity: ${(score * 100).toFixed(0)}%`;
  }
  return `Score: ${score.toFixed(2)}`;
};

export const formatSearchTimeSuffix = (searchTimeMs) => (
  typeof searchTimeMs === 'number' && Number.isFinite(searchTimeMs) && searchTimeMs >= 0
    ? ` · ${searchTimeMs} ms`
    : ''
);

export const parseSearchUrlState = (searchParams) => {
  const q = (searchParams.get('q') || '').trim();
  const rawType = searchParams.get('type');
  const type = SEARCH_TYPES.some((t) => t.id === rawType) ? rawType : 'hybrid';
  const rawPage = Number.parseInt(searchParams.get('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
  return { q, type, page };
};

export const buildSearchUrlParams = (q, type = 'hybrid', page = 1) => {
  const params = new URLSearchParams();
  const trimmed = (q || '').trim();
  if (trimmed) {
    params.set('q', trimmed);
    const validType = SEARCH_TYPES.some((t) => t.id === type) ? type : 'hybrid';
    params.set('type', validType);
    if (page > 1) {
      params.set('page', String(page));
    }
  }
  return params;
};

export const extractHighlightTerms = (q) => {
  if (!q || typeof q !== 'string') return [];
  const trimmed = q.trim();
  if (!trimmed) return [];

  const tokens = trimmed
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter((w) => w.length >= 2 && !HIGHLIGHT_STOPWORDS.has(w.toLowerCase()));

  const candidates = [];
  if (tokens.length > 1) {
    const cleanPhrase = trimmed.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (cleanPhrase.length >= 2) candidates.push(cleanPhrase);
  }
  for (const tok of tokens) {
    candidates.push(tok);
  }

  const unique = [];
  const seen = new Set();
  for (const term of candidates) {
    const lower = term.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      unique.push(term);
    }
  }
  unique.sort((a, b) => b.length - a.length);
  return unique;
};

export const splitHighlightSegments = (text, q) => {
  if (!text) return [{ text: '', match: false }];
  const terms = extractHighlightTerms(q);
  if (terms.length === 0) return [{ text, match: false }];

  // Omit '-' and '/' outside [...]: escaping '-' as '\-' throws Invalid escape under /u.
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${escaped.join('|')})(?![\\p{L}\\p{N}_])`, 'giu');

  const segments = [];
  let lastIndex = 0;
  for (const match of text.matchAll(regex)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      segments.push({ text: text.slice(lastIndex, start), match: false });
    }
    segments.push({ text: match[0], match: true });
    lastIndex = start + match[0].length;
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), match: false });
  }
  return segments.length > 0 ? segments : [{ text, match: false }];
};

const SearchPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialUrlState = parseSearchUrlState(searchParams);

  const [query, setQuery] = useState(initialUrlState.q);
  const [searchType, setSearchType] = useState(initialUrlState.type);
  const [activeSearchType, setActiveSearchType] = useState(initialUrlState.type);
  const [page, setPage] = useState(initialUrlState.page);
  const [results, setResults] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(Boolean(initialUrlState.q));
  const navigate = useNavigate();
  const lastExecutedKeyRef = useRef('');
  const requestIdRef = useRef(0);

  const executeSearch = async (searchQuery, mode, targetPage = 1) => {
    const trimmed = (searchQuery || '').trim();
    if (!trimmed) return;

    const reqId = ++requestIdRef.current;
    setLoading(true);
    setSearched(true);
    setError(null);
    try {
      const res = await search({ q: trimmed, type: mode, page: targetPage, limit: SEARCH_PAGE_SIZE });
      if (reqId !== requestIdRef.current) return;
      const data = res.data?.data || res.data;
      setResults(data);
      setActiveSearchType(data?.search_type || mode);
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      const status = err?.response?.status;
      const serverMsg = err?.response?.data?.message || err?.response?.data?.error;
      const message = status === 429
        ? 'Too many search requests. Please wait a moment and try again.'
        : (serverMsg || err?.message || 'Unable to complete search right now. Please try again.');
      setResults(null);
      setError(message);
      setActiveSearchType(mode);
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    const { q: paramQ, type: paramType, page: paramPage } = parseSearchUrlState(searchParams);
    setQuery(paramQ);
    setSearchType(paramType);
    setPage(paramPage);

    if (!paramQ) {
      lastExecutedKeyRef.current = '';
      setSearched(false);
      setResults(null);
      setError(null);
      setActiveSearchType(paramType);
      return;
    }

    const key = `${paramType}::${paramPage}::${paramQ}`;
    if (lastExecutedKeyRef.current !== key) {
      lastExecutedKeyRef.current = key;
      executeSearch(paramQ, paramType, paramPage);
    }
  }, [searchParams]);

  const handleSearch = async (e) => {
    e?.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;

    const urlState = parseSearchUrlState(searchParams);
    if (urlState.q === trimmed && urlState.type === searchType && urlState.page === 1) {
      await executeSearch(trimmed, searchType, 1);
      return;
    }
    setSearchParams(buildSearchUrlParams(trimmed, searchType, 1));
  };

  const handleModeChange = (nextType) => {
    setSearchType(nextType);
    const trimmed = query.trim();
    const urlState = parseSearchUrlState(searchParams);
    const activeQ = trimmed || urlState.q;
    if ((searched || urlState.q) && activeQ) {
      if (urlState.q === activeQ && urlState.type === nextType && urlState.page === 1) {
        executeSearch(activeQ, nextType, 1);
      } else {
        setSearchParams(buildSearchUrlParams(activeQ, nextType, 1));
      }
    }
  };

  const handlePageChange = (nextPage) => {
    const urlState = parseSearchUrlState(searchParams);
    const activeQ = urlState.q || query.trim();
    if (!activeQ || nextPage < 1) return;
    setSearchParams(buildSearchUrlParams(activeQ, urlState.type || searchType, nextPage));
  };

  const handleRetry = () => {
    const urlState = parseSearchUrlState(searchParams);
    const activeQ = urlState.q || query.trim();
    if (!activeQ) return;
    executeSearch(activeQ, urlState.type || searchType, urlState.page || page);
  };

  const highlightText = (text, q) => {
    if (!q || !text) return text;
    return splitHighlightSegments(text, q).map((seg, i) =>
      seg.match ? (
        <mark key={i} className="bg-[#FEF08A] text-[#1F1B16] dark:bg-[#4A3B14] dark:text-[#FDE68A] rounded px-0.5">
          {seg.text}
        </mark>
      ) : (
        <span key={i}>{seg.text}</span>
      )
    );
  };

  const currentSearchMode = SEARCH_TYPES.find((t) => t.id === searchType) || SEARCH_TYPES[0];
  const activeSearchMode = SEARCH_TYPES.find((t) => t.id === activeSearchType) || SEARCH_TYPES[0];
  const totalResults = results?.total || 0;
  const totalPages = Math.max(1, Math.ceil(totalResults / SEARCH_PAGE_SIZE));

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Search</h2>
        <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-1">
          Query your uploaded archive by keyword, meaning, or combined hybrid score
        </p>
      </div>

      {/* Search Bar */}
      <form onSubmit={handleSearch} className="flex gap-2">
        <div className="relative flex-1">
          <label htmlFor="search-query-input" className="sr-only">
            Search documents
          </label>
          <SearchIcon
            className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C]"
            strokeWidth={1.5}
          />
          <input
            id="search-query-input"
            name="q"
            type="text"
            aria-label="Search documents"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            className="w-full h-11 pl-10 pr-4 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-sm text-[#1F1B16] dark:text-[#E8EDF4] placeholder:text-[#7B7266]/70 dark:placeholder:text-[#7D8A9C]/70 focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
          />
        </div>
        <Button type="submit" disabled={!query.trim() || loading} size="lg" className="px-6">
          {loading ? <Loader className="h-4 w-4 animate-spin" strokeWidth={1.5} /> : 'Search'}
        </Button>
      </form>

      {/* Search Type Tabs & Description */}
      <div className="space-y-2">
        <div className="inline-flex gap-1 p-1 bg-[#EFE9DF] dark:bg-[#1C2533] border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 rounded-lg">
          {SEARCH_TYPES.map(type => (
            <button
              key={type.id}
              type="button"
              onClick={() => handleModeChange(type.id)}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors duration-150 ${searchType === type.id
                  ? 'bg-[#FDFBF7] text-[#1F1B16] shadow-[0_1px_2px_rgba(31,27,22,0.06)] dark:bg-[#161D27] dark:text-[#E8EDF4] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)]'
                  : 'text-[#5E554A] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4]'
                }`}
            >
              {type.label}
            </button>
          ))}
        </div>
        <p className="px-3 py-2 rounded-lg bg-[#FDFBF7]/75 dark:bg-[#161D27]/75 border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 text-xs text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">
          <span className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
            {currentSearchMode.label}:
          </span>{' '}
          {currentSearchMode.desc}
        </p>
      </div>

      {/* Initial State */}
      {!searched && (
        <div className="py-8">
          <EmptyState
            icon={<SearchIcon className="h-5 w-5" strokeWidth={1.5} />}
            title="Enter a query"
            description="Results show matching document excerpts, folio page numbers, and relevance scores."
          />
        </div>
      )}

      {/* Error State */}
      {searched && !loading && error && (
        <div
          role="alert"
          className="rounded-lg border border-[#B91C1C]/25 dark:border-[#EF4444]/30 bg-[#FEF2F2] dark:bg-[#2A1619] px-4 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="h-4 w-4 text-[#B91C1C] dark:text-[#FCA5A5] flex-shrink-0 mt-0.5" strokeWidth={1.5} />
            <div>
              <p className="text-sm font-medium text-[#7F1D1D] dark:text-[#FCA5A5]">Search failed</p>
              <p className="text-xs text-[#991B1B] dark:text-[#FECACA]/90 mt-0.5">{error}</p>
            </div>
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={handleRetry} className="self-start sm:self-auto">
            <RotateCcw className="h-3.5 w-3.5 mr-1.5" strokeWidth={1.5} />
            Retry
          </Button>
        </div>
      )}

      {/* Results */}
      {searched && !loading && !error && results && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs font-mono text-[#5E554A] dark:text-[#A5B1C2] tabular-nums">
              {totalResults} result{totalResults !== 1 ? 's' : ''}
              {formatSearchTimeSuffix(results.search_time_ms)}
            </p>
          </div>

          {!results.results || results.results.length === 0 ? (
            <EmptyState
              icon={<SearchIcon className="h-5 w-5" strokeWidth={1.5} />}
              title="No matching passages"
              description={activeSearchMode.emptyHint}
            />
          ) : (
            <div className="space-y-3">
              {results.results.map((result, idx) => {
                const Icon = FILE_TYPE_ICONS[result.file_type] || File;
                const handleCardClick = () => {
                  if (!result.document_id) return;
                  const pageQuery = result.page_number ? `?page=${result.page_number}` : '';
                  navigate(`/documents/${result.document_id}${pageQuery}`, {
                    state: {
                      citedPage: result.page_number,
                      citedChunk: result.chunk_text,
                      searchQuery: query,
                    },
                  });
                };

                return (
                  <Card
                    key={`${result.document_id || 'doc'}_${result.page_number || 0}_${idx}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`Open ${result.document_title || 'Document'}${result.page_number ? `, page ${result.page_number}` : ''}`}
                    className="p-4 cursor-pointer hover:border-[#1E40AF]/35 dark:hover:border-[#7FA4F0]/40 focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 dark:focus:ring-[#6B93EA]/35 transition-colors duration-150 group"
                    onClick={handleCardClick}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleCardClick();
                      }
                    }}
                  >
                    <div className="flex items-start gap-3">
                      <div className="h-9 w-9 rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] flex items-center justify-center flex-shrink-0 text-[#5E554A] dark:text-[#A5B1C2] group-hover:bg-[#EEF2FA] group-hover:text-[#1E40AF] dark:group-hover:bg-[#1E2E4A] dark:group-hover:text-[#7FA4F0] transition-colors duration-150">
                        <Icon className="h-4 w-4" strokeWidth={1.5} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center flex-wrap gap-2">
                          <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] group-hover:text-[#1E40AF] dark:group-hover:text-[#7FA4F0] transition-colors duration-150 truncate">
                            {result.document_title || 'Document'}
                          </h3>
                          {result.page_number && (
                            <span className="text-xs font-mono bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25 px-1.5 py-0.5 rounded tabular-nums">
                              p. {result.page_number}
                            </span>
                          )}
                          {result.ocr_quality_warning && (
                            <span className="text-xs bg-[#FEF3C7] text-[#B45309] border border-[#B45309]/25 dark:bg-[#2A2112] dark:text-[#F5B951] dark:border-[#F59E0B]/25 px-2 py-0.5 rounded font-medium">
                              Low OCR confidence
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] mt-1.5 line-clamp-3 leading-relaxed">
                          {highlightText(result.chunk_text || '', query)}
                        </p>
                        <div className="flex items-center gap-3 mt-2.5 text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                          {formatScoreLabel(result.relevance_score, activeSearchType) && (
                            <span>{formatScoreLabel(result.relevance_score, activeSearchType)}</span>
                          )}
                          {result.file_type && (
                            <span>{result.file_type.toUpperCase()}</span>
                          )}
                        </div>
                      </div>
                      <ArrowRight
                        className="h-4 w-4 text-[#7B7266] dark:text-[#7D8A9C] group-hover:text-[#1E40AF] dark:group-hover:text-[#7FA4F0] group-hover:translate-x-0.5 transition-[color,transform] duration-150 flex-shrink-0 mt-1"
                        strokeWidth={1.5}
                      />
                    </div>
                  </Card>
                );
              })}

              {totalPages > 1 && (
                <div className="pt-2 rounded-lg overflow-hidden border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
                  <Pagination
                    currentPage={Math.min(page, totalPages)}
                    totalPages={totalPages}
                    onPageChange={handlePageChange}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default SearchPage;
