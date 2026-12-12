import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, Send, Trash2, MessageSquare, User, FileText, Loader, ArrowRight, AlertTriangle, HelpCircle, RotateCcw } from 'lucide-react';
import * as chatApi from '../api/chatApi';
import Button from '../components/common/Button';
import EmptyState from '../components/common/EmptyState';
import BrandMark from '../components/common/BrandMark';
import toast from 'react-hot-toast';
import ReactMarkdown from 'react-markdown';
import {
  formatDate,
  getLocalDateKey,
  formatChatMessageTime,
  formatChatDateSeparator,
  formatSidebarActivity,
} from '../utils/formatters';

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
  const hasKnownServerMsg =
    typeof rawErrorCode === 'string' &&
    (rawErrorCode.startsWith('AI_PROVIDER_') || rawErrorCode === 'AI_PROCESSING_ERROR') &&
    typeof serverMessage === 'string' &&
    serverMessage.trim().length > 0;

  const message = hasKnownServerMsg
    ? serverMessage.trim()
    : status === 504 || errorCode === 'AI_PROVIDER_TIMEOUT'
      ? 'The AI service timed out while generating a response. Please try again.'
      : status === 503 || errorCode === 'AI_PROVIDER_UNAVAILABLE'
        ? 'The AI service is temporarily unavailable. Please try again in a moment.'
        : 'Unable to process your question right now. Please try again.';

  return {
    message,
    errorCode,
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
  const [chatError, setChatError] = useState(null);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const handledPromptRef = useRef(null);
  const handledSessionParamRef = useRef(null);

  useEffect(() => {
    loadSessions();
  }, []);

  useEffect(() => {
    const paramQ = searchParams.get('q')?.trim();
    const paramSession = searchParams.get('session')?.trim();

    if (paramQ && handledPromptRef.current !== paramQ) {
      handledPromptRef.current = paramQ;
      startSessionWithQuestion(paramQ);
      return;
    }

    if (paramSession && handledSessionParamRef.current !== paramSession) {
      handledSessionParamRef.current = paramSession;
      loadSession(paramSession);
    }
  }, [searchParams]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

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

  const loadSession = async (sessionId) => {
    try {
      setLoading(true);
      setChatError(null);
      const res = await chatApi.getSession(sessionId);
      const data = res.data?.data || res.data;
      setActiveSession(data);
      setMessages(data.messages || []);
    } catch {
      toast.error('Failed to load session');
    } finally {
      setLoading(false);
    }
  };

  const startSessionWithQuestion = async (question) => {
    const trimmed = question.trim();
    if (!trimmed) return;

    const userMsg = { _id: Date.now(), role: 'user', content: trimmed, createdAt: new Date() };
    setSending(true);
    setChatError(null);

    let createdSession = null;
    try {
      const sessionRes = await chatApi.createSession({ title: trimmed.substring(0, 50) });
      createdSession = sessionRes.data?.data || sessionRes.data;
      setSessions((prev) => [createdSession, ...prev.filter((s) => s._id !== createdSession._id)]);
      setActiveSession(createdSession);
      setMessages([userMsg]);
      handledSessionParamRef.current = createdSession._id;
      setSearchParams({ session: createdSession._id }, { replace: true });

      const msgRes = await chatApi.sendMessage(createdSession._id, { question: trimmed });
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
      const res = await chatApi.createSession({ title: 'New Chat' });
      const session = res.data?.data || res.data;
      setSessions(prev => [session, ...prev]);
      setActiveSession(session);
      setMessages([]);
      inputRef.current?.focus();
    } catch {
      toast.error('Failed to create session');
    }
  };

  const handleDeleteSession = async (e, sessionId) => {
    e.stopPropagation();
    if (!confirm('Delete this chat session?')) return;
    try {
      await chatApi.deleteSession(sessionId);
      setSessions(prev => prev.filter(s => s._id !== sessionId));
      if (activeSession?._id === sessionId) {
        setActiveSession(null);
        setMessages([]);
      }
      toast.success('Session deleted');
    } catch {
      toast.error('Failed to delete session');
    }
  };

  const submitQuestion = async (rawQuestion, restoreInputOnFail = false) => {
    const question = (rawQuestion || '').trim();
    if (!question || !activeSession || sending) return;

    const userMsg = { _id: Date.now(), role: 'user', content: question, createdAt: new Date() };
    setMessages(prev => [...prev, userMsg]);
    setSending(true);
    setChatError(null);

    try {
      const res = await chatApi.sendMessage(activeSession._id, { question });
      const data = res.data?.data || res.data;

      setMessages(prev => {
        const updated = prev.filter(m => m._id !== userMsg._id);
        return [...updated, data.userMessage || userMsg, data.assistantMessage];
      });

      if (data.assistantMessage) {
        setSessions((prev) => applyTurnToSessionList(prev, activeSession._id, question));
      }
    } catch (err) {
      const errState = extractChatErrorState(err, question);
      toast.error(errState.message);
      setChatError(errState);
      setMessages(prev => prev.filter(m => m._id !== userMsg._id));
      if (restoreInputOnFail && !errState.question) setInput(question);
    } finally {
      setSending(false);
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
      e.preventDefault();
      handleSend();
    }
  };

  const handleInputChange = (e) => {
    setInput(e.target.value);
    e.target.style.height = 'auto';
    e.target.style.height = `${e.target.scrollHeight}px`;
  };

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
              return (
                <div
                  key={session._id}
                  role="button"
                  tabIndex={0}
                  onClick={() => loadSession(session._id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      loadSession(session._id);
                    }
                  }}
                  className={`w-full text-left px-3.5 py-3 hover:bg-[#FDFBF7]/75 dark:hover:bg-[#1C2533] transition-colors duration-150 group cursor-pointer ${
                    isActive ? 'bg-[#FDFBF7] border-l-2 border-l-[#1E40AF] dark:bg-[#161D27] dark:border-l-[#7FA4F0]' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className={`text-sm truncate flex-1 ${isActive ? 'font-medium text-[#1F1B16] dark:text-[#E8EDF4]' : 'text-[#5E554A] dark:text-[#A5B1C2]'}`}>
                      {session.title || 'New Chat'}
                    </p>
                    <button
                      onClick={(e) => handleDeleteSession(e, session._id)}
                      className="p-1 text-[#7B7266] hover:text-[#B91C1C] dark:text-[#7D8A9C] dark:hover:text-[#F88B8B] opacity-0 group-hover:opacity-100 transition-opacity duration-150"
                      aria-label="Delete session"
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 mt-0.5 text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
                    <span>{session.messageCount || 0} messages</span>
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

              {buildMessageTimeline(messages).map(({ msg, idx, dateLabel, timeLabel }) => (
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
                          components={{
                            p: ({ node, ...props }) => <p className="mb-2 last:mb-0" {...props} />,
                            ul: ({ node, ...props }) => <ul className="list-disc pl-5 mb-2" {...props} />,
                            ol: ({ node, ...props }) => <ol className="list-decimal pl-5 mb-2" {...props} />,
                            li: ({ node, ...props }) => <li className="mb-1" {...props} />,
                            h1: ({ node, ...props }) => <h1 className="text-base font-medium mb-2 mt-3" {...props} />,
                            h2: ({ node, ...props }) => <h2 className="text-sm font-medium mb-2 mt-3" {...props} />,
                            h3: ({ node, ...props }) => <h3 className="text-sm font-medium mb-2 mt-3" {...props} />,
                            a: ({ node, ...props }) => <a className="text-[#1E40AF] dark:text-[#7FA4F0] hover:underline" {...props} />,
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
                    {msg.role === 'assistant' && msg.metadata?.needs_clarification === true && (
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

                        {idx === messages.length - 1 && !sending && Array.isArray(msg.metadata?.clarification_candidates) && msg.metadata.clarification_candidates.length > 0 && (
                          <div className="flex flex-wrap items-center gap-2">
                            {msg.metadata.clarification_candidates.length === 1 ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => submitQuestion('Yes')}
                                  className="px-2.5 py-1 rounded-md bg-[#1E40AF] text-[#FDFBF7] hover:bg-[#1D3A9E] dark:bg-[#3B63B8] dark:hover:bg-[#4972C9] font-medium transition-colors duration-150 cursor-pointer"
                                >
                                  Yes, confirm {msg.metadata.clarification_candidates[0]}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => submitQuestion('No')}
                                  className="px-2.5 py-1 rounded-md bg-[#FDFBF7] text-[#5E554A] border border-[#1F1B16]/15 hover:bg-[#EFE9DF] dark:bg-[#161D27] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/15 dark:hover:bg-[#232E3F] font-medium transition-colors duration-150 cursor-pointer"
                                >
                                  No
                                </button>
                              </>
                            ) : (
                              msg.metadata.clarification_candidates.map((cand) => (
                                <button
                                  key={cand}
                                  type="button"
                                  onClick={() => submitQuestion(cand)}
                                  className="px-2.5 py-1 rounded-md bg-[#FDFBF7] text-[#1E40AF] border border-[#1E40AF]/25 hover:bg-[#EEF2FA] dark:bg-[#161D27] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/30 dark:hover:bg-[#1E2E4A] font-medium transition-colors duration-150 cursor-pointer"
                                >
                                  {cand}
                                </button>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    )}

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
                            navigate(`/documents/${source.document_id}${pageQuery}`, {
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
                                <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] mt-1.5 line-clamp-2 leading-relaxed">
                                  &quot;{source.chunk_text}&quot;
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {timeLabel && (
                      <div
                        className={`mt-1.5 flex ${
                          msg.role === 'user'
                            ? 'justify-end text-[#FDFBF7]/70 dark:text-[#E8EDF4]/60'
                            : 'justify-start text-[#7B7266] dark:text-[#7D8A9C]'
                        }`}
                      >
                        <time
                          dateTime={typeof msg.createdAt === 'string' ? msg.createdAt : new Date(msg.createdAt).toISOString()}
                          title={formatDate(msg.createdAt)}
                          className="text-[11px] font-mono tabular-nums"
                        >
                          {timeLabel}
                        </time>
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
              ))}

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
                  placeholder="Ask a question across your documents"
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
    </div>
  );
};

export default ChatPage;
