import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Plus, Send, Trash2, MessageSquare, User, FileText, Loader,
  ArrowRight, AlertTriangle, HelpCircle, RotateCcw, Copy, Check,
  Download, Pencil, X, Filter, Search as SearchIcon,
} from 'lucide-react';
import * as chatApi from '../api/chatApi';
import * as documentApi from '../api/documentApi';
import Button from '../components/common/Button';
import Modal from '../components/common/Modal';
import EmptyState from '../components/common/EmptyState';
import BrandMark from '../components/common/BrandMark';
import toast from 'react-hot-toast';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  formatDate,
  getLocalDateKey,
  formatChatMessageTime,
  formatChatDateSeparator,
  formatSidebarActivity,
} from '../utils/formatters';
import {
  buildChatExportFilename,
  formatChatSessionMarkdown,
  copyTextToClipboard,
  parseScopedDocumentParams,
  extractClarificationChips,
  sanitizeMarkdownHref,
} from '../utils/chatExport';

export const buildMessageTimeline = (messages = [], options = {}) => {
  let prevDateKey = '';
  return messages.map((msg, idx) => {
    const dateKey = getLocalDateKey(msg?.createdAt, options.timeZone);
    const showDateSeparator = Boolean(dateKey && dateKey !== prevDateKey);
    if (dateKey) {
      prevDateKey = dateKey;
    }
    return {
      msg,
      idx,
      dateKey,
      dateLabel: showDateSeparator ? formatChatDateSeparator(msg.createdAt, options) : '',
      timeLabel: formatChatMessageTime(msg?.createdAt, options),
    };
  });
};

export const applyTurnToSessionList = (sessions = [], sessionId, question = '', now = new Date()) =>
  sessions.map((s) =>
    s._id === sessionId
      ? {
          ...s,
          title: !s.title || s.title === 'New Chat' ? question.substring(0, 50) : s.title,
          lastMessageAt: now,
          messageCount: (s.messageCount || 0) + 2,
        }
      : s
  );

export const extractChatErrorState = (err, question = '') => {
  const status = err?.response?.status;
  const rawErrorCode = err?.response?.data?.errorCode;
  const errorCode = rawErrorCode || (!err?.response ? 'NETWORK_ERROR' : 'AI_PROCESSING_ERROR');
  const serverMessage = err?.response?.data?.message;
  const retryAfterRaw = err?.response?.headers?.['retry-after'] || err?.response?.headers?.['Retry-After'];
  const retryAfterSec = retryAfterRaw && !Number.isNaN(Number(retryAfterRaw)) ? Math.ceil(Number(retryAfterRaw)) : null;

  const hasKnownServerMsg =
    typeof rawErrorCode === 'string' &&
    (
      rawErrorCode.startsWith('AI_PROVIDER_') ||
      rawErrorCode === 'AI_PROCESSING_ERROR' ||
      rawErrorCode === 'AI_RATE_LIMITED' ||
      rawErrorCode === 'AI_EMPTY_RESPONSE'
    ) &&
    typeof serverMessage === 'string' &&
    serverMessage.trim().length > 0;

  let message = hasKnownServerMsg
    ? serverMessage.trim()
    : status === 429 || errorCode === 'AI_RATE_LIMITED'
      ? 'Too many AI requests right now. Please wait a moment and try again.'
      : status === 504 || errorCode === 'AI_PROVIDER_TIMEOUT'
        ? 'The AI service timed out while generating a response. Please try again.'
        : status === 502 || errorCode === 'AI_EMPTY_RESPONSE'
          ? 'The AI service returned an empty response. Please try again.'
          : status === 503 || errorCode === 'AI_PROVIDER_UNAVAILABLE'
            ? 'The AI service is temporarily unavailable. Please try again in a moment.'
            : 'Unable to process your question right now. Please try again.';

  if ((status === 429 || errorCode === 'AI_RATE_LIMITED') && retryAfterSec > 0 && !/\d+\s*s/i.test(message)) {
    message = `${message} (retry in ~${retryAfterSec}s)`;
  }

  return {
    message,
    errorCode,
    retryAfter: retryAfterSec,
    question: (question || '').trim(),
    retryable: status === undefined || status >= 500 || status === 429,
  };
};

export const isProcessingErrorMessage = (msg) => {
  if (!msg || msg.role !== 'assistant') return false;
  if (msg.metadata?.is_error === true) return true;
  const text = (msg.content || '').trim();
  return (
    text.startsWith('I encountered an error while processing your question.') ||
    text.startsWith('The AI service is temporarily unavailable.') ||
    text.startsWith('The AI service timed out while generating a response.') ||
    text.startsWith('Unable to process your question right now.')
  );
};

const ChatPage = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [sessions, setSessions] = useState([]);
  const [activeSession, setActiveSession] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [pendingChipPrompt, setPendingChipPrompt] = useState(null);
  const [chatError, setChatError] = useState(null);
  const [sessionsLoading, setSessionsLoading] = useState(true);

  const [workspaceDocs, setWorkspaceDocs] = useState([]);
  const [docsLoading, setDocsLoading] = useState(false);
  const [scopedDocIds, setScopedDocIds] = useState([]);
  const [scopePickerOpen, setScopePickerOpen] = useState(false);
  const [scopeSearch, setScopeSearch] = useState('');
  const [scopeSaving, setScopeSaving] = useState(false);

  const [editingSessionId, setEditingSessionId] = useState(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [renamingSession, setRenamingSession] = useState(false);
  const [pendingDeleteSession, setPendingDeleteSession] = useState(null);
  const [deletingSession, setDeletingSession] = useState(false);

  const [copyFeedback, setCopyFeedback] = useState({});
  const copyTimersRef = useRef({});
  const lastCopyAnnouncementRef = useRef('');

  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const scopeContainerRef = useRef(null);
  const handledPromptRef = useRef(null);
  const handledSessionParamRef = useRef(null);
  const handledScopeParamRef = useRef(null);

  useEffect(() => {
    loadSessions();
    loadWorkspaceDocs();
    return () => {
      Object.values(copyTimersRef.current).forEach((timerId) => clearTimeout(timerId));
    };
  }, []);

  useEffect(() => {
    if (!scopePickerOpen) {
      setScopeSearch('');
      return;
    }
    const handleKey = (e) => {
      if (e.key === 'Escape') {
        setScopePickerOpen(false);
      }
    };
    const handleClickOutside = (e) => {
      if (scopeContainerRef.current && !scopeContainerRef.current.contains(e.target)) {
        setScopePickerOpen(false);
      }
    };
    document.addEventListener('keydown', handleKey);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('keydown', handleKey);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [scopePickerOpen]);

  useEffect(() => {
    const paramQ = searchParams.get('q')?.trim();
    const paramSession = searchParams.get('session')?.trim();
    const scopedParamIds = parseScopedDocumentParams(searchParams);
    const scopeKey = scopedParamIds.join(',');

    if (paramQ && handledPromptRef.current !== paramQ) {
      handledPromptRef.current = paramQ;
      startSessionWithQuestion(paramQ, scopedParamIds);
      return;
    }

    if (paramSession && handledSessionParamRef.current !== paramSession) {
      handledSessionParamRef.current = paramSession;
      loadSession(paramSession);
      return;
    }

    if (!paramSession && scopedParamIds.length > 0 && handledScopeParamRef.current !== scopeKey) {
      handledScopeParamRef.current = scopeKey;
      startScopedSession(scopedParamIds);
    }
  }, [searchParams]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const workspaceDocsById = useMemo(() => {
    const map = new Map();
    for (const d of workspaceDocs) {
      if (d?._id) map.set(String(d._id), d);
    }
    if (Array.isArray(activeSession?.scopedDocuments)) {
      for (const sd of activeSession.scopedDocuments) {
        if (sd?._id && !map.has(String(sd._id))) {
          map.set(String(sd._id), sd);
        }
      }
    }
    return map;
  }, [workspaceDocs, activeSession?.scopedDocuments]);

  const scopedDocObjects = useMemo(
    () => scopedDocIds.map((id) => workspaceDocsById.get(String(id)) || { _id: id, title: 'Selected document' }),
    [scopedDocIds, workspaceDocsById]
  );

  const filteredWorkspaceDocs = useMemo(() => {
    const q = scopeSearch.trim().toLowerCase();
    if (!q) return workspaceDocs;
    return workspaceDocs.filter((d) => {
      const title = String(d.title || d.originalFilename || '').toLowerCase();
      return title.includes(q);
    });
  }, [workspaceDocs, scopeSearch]);

  const timelineActionsRef = useRef({
    submitQuestion: null,
    handleCopyAnswer: null,
    navigate: null,
  });
  const timelineItems = useMemo(() => buildMessageTimeline(messages), [messages]);

  const loadWorkspaceDocs = async () => {
    try {
      setDocsLoading(true);
      const res = await documentApi.getDocuments({ status: 'processed', limit: 100, sort: '-createdAt' });
      const docs = Array.isArray(res.data?.data) ? res.data.data : (res.data?.data?.documents || []);
      setWorkspaceDocs(docs);
    } catch {
      // Non-fatal: user can still send unscoped queries
    } finally {
      setDocsLoading(false);
    }
  };

  const loadSessions = async () => {
    try {
      setSessionsLoading(true);
      const res = await chatApi.getSessions();
      setSessions(res.data?.data || []);
    } catch {
      toast.error('Failed to load sessions');
    } finally {
      setSessionsLoading(false);
    }
  };

  const extractSessionScopedIds = (sessionObj) => {
    if (!sessionObj) return [];
    if (Array.isArray(sessionObj.scopedDocuments) && sessionObj.scopedDocuments.length > 0) {
      return sessionObj.scopedDocuments.map((d) => String(d?._id || d)).filter(Boolean);
    }
    if (sessionObj.document) {
      return [String(sessionObj.document?._id || sessionObj.document)];
    }
    return [];
  };

  const loadSession = async (sessionId) => {
    try {
      setLoading(true);
      setChatError(null);
      setScopePickerOpen(false);
      setEditingSessionId(null);
      const res = await chatApi.getSession(sessionId);
      const data = res.data?.data || res.data;
      setActiveSession(data);
      setMessages(data.messages || []);
      setScopedDocIds(extractSessionScopedIds(data));
    } catch {
      toast.error('Failed to load session');
    } finally {
      setLoading(false);
    }
  };

  const startScopedSession = async (docIds = []) => {
    if (!Array.isArray(docIds) || docIds.length === 0) return;
    try {
      setLoading(true);
      setChatError(null);
      const firstDoc = workspaceDocsById.get(String(docIds[0]));
      const initialTitle =
        docIds.length === 1 && firstDoc
          ? `Chat: ${(firstDoc.title || firstDoc.originalFilename || 'Document').slice(0, 42)}`
          : docIds.length === 1
            ? 'Scoped Chat (1 doc)'
            : `Scoped Chat (${docIds.length} docs)`;
      const res = await chatApi.createSession({ title: initialTitle, documentIds: docIds });
      const created = res.data?.data || res.data;
      setSessions((prev) => [created, ...prev.filter((s) => s._id !== created._id)]);
      setActiveSession(created);
      setMessages([]);
      setScopedDocIds(extractSessionScopedIds(created));
      handledSessionParamRef.current = created._id;
      setSearchParams({ session: created._id }, { replace: true });
      inputRef.current?.focus();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Unable to scope chat to selected documents');
    } finally {
      setLoading(false);
    }
  };

  const startSessionWithQuestion = async (question, initialDocIds = []) => {
    const trimmed = question.trim();
    if (!trimmed) return;

    const userMsg = { _id: Date.now(), role: 'user', content: trimmed, createdAt: new Date() };
    setSending(true);
    setChatError(null);

    let createdSession = null;
    try {
      const sessionPayload = {
        title: trimmed.substring(0, 50),
        ...(initialDocIds.length > 0 ? { documentIds: initialDocIds } : {}),
      };
      const sessionRes = await chatApi.createSession(sessionPayload);
      createdSession = sessionRes.data?.data || sessionRes.data;
      const effectiveIds = extractSessionScopedIds(createdSession);
      setSessions((prev) => [createdSession, ...prev.filter((s) => s._id !== createdSession._id)]);
      setActiveSession(createdSession);
      setScopedDocIds(effectiveIds);
      setMessages([userMsg]);
      handledSessionParamRef.current = createdSession._id;
      setSearchParams({ session: createdSession._id }, { replace: true });

      const msgRes = await chatApi.sendMessage(createdSession._id, {
        question: trimmed,
        documentIds: effectiveIds,
      });
      const data = msgRes.data?.data || msgRes.data;

      setMessages((prev) => {
        const updated = prev.filter((m) => m._id !== userMsg._id);
        return [...updated, data.userMessage || userMsg, data.assistantMessage];
      });

      if (data.assistantMessage) {
        setSessions((prev) => applyTurnToSessionList(prev, createdSession._id, trimmed));
      }
    } catch (err) {
      const errState = extractChatErrorState(err, trimmed);
      toast.error(errState.message);
      setMessages((prev) => prev.filter((m) => m._id !== userMsg._id));
      if (createdSession) {
        setChatError(errState);
      } else {
        setInput(trimmed);
      }
    } finally {
      setSending(false);
    }
  };

  const handleNewSession = async () => {
    try {
      setChatError(null);
      setScopePickerOpen(false);
      setEditingSessionId(null);
      const res = await chatApi.createSession({ title: 'New Chat' });
      const session = res.data?.data || res.data;
      setSessions(prev => [session, ...prev]);
      setActiveSession(session);
      setMessages([]);
      setScopedDocIds([]);
      handledSessionParamRef.current = session._id;
      setSearchParams({ session: session._id }, { replace: true });
      inputRef.current?.focus();
    } catch {
      toast.error('Failed to create session');
    }
  };

  const requestDeleteSession = (e, session) => {
    if (e) e.stopPropagation();
    if (!session?._id) return;
    setPendingDeleteSession(session);
  };

  const confirmDeleteSession = async () => {
    if (!pendingDeleteSession?._id || deletingSession) return;
    const sessionId = pendingDeleteSession._id;
    setDeletingSession(true);
    try {
      await chatApi.deleteSession(sessionId);
      setSessions(prev => prev.filter(s => s._id !== sessionId));
      if (activeSession?._id === sessionId) {
        setActiveSession(null);
        setMessages([]);
        setScopedDocIds([]);
        setScopePickerOpen(false);
        handledSessionParamRef.current = null;
        if (searchParams.has('session')) {
          const nextParams = new URLSearchParams(searchParams);
          nextParams.delete('session');
          setSearchParams(nextParams, { replace: true });
        }
      }
      setPendingDeleteSession(null);
      toast.success('Session deleted');
    } catch {
      toast.error('Failed to delete session');
    } finally {
      setDeletingSession(false);
    }
  };

  const beginRenameSession = (e, session) => {
    if (e) e.stopPropagation();
    if (!session?._id) return;
    setEditingSessionId(session._id);
    setEditingTitle(session.title || 'New Chat');
  };

  const cancelRenameSession = () => {
    setEditingSessionId(null);
    setEditingTitle('');
  };

  const submitRenameSession = async (sessionId) => {
    const trimmed = editingTitle.trim();
    if (!trimmed) {
      toast.error('Conversation title cannot be empty');
      return;
    }
    if (trimmed.length > 200) {
      toast.error('Conversation title cannot exceed 200 characters');
      return;
    }
    if (renamingSession) return;

    setRenamingSession(true);
    try {
      const res = await chatApi.updateSession(sessionId, { title: trimmed });
      const updated = res.data?.data || res.data;
      setSessions((prev) => prev.map((s) => (s._id === sessionId ? { ...s, title: updated.title } : s)));
      setActiveSession((prev) => (prev && prev._id === sessionId ? { ...prev, title: updated.title } : prev));
      setEditingSessionId(null);
      setEditingTitle('');
      toast.success('Conversation renamed');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to rename conversation');
    } finally {
      setRenamingSession(false);
    }
  };

  const updateScopedDocuments = async (nextIds) => {
    const prevIds = scopedDocIds;
    setScopedDocIds(nextIds);
    if (!activeSession?._id) return;

    setScopeSaving(true);
    try {
      const res = await chatApi.updateSession(activeSession._id, { documentIds: nextIds });
      const updated = res.data?.data || res.data;
      const persistedIds = extractSessionScopedIds(updated);
      setScopedDocIds(persistedIds);
      setActiveSession((prev) => (prev ? { ...prev, scopedDocuments: updated.scopedDocuments || [] } : prev));
      setSessions((prev) =>
        prev.map((s) => (s._id === activeSession._id ? { ...s, scopedDocuments: updated.scopedDocuments || [] } : s))
      );
    } catch (err) {
      setScopedDocIds(prevIds);
      toast.error(err?.response?.data?.message || 'Failed to update document scope');
    } finally {
      setScopeSaving(false);
    }
  };

  const handleToggleScopeDoc = (docId) => {
    const idStr = String(docId);
    const exists = scopedDocIds.includes(idStr);
    const nextIds = exists
      ? scopedDocIds.filter((id) => id !== idStr)
      : [...scopedDocIds, idStr];
    updateScopedDocuments(nextIds);
  };

  const handleClearScope = () => {
    if (scopedDocIds.length === 0) return;
    updateScopedDocuments([]);
  };

  const handleCopyAnswer = async (msgId, content) => {
    const key = String(msgId);
    const result = await copyTextToClipboard(content);
    const baseText = result.ok ? 'Copied' : 'Copy failed';
    let announcedText = baseText;
    if (announcedText === lastCopyAnnouncementRef.current) {
      announcedText += '\u00A0';
    }
    lastCopyAnnouncementRef.current = baseText;

    if (copyTimersRef.current[key]) {
      clearTimeout(copyTimersRef.current[key]);
    }

    setCopyFeedback((prev) => ({
      ...prev,
      [key]: { ok: result.ok, message: announcedText },
    }));

    if (!result.ok) {
      toast.error('Unable to copy to clipboard');
    }

    copyTimersRef.current[key] = setTimeout(() => {
      setCopyFeedback((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }, 2000);
  };

  const handleExportMarkdown = () => {
    if (!activeSession || messages.length === 0) {
      toast.error('Start a conversation with at least one message before exporting');
      return;
    }
    try {
      const markdown = formatChatSessionMarkdown(activeSession, messages, {
        scopedDocuments: scopedDocObjects,
      });
      if (!markdown) {
        toast.error('Nothing to export');
        return;
      }
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = buildChatExportFilename(activeSession.title);
      document.body.appendChild(link);
      try {
        link.click();
      } finally {
        link.remove();
        window.URL.revokeObjectURL(url);
      }
      toast.success('Conversation exported as Markdown');
    } catch {
      toast.error('Failed to export conversation');
    }
  };

  const submitQuestion = async (rawQuestion, restoreInputOnFail = false, chipTriggered = false) => {
    const question = (rawQuestion || '').trim();
    if (!question || !activeSession || sending) return;

    const userMsg = { _id: Date.now(), role: 'user', content: question, createdAt: new Date() };
    setMessages(prev => [...prev, userMsg]);
    setSending(true);
    if (chipTriggered) setPendingChipPrompt(question);
    setChatError(null);

    try {
      const res = await chatApi.sendMessage(activeSession._id, {
        question,
        documentIds: scopedDocIds,
      });
      const data = res.data?.data || res.data;

      setMessages(prev => {
        const updated = prev.filter(m => m._id !== userMsg._id);
        return [...updated, data.userMessage || userMsg, data.assistantMessage];
      });

      if (data.assistantMessage) {
        const autoTitle = question.substring(0, 50);
        setSessions((prev) => applyTurnToSessionList(prev, activeSession._id, question));
        setActiveSession((prev) =>
          prev && prev._id === activeSession._id && (!prev.title || prev.title === 'New Chat')
            ? { ...prev, title: autoTitle }
            : prev
        );
      }
    } catch (err) {
      const errState = extractChatErrorState(err, question);
      toast.error(errState.message);
      setChatError(errState);
      setMessages(prev => prev.filter(m => m._id !== userMsg._id));
      if (restoreInputOnFail && !errState.question) setInput(question);
    } finally {
      setSending(false);
      setPendingChipPrompt(null);
    }
  };

  const handleSend = async () => {
    if (!input.trim() || !activeSession || sending) return;
    const question = input.trim();
    setInput('');
    if (inputRef.current) {
      inputRef.current.style.height = 'auto';
    }
    await submitQuestion(question, true);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      if (e.nativeEvent?.isComposing || e.isComposing || e.keyCode === 229) {
        return;
      }
      e.preventDefault();
      handleSend();
    }
  };

  const handleInputChange = (e) => {
    setInput(e.target.value);
    e.target.style.height = 'auto';
    e.target.style.height = `${e.target.scrollHeight}px`;
  };

  timelineActionsRef.current = {
    submitQuestion,
    handleCopyAnswer,
    navigate,
  };

  // Memoize formatted message rows so composer keystrokes do not re-run ReactMarkdown over long threads.
  const renderedTimeline = useMemo(
    () =>
      timelineItems.map(({ msg, idx, dateLabel, timeLabel }) => (
        <React.Fragment key={msg._id || idx}>
          {dateLabel && (
            <div role="separator" aria-label={dateLabel} className="flex items-center justify-center py-1">
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#F7F4EE] text-[#7B7266] border border-[#1F1B16]/10 dark:bg-[#1C2533] dark:text-[#7D8A9C] dark:border-[#E6EBF2]/12">
                {dateLabel}
              </span>
            </div>
          )}
          <div className={`flex gap-3 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
          {msg.role === 'assistant' && (
            <div className="mt-0.5 flex-shrink-0">
              <BrandMark size={28} showWordmark={false} />
            </div>
          )}
          <div
            className={`max-w-[82%] sm:max-w-[75%] ${
              msg.role === 'user'
                ? 'bg-[#1F1B16] text-[#FDFBF7] dark:bg-[#243248] dark:text-[#E8EDF4] rounded-xl rounded-tr-sm px-4 py-3'
                : 'bg-[#F7F4EE] border border-[#1F1B16]/10 text-[#1F1B16] dark:bg-[#1C2533] dark:border-[#E6EBF2]/12 dark:text-[#E8EDF4] rounded-xl rounded-tl-sm px-4 py-3'
            }`}
          >
            {msg.role === 'user' ? (
              <p className="text-sm whitespace-pre-wrap leading-relaxed">{msg.content}</p>
            ) : (
              <div className="text-sm leading-relaxed text-[#1F1B16] dark:text-[#E8EDF4]">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    p: ({ node, ...props }) => <p className="mb-2 last:mb-0" {...props} />,
                    ul: ({ node, ...props }) => <ul className="list-disc pl-5 mb-2 space-y-0.5" {...props} />,
                    ol: ({ node, ...props }) => <ol className="list-decimal pl-5 mb-2 space-y-0.5" {...props} />,
                    li: ({ node, ...props }) => <li className="mb-0.5" {...props} />,
                    table: ({ node, ...props }) => (
                      <div className="my-2 overflow-x-auto rounded-lg border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15">
                        <table className="min-w-full border-collapse text-xs" {...props} />
                      </div>
                    ),
                    thead: ({ node, ...props }) => <thead className="bg-[#EFE9DF]/70 dark:bg-[#1C2533]" {...props} />,
                    th: ({ node, ...props }) => (
                      <th className="border-b border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 px-2.5 py-1.5 text-left font-medium" {...props} />
                    ),
                    td: ({ node, ...props }) => (
                      <td className="border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 px-2.5 py-1.5" {...props} />
                    ),
                    blockquote: ({ node, ...props }) => (
                      <blockquote
                        className="border-l-2 border-[#1E40AF]/35 dark:border-[#7FA4F0]/45 pl-3 my-2 text-[#5E554A] dark:text-[#A5B1C2] italic"
                        {...props}
                      />
                    ),
                    h1: ({ node, ...props }) => <h1 className="text-base font-medium mb-2 mt-3 first:mt-0" {...props} />,
                    h2: ({ node, ...props }) => <h2 className="text-sm font-medium mb-2 mt-3 first:mt-0" {...props} />,
                    h3: ({ node, ...props }) => <h3 className="text-sm font-medium mb-2 mt-3 first:mt-0" {...props} />,
                    a: ({ node, href, children, ...props }) => {
                      const safeHref = sanitizeMarkdownHref(href);
                      if (!safeHref) {
                        return <span className="text-[#5E554A] dark:text-[#A5B1C2]">{children}</span>;
                      }
                      const isExternal = /^https?:/i.test(safeHref);
                      return (
                        <a
                          href={safeHref}
                          target={isExternal ? '_blank' : undefined}
                          rel={isExternal ? 'noopener noreferrer' : undefined}
                          className="text-[#1E40AF] dark:text-[#7FA4F0] hover:underline break-all"
                          {...props}
                        >
                          {children}
                        </a>
                      );
                    },
                    strong: ({ node, ...props }) => <strong className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]" {...props} />,
                    code: ({ node, inline, ...props }) =>
                      inline ? (
                        <code className="bg-[#EFE9DF] dark:bg-[#111720] px-1.5 py-0.5 rounded text-xs font-mono" {...props} />
                      ) : (
                        <code
                          className="block bg-[#1F1B16] text-[#F7F4EE] dark:bg-[#0B0F15] dark:text-[#E8EDF4] p-3 rounded-lg text-xs font-mono mb-2 overflow-x-auto"
                          {...props}
                        />
                      ),
                  }}
                >
                  {msg.content}
                </ReactMarkdown>
              </div>
            )}

            {/* Clarification Needed Indicator & Quick Reply Options */}
            {msg.role === 'assistant' && msg.metadata?.needs_clarification === true && (() => {
              const chips = extractClarificationChips(msg);
              return (
                <div
                  role="status"
                  className="mt-3 pt-2.5 border-t border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 space-y-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25 font-medium">
                      <HelpCircle className="h-3.5 w-3.5 flex-shrink-0" strokeWidth={1.75} aria-hidden="true" />
                      Clarification Needed
                    </span>
                    <span className="text-[#7B7266] dark:text-[#7D8A9C]">
                      Confirm or choose an option to continue.
                    </span>
                  </div>

                  {idx === timelineItems.length - 1 && chips.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Clarification options">
                      {chips.map((chip) => {
                        const isSubmittingThisChip = sending && pendingChipPrompt === chip.prompt;
                        return (
                          <button
                            key={chip.id}
                            type="button"
                            disabled={sending}
                            aria-busy={isSubmittingThisChip}
                            onClick={() => timelineActionsRef.current.submitQuestion?.(chip.prompt, false, true)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E40AF]/35 dark:focus-visible:ring-[#6B93EA]/45 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
                              chip.primary
                                ? 'bg-[#1E40AF] text-[#FDFBF7] hover:bg-[#1D3A9E] dark:bg-[#3B63B8] dark:hover:bg-[#4972C9]'
                                : chip.prompt === 'No'
                                  ? 'bg-[#FDFBF7] text-[#5E554A] border border-[#1F1B16]/15 hover:bg-[#EFE9DF] dark:bg-[#161D27] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/15 dark:hover:bg-[#232E3F]'
                                  : 'bg-[#FDFBF7] text-[#1E40AF] border border-[#1E40AF]/25 hover:bg-[#EEF2FA] dark:bg-[#161D27] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/30 dark:hover:bg-[#1E2E4A]'
                            }`}
                          >
                            {isSubmittingThisChip && <Loader className="h-3 w-3 animate-spin" strokeWidth={1.75} />}
                            <span>{chip.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Processing Error Indicator (legacy stored error turns never count as Insufficient Evidence) */}
            {isProcessingErrorMessage(msg) && (
              <div
                role="status"
                className="mt-3 pt-2.5 border-t border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 flex flex-wrap items-center gap-2 text-xs"
              >
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#FEE2E2] text-[#B91C1C] border border-[#B91C1C]/25 dark:bg-[#2F1619] dark:text-[#F87171] dark:border-[#EF4444]/30 font-medium">
                  <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  Processing Error
                </span>
                <span className="text-[#7B7266] dark:text-[#7D8A9C]">
                  Request failed due to an AI service error.
                </span>
              </div>
            )}

            {/* Abstention / Insufficient Evidence Indicator */}
            {msg.role === 'assistant' && !msg.metadata?.needs_clarification && !isProcessingErrorMessage(msg) && msg.metadata?.has_sufficient_context === false && (
              <div
                role="status"
                className="mt-3 pt-2.5 border-t border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 flex flex-wrap items-center gap-2 text-xs"
              >
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#FEF3C7] text-[#B45309] border border-[#B45309]/25 dark:bg-[#2A2112] dark:text-[#F5B951] dark:border-[#F59E0B]/25 font-medium">
                  <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  Insufficient Evidence
                </span>
                <span className="text-[#7B7266] dark:text-[#7D8A9C]">
                  No supporting citations available.
                </span>
              </div>
            )}

            {/* Folio Source Citations */}
            {msg.metadata?.has_sufficient_context !== false && msg.sources && msg.sources.length > 0 && (
              <div className="mt-3 pt-3 border-t border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 space-y-2">
                <p className="text-xs font-medium text-[#7B7266] dark:text-[#7D8A9C]">Cited sources</p>
                {msg.sources.map((source, si) => {
                  const handleSourceClick = () => {
                    if (!source.document_id) {
                      toast.error('Cited document ID is not available');
                      return;
                    }
                    const pageQuery = source.page_number ? `?page=${source.page_number}` : '';
                    timelineActionsRef.current.navigate?.(`/documents/${source.document_id}${pageQuery}`, {
                      state: {
                        citedPage: source.page_number,
                        citedChunk: source.chunk_text,
                        fromChat: true,
                      },
                    });
                  };

                  return (
                    <div
                      key={si}
                      role="button"
                      tabIndex={0}
                      aria-label={`Open cited source ${source.document_title || 'Document'}${source.page_number ? `, page ${source.page_number}` : ''}`}
                      onClick={handleSourceClick}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleSourceClick();
                        }
                      }}
                      className="bg-[#FDFBF7] dark:bg-[#161D27] rounded-lg p-3 border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 hover:border-[#1E40AF]/35 hover:bg-[#EEF2FA]/30 dark:hover:border-[#7FA4F0]/40 dark:hover:bg-[#1E2E4A]/45 focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25 dark:focus:ring-[#6B93EA]/35 cursor-pointer transition-[border-color,background-color] duration-150 group"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="h-3.5 w-3.5 text-[#7B7266] dark:text-[#7D8A9C] flex-shrink-0" strokeWidth={1.5} />
                          <span className="text-xs font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate group-hover:text-[#1E40AF] dark:group-hover:text-[#7FA4F0] transition-colors duration-150">
                            {source.document_title || 'Document'}
                          </span>
                          {source.page_number && (
                            <span className="text-xs font-mono bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25 px-1.5 py-0.5 rounded tabular-nums flex-shrink-0">
                              p. {source.page_number}
                            </span>
                          )}
                          {source.ocr_quality_warning && (
                            <span className="text-xs bg-[#FEF3C7] text-[#B45309] border border-[#B45309]/25 dark:bg-[#2A2112] dark:text-[#F5B951] dark:border-[#F59E0B]/25 px-1.5 py-0.5 rounded font-medium flex-shrink-0">
                              Low OCR
                            </span>
                          )}
                        </div>
                        <span className="text-xs text-[#7B7266] dark:text-[#7D8A9C] group-hover:text-[#1E40AF] dark:group-hover:text-[#7FA4F0] flex items-center gap-1 flex-shrink-0 font-medium transition-colors duration-150">
                          Open <ArrowRight className="h-3 w-3 group-hover:translate-x-0.5 transition-transform duration-150" strokeWidth={1.5} />
                        </span>
                      </div>
                      {source.chunk_text && (
                        <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] mt-1.5 leading-relaxed break-words">
                          &quot;{source.chunk_text}&quot;
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {(timeLabel || msg.role === 'assistant') && (
              <div
                className={`mt-2 flex items-center gap-2 ${
                  msg.role === 'user'
                    ? 'justify-end text-[#FDFBF7]/70 dark:text-[#E8EDF4]/60'
                    : 'justify-between text-[#7B7266] dark:text-[#7D8A9C]'
                }`}
              >
                {timeLabel ? (
                  <time
                    dateTime={typeof msg.createdAt === 'string' ? msg.createdAt : new Date(msg.createdAt).toISOString()}
                    title={formatDate(msg.createdAt)}
                    className="text-[11px] font-mono tabular-nums"
                  >
                    {timeLabel}
                  </time>
                ) : <span />}

                {msg.role === 'assistant' && (() => {
                  const msgKey = String(msg._id || idx);
                  const fb = copyFeedback[msgKey];
                  return (
                    <div className="inline-flex items-center gap-1.5">
                      <span
                        role="status"
                        className={`text-[11px] font-medium transition-opacity duration-150 ${
                          fb ? 'opacity-100' : 'opacity-0 pointer-events-none select-none'
                        } ${
                          fb && !fb.ok
                            ? 'text-[#B91C1C] dark:text-[#F88B8B]'
                            : 'text-[#15803D] dark:text-[#5CD693]'
                        }`}
                      >
                        {fb ? fb.message : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => timelineActionsRef.current.handleCopyAnswer?.(msgKey, msg.content)}
                        aria-label="Copy AI response"
                        data-copied={fb?.ok ? '' : undefined}
                        data-failed={fb && !fb.ok ? '' : undefined}
                        className="min-w-[24px] min-h-[24px] inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] text-[#5E554A] hover:text-[#1F1B16] hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4] dark:hover:bg-[#161D27] transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E40AF]/30 dark:focus-visible:ring-[#6B93EA]/40 cursor-pointer"
                      >
                        {fb?.ok ? (
                          <Check className="h-3.5 w-3.5 text-[#15803D] dark:text-[#5CD693]" strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                        )}
                        <span>{fb?.ok ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                  );
                })()}
              </div>
            )}
          </div>
          {msg.role === 'user' && (
            <div className="h-7 w-7 rounded-lg bg-[#EFE9DF] border border-[#1F1B16]/10 dark:bg-[#1C2533] dark:border-[#E6EBF2]/12 flex items-center justify-center flex-shrink-0 mt-0.5 text-[#5E554A] dark:text-[#A5B1C2]">
              <User className="h-3.5 w-3.5" strokeWidth={1.5} />
            </div>
          )}
          </div>
        </React.Fragment>
      )),
    [timelineItems, copyFeedback, sending, pendingChipPrompt]
  );

  return (
    <div className="flex flex-col md:flex-row h-[calc(100vh-7.5rem)] bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl overflow-hidden border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)]">
      {/* Mobile Sessions Bar */}
      <div className="flex md:hidden items-center gap-2 p-3 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#F7F4EE] dark:bg-[#141B24]">
        <select
          value={activeSession?._id || ''}
          onChange={(e) => {
            if (e.target.value) loadSession(e.target.value);
          }}
          className="flex-1 min-w-0 h-8 px-2.5 bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-lg text-xs text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA]"
          aria-label="Select chat session"
        >
          <option value="" disabled>
            {sessions.length === 0 ? 'No sessions yet' : 'Select conversation'}
          </option>
          {sessions.map((s) => {
            const activity = formatSidebarActivity(s.lastMessageAt);
            return (
              <option key={s._id} value={s._id}>
                {s.title || 'New Chat'} ({s.messageCount || 0}){activity ? ` · ${activity}` : ''}
              </option>
            );
          })}
        </select>
        <Button
          onClick={handleNewSession}
          size="sm"
          className="flex-shrink-0"
          leftIcon={<Plus className="h-3.5 w-3.5" strokeWidth={1.5} />}
        >
          New
        </Button>
        {activeSession && (
          <button
            type="button"
            onClick={(e) => requestDeleteSession(e, activeSession)}
            aria-label="Delete current chat session"
            title="Delete current chat"
            className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 bg-[#FDFBF7] dark:bg-[#161D27] text-[#7B7266] hover:text-[#B91C1C] dark:text-[#7D8A9C] dark:hover:text-[#F88B8B] flex-shrink-0"
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
          </button>
        )}
      </div>

      {/* Desktop Sessions Panel */}
      <div className="w-72 border-r border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 flex-col bg-[#F7F4EE] dark:bg-[#141B24] flex-shrink-0 hidden md:flex">
        <div className="p-3 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10">
          <Button
            onClick={handleNewSession}
            className="w-full"
            leftIcon={<Plus className="h-4 w-4" strokeWidth={1.5} />}
            size="sm"
          >
            New chat
          </Button>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-[#1F1B16]/8 dark:divide-[#E6EBF2]/10">
          {sessionsLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader className="h-5 w-5 animate-spin text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} />
            </div>
          ) : sessions.length === 0 ? (
            <p className="text-center text-xs text-[#7B7266] dark:text-[#7D8A9C] py-8 px-4">No chat sessions yet</p>
          ) : (
            sessions.map(session => {
              const isActive = activeSession?._id === session._id;
              const isRenaming = editingSessionId === session._id;
              const scopedCount = Array.isArray(session.scopedDocuments)
                ? session.scopedDocuments.length
                : (session.document ? 1 : 0);
              return (
                <div
                  key={session._id}
                  className={`w-full text-left px-3.5 py-3 hover:bg-[#FDFBF7]/75 dark:hover:bg-[#1C2533] transition-colors duration-150 group ${
                    isActive ? 'bg-[#FDFBF7] border-l-2 border-l-[#1E40AF] dark:bg-[#161D27] dark:border-l-[#7FA4F0]' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    {isRenaming ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          submitRenameSession(session._id);
                        }}
                        className="flex items-center gap-1 flex-1 min-w-0"
                      >
                        <input
                          id="sidebar-session-rename-input"
                          name="sidebarSessionTitle"
                          type="text"
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.stopPropagation();
                              cancelRenameSession();
                            }
                          }}
                          maxLength={200}
                          autoFocus
                          aria-label="Conversation title"
                          className="flex-1 min-w-0 h-7 px-2 rounded bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1E40AF]/40 dark:border-[#6B93EA]/50 text-xs text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/20"
                        />
                        <button
                          type="submit"
                          disabled={renamingSession}
                          aria-label="Save conversation name"
                          className="p-1 text-[#15803D] hover:text-[#166534] dark:text-[#5CD693] rounded"
                        >
                          <Check className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </button>
                        <button
                          type="button"
                          onClick={cancelRenameSession}
                          aria-label="Cancel rename"
                          className="p-1 text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4] rounded"
                        >
                          <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => loadSession(session._id)}
                          className={`text-sm truncate flex-1 text-left focus:outline-none focus-visible:underline ${isActive ? 'font-medium text-[#1F1B16] dark:text-[#E8EDF4]' : 'text-[#5E554A] dark:text-[#A5B1C2]'}`}
                        >
                          {session.title || 'New Chat'}
                        </button>
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150">
                          <button
                            type="button"
                            onClick={(e) => beginRenameSession(e, session)}
                            className="p-1 text-[#7B7266] hover:text-[#1E40AF] dark:text-[#7D8A9C] dark:hover:text-[#7FA4F0] rounded"
                            aria-label="Rename conversation"
                          >
                            <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => requestDeleteSession(e, session)}
                            className="p-1 text-[#7B7266] hover:text-[#B91C1C] dark:text-[#7D8A9C] dark:hover:text-[#F88B8B] rounded"
                            aria-label="Delete session"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 mt-0.5 text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                    <span>
                      {session.messageCount || 0} messages
                      {scopedCount > 0 ? ` · ${scopedCount} doc${scopedCount !== 1 ? 's' : ''}` : ''}
                    </span>
                    {formatSidebarActivity(session.lastMessageAt) && (
                      <span className="truncate">{formatSidebarActivity(session.lastMessageAt)}</span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Chat Area */}
      <div className="flex-1 flex flex-col min-w-0 bg-[#FDFBF7] dark:bg-[#161D27]">
        {!activeSession ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <EmptyState
              icon={<MessageSquare className="h-5 w-5" strokeWidth={1.5} />}
              title="Start a conversation"
              description="Select a thread or start a new session to ask questions across your uploaded documents."
              action={
                <Button onClick={handleNewSession} leftIcon={<Plus className="h-4 w-4" strokeWidth={1.5} />}>
                  New chat
                </Button>
              }
            />
          </div>
        ) : (
          <>
            {/* Active Conversation Header & Document Scope */}
            <div className="border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#F7F4EE]/60 dark:bg-[#141B24]/90 px-4 py-2.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  {editingSessionId === activeSession._id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        submitRenameSession(activeSession._id);
                      }}
                      className="flex items-center gap-1.5 flex-1 min-w-0 max-w-md"
                    >
                      <input
                        id="active-session-rename-input"
                        name="activeSessionTitle"
                        type="text"
                        value={editingTitle}
                        onChange={(e) => setEditingTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') cancelRenameSession();
                        }}
                        maxLength={200}
                        autoFocus
                        aria-label="Rename active chat session"
                        className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1E40AF]/40 dark:border-[#6B93EA]/50 text-sm text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/20"
                      />
                      <Button type="submit" size="sm" disabled={renamingSession}>
                        Save
                      </Button>
                      <Button type="button" variant="outline" size="sm" onClick={cancelRenameSession}>
                        Cancel
                      </Button>
                    </form>
                  ) : (
                    <>
                      <h2 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4] truncate">
                        {activeSession.title || 'New Chat'}
                      </h2>
                      <button
                        type="button"
                        onClick={(e) => beginRenameSession(e, activeSession)}
                        aria-label="Rename active conversation"
                        title="Rename conversation"
                        className="p-1.5 rounded-md text-[#7B7266] hover:text-[#1E40AF] hover:bg-[#FDFBF7] dark:text-[#7D8A9C] dark:hover:text-[#7FA4F0] dark:hover:bg-[#1C2533] transition-colors duration-150 focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/25"
                      >
                        <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </button>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2 flex-shrink-0" ref={scopeContainerRef}>
                  <div className="relative">
                    <Button
                      type="button"
                      variant={scopedDocIds.length > 0 ? 'primary' : 'outline'}
                      size="sm"
                      onClick={() => setScopePickerOpen((prev) => !prev)}
                      aria-expanded={scopePickerOpen}
                      aria-haspopup="dialog"
                      leftIcon={<Filter className="h-3.5 w-3.5" strokeWidth={1.5} />}
                    >
                      {scopedDocIds.length > 0
                        ? `Scoped (${scopedDocIds.length})`
                        : 'Select docs'}
                    </Button>

                    {scopePickerOpen && (
                      <div
                        role="dialog"
                        aria-label="Select documents for chat scope"
                        className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 rounded-xl shadow-[0_8px_24px_rgba(31,27,22,0.12)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)] z-30 p-3 space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-[#1F1B16] dark:text-[#E8EDF4]">
                            Chat document scope
                          </span>
                          <div className="flex items-center gap-2">
                            {scopedDocIds.length > 0 && (
                              <button
                                type="button"
                                onClick={handleClearScope}
                                disabled={scopeSaving}
                                className="text-[11px] font-medium text-[#1E40AF] dark:text-[#7FA4F0] hover:underline"
                              >
                                All docs
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setScopePickerOpen(false)}
                              aria-label="Close document scope selector"
                              className="p-1 text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4] rounded"
                            >
                              <X className="h-3.5 w-3.5" strokeWidth={1.5} />
                            </button>
                          </div>
                        </div>

                        <div className="relative">
                          <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} />
                          <input
                            id="scope-doc-filter"
                            name="scopeDocFilter"
                            type="text"
                            value={scopeSearch}
                            onChange={(e) => setScopeSearch(e.target.value)}
                            placeholder="Filter processed documents"
                            aria-label="Filter processed documents"
                            className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-[#F7F4EE] dark:bg-[#1C2533] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/15 text-xs text-[#1F1B16] dark:text-[#E8EDF4] focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA]"
                          />
                        </div>

                        <div className="max-h-52 overflow-y-auto divide-y divide-[#1F1B16]/8 dark:divide-[#E6EBF2]/10 border border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 rounded-lg">
                          {docsLoading ? (
                            <div className="flex items-center justify-center py-5 text-xs text-[#7B7266] dark:text-[#7D8A9C]">
                              <Loader className="h-4 w-4 animate-spin mr-1.5" strokeWidth={1.5} />
                              Loading documents
                            </div>
                          ) : filteredWorkspaceDocs.length === 0 ? (
                            <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C] text-center py-5 px-3">
                              {workspaceDocs.length === 0 ? 'No processed documents available yet' : 'No matching documents'}
                            </p>
                          ) : (
                            filteredWorkspaceDocs.map((docItem) => {
                              const checked = scopedDocIds.includes(String(docItem._id));
                              const docLabel = docItem.title || docItem.originalFilename || 'Document';
                              return (
                                <label
                                  key={docItem._id}
                                  className="flex items-center gap-2.5 px-2.5 py-2 text-xs hover:bg-[#F7F4EE] dark:hover:bg-[#1C2533] cursor-pointer"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={scopeSaving}
                                    onChange={() => handleToggleScopeDoc(docItem._id)}
                                    className="h-3.5 w-3.5 rounded border-[#1F1B16]/25 dark:border-[#E6EBF2]/25 text-[#1E40AF] focus:ring-[#1E40AF]"
                                  />
                                  <span className="truncate flex-1 text-[#1F1B16] dark:text-[#E8EDF4]">{docLabel}</span>
                                  {docItem.fileType && (
                                    <span className="font-mono text-[10px] text-[#7B7266] dark:text-[#7D8A9C] uppercase">
                                      {docItem.fileType}
                                    </span>
                                  )}
                                </label>
                              );
                            })
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleExportMarkdown}
                    disabled={messages.length === 0}
                    aria-label="Export conversation as Markdown"
                    leftIcon={<Download className="h-3.5 w-3.5" strokeWidth={1.5} />}
                  >
                    <span className="hidden sm:inline">Export MD</span>
                  </Button>
                </div>
              </div>

              {/* Active Scope Indicator Strip */}
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {scopedDocIds.length === 0 ? (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#FDFBF7] text-[#5E554A] border border-[#1F1B16]/10 dark:bg-[#161D27] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/12">
                    <FileText className="h-3 w-3 text-[#7B7266] dark:text-[#7D8A9C]" strokeWidth={1.5} />
                    Scope: All workspace documents
                  </span>
                ) : (
                  <>
                    <span className="text-[11px] font-medium text-[#1E40AF] dark:text-[#7FA4F0] mr-0.5">
                      Active scope:
                    </span>
                    {scopedDocObjects.map((sd) => {
                      const label = sd.title || sd.originalFilename || 'Document';
                      return (
                        <span
                          key={sd._id}
                          className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-md bg-[#EEF2FA] text-[#1E40AF] border border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25 max-w-[220px]"
                        >
                          <span className="truncate">{label}</span>
                          <button
                            type="button"
                            disabled={scopeSaving}
                            onClick={() => handleToggleScopeDoc(sd._id)}
                            aria-label={`Remove ${label} from chat scope`}
                            className="p-0.5 rounded hover:bg-[#1E40AF]/15 dark:hover:bg-[#7FA4F0]/20 focus:outline-none focus:ring-2 focus:ring-[#1E40AF]/30"
                          >
                            <X className="h-3 w-3" strokeWidth={1.75} />
                          </button>
                        </span>
                      );
                    })}
                    <button
                      type="button"
                      disabled={scopeSaving}
                      onClick={handleClearScope}
                      className="text-[11px] font-medium text-[#5E554A] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:text-[#E8EDF4] underline ml-1"
                    >
                      Clear scope
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Messages */}
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6 space-y-5">
              {messages.length === 0 && !loading && (
                <div className="text-center text-[#5E554A] dark:text-[#A5B1C2] py-12 max-w-md mx-auto">
                  <div className="mx-auto w-fit mb-3">
                    <BrandMark size={28} showWordmark={false} />
                  </div>
                  <p className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Ask a question about your documents</p>
                  <p className="text-xs text-[#7B7266] dark:text-[#7D8A9C] mt-1 leading-relaxed">
                    DocuWise retrieves relevant passages from your archive and links each answer to its source page.
                  </p>
                </div>
              )}

              {renderedTimeline}

              {chatError && !sending && (
                <div
                  role="alert"
                  className="rounded-xl border border-[#B91C1C]/25 bg-[#FEF2F2] dark:border-[#EF4444]/30 dark:bg-[#2A1518] px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <AlertTriangle className="h-4 w-4 text-[#B91C1C] dark:text-[#F87171] flex-shrink-0 mt-0.5" strokeWidth={1.75} aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#991B1B] dark:text-[#FCA5A5]">
                        Processing Error
                      </p>
                      <p className="text-xs text-[#7F1D1D] dark:text-[#FECACA]/90 mt-0.5">
                        {chatError.message}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    {chatError.retryable && chatError.question && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => submitQuestion(chatError.question)}
                        leftIcon={<RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} />}
                      >
                        Retry
                      </Button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (chatError.question && !input.trim()) setInput(chatError.question);
                        setChatError(null);
                      }}
                      className="text-xs text-[#7F1D1D] dark:text-[#FCA5A5] hover:underline px-1.5 py-1 cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}

              {sending && (
                <div className="flex gap-3">
                  <div className="mt-0.5 flex-shrink-0">
                    <BrandMark size={28} showWordmark={false} />
                  </div>
                  <div className="bg-[#F7F4EE] border border-[#1F1B16]/10 dark:bg-[#1C2533] dark:border-[#E6EBF2]/12 rounded-xl rounded-tl-sm px-4 py-3">
                    <div className="flex items-center gap-2 text-sm text-[#5E554A] dark:text-[#A5B1C2]">
                      <Loader className="h-4 w-4 animate-spin text-[#1E40AF] dark:text-[#7FA4F0]" strokeWidth={1.5} />
                      <span>Searching archive and drafting cited response</span>
                    </div>
                  </div>
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Input Area */}
            <div className="border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 px-4 py-3 bg-[#F7F4EE]/70 dark:bg-[#141B24]">
              <div className="flex items-end gap-2">
                <textarea
                  ref={inputRef}
                  value={input}
                  onChange={handleInputChange}
                  onKeyDown={handleKeyDown}
                  aria-label={
                    scopedDocIds.length > 0
                      ? `Ask a question about ${scopedDocIds.length} selected document${scopedDocIds.length !== 1 ? 's' : ''}`
                      : 'Ask a question across your documents'
                  }
                  placeholder={
                    scopedDocIds.length > 0
                      ? `Ask a question about ${scopedDocIds.length} selected document${scopedDocIds.length !== 1 ? 's' : ''}`
                      : 'Ask a question across your documents'
                  }
                  rows={1}
                  className="flex-1 resize-none rounded-lg bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 px-3.5 py-2 text-sm text-[#1F1B16] dark:text-[#E8EDF4] placeholder:text-[#7B7266]/70 dark:placeholder:text-[#7D8A9C]/70 focus:outline-none focus:border-[#1E40AF] dark:focus:border-[#6B93EA] focus:ring-2 focus:ring-[#1E40AF]/15 dark:focus:ring-[#6B93EA]/25"
                  style={{ maxHeight: '120px' }}
                  disabled={sending}
                />
                <Button
                  onClick={handleSend}
                  disabled={!input.trim() || sending}
                  leftIcon={sending ? <Loader className="h-4 w-4 animate-spin" strokeWidth={1.5} /> : <Send className="h-4 w-4" strokeWidth={1.5} />}
                >
                  {sending ? '' : 'Send'}
                </Button>
              </div>
            </div>
          </>
        )}
      </div>

      <Modal
        isOpen={Boolean(pendingDeleteSession)}
        onClose={() => !deletingSession && setPendingDeleteSession(null)}
        title="Delete chat session?"
        size="sm"
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={deletingSession}
              onClick={() => setPendingDeleteSession(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              isLoading={deletingSession}
              onClick={confirmDeleteSession}
            >
              Delete
            </Button>
          </>
        }
      >
        <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">
          Delete <span className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]">{pendingDeleteSession?.title || 'this chat session'}</span> and all of its messages?
        </p>
      </Modal>
    </div>
  );
};

export default ChatPage;
