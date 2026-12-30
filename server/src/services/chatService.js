import mongoose from 'mongoose';
import ChatSession from '../models/ChatSession.js';
import ChatMessage from '../models/ChatMessage.js';
import Document from '../models/Document.js';
import aiServiceClient from './aiServiceClient.js';
import ApiError from '../utils/ApiError.js';
import { formatLocalDateKey, resolveServerTimeContext } from '../utils/timeContext.js';

export const MAX_CHAT_SCOPED_IDS = 2000;
export const MAX_CHAT_FILTERED_IDS = 20000;
export const MAX_CHAT_CATALOG_ITEMS = 2000;

const selectPrioritizedCatalog = (catalog = [], question = '', maxItems = MAX_CHAT_CATALOG_ITEMS) => {
  if (!Array.isArray(catalog) || catalog.length <= maxItems) {
    return catalog;
  }

  const queryTerms = String(question || '')
    .toLowerCase()
    .split(/[^a-z0-9_\u0900-\u097f]+/)
    .filter((t) => t.length >= 2);

  if (queryTerms.length === 0) {
    return catalog.slice(0, maxItems);
  }

  const scored = catalog.map((item, idx) => {
    const haystack = [
      item.title,
      item.filename,
      item.category,
      item.summary_snippet,
      item.uploaded_local_date,
      ...(item.keywords || []),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    let hits = 0;
    for (const term of queryTerms) {
      if (haystack.includes(term)) hits += 1;
    }
    return { item, hits, idx };
  });

  scored.sort((a, b) => (b.hits - a.hits) || (a.idx - b.idx));
  return scored.slice(0, maxItems).map((entry) => entry.item);
};

class ChatService {
  async createSession(userId, title = 'New Chat') {
    const session = await ChatSession.create({ user: userId, title });
    return session;
  }
  
  async getSessions(userId) {
    return ChatSession.find({ user: userId })
      .sort({ updatedAt: -1 })
      .lean();
  }
  
  async getSession(sessionId, userId) {
    const session = await ChatSession.findOne({ _id: sessionId, user: userId }).lean();
    if (!session) throw new ApiError(404, 'Session not found');
    
    const messages = await ChatMessage.find({ session: sessionId })
      .sort({ createdAt: 1, _id: 1 })
      .lean();
    
    return { ...session, messages };
  }
  
  async deleteSession(sessionId, userId) {
    const session = await ChatSession.findOneAndDelete({ _id: sessionId, user: userId });
    if (!session) throw new ApiError(404, 'Session not found');
    await ChatMessage.deleteMany({ session: sessionId });
    return session;
  }
  
  _classifyAiError(err, payload = null) {
    const upstreamStatus = err?.response?.status;
    const errorCode = err?.response?.data?.error_code || payload?.error_code;
    const axiosCode = err?.code;

    if (
      upstreamStatus === 504 ||
      errorCode === 'AI_PROVIDER_TIMEOUT' ||
      axiosCode === 'ECONNABORTED' ||
      axiosCode === 'ETIMEDOUT'
    ) {
      return new ApiError(
        504,
        'The AI service timed out while generating a response. Please try again.',
        'AI_PROVIDER_TIMEOUT'
      );
    }

    if (
      upstreamStatus === 503 ||
      errorCode === 'AI_PROVIDER_UNAVAILABLE' ||
      axiosCode === 'ECONNREFUSED' ||
      axiosCode === 'ENOTFOUND' ||
      (err && !err.response)
    ) {
      return new ApiError(
        503,
        'The AI service is temporarily unavailable. Please try again in a moment.',
        'AI_PROVIDER_UNAVAILABLE'
      );
    }

    return new ApiError(
      502,
      'Unable to process your question right now. Please try again.',
      'AI_PROCESSING_ERROR'
    );
  }

  async sendMessage(sessionId, userId, role, question, documentIds = [], timeContext = null) {
    const ownerIdStr = userId ? String(userId).trim() : '';
    if (!ownerIdStr || !mongoose.Types.ObjectId.isValid(ownerIdStr)) {
      throw new ApiError(400, 'Valid user identifier is required', 'INVALID_OWNER_ID');
    }

    // Verify session ownership
    const session = await ChatSession.findOne({ _id: sessionId, user: ownerIdStr });
    if (!session) throw new ApiError(404, 'Session not found');

    // Always resolve current time from server clock using validated user timezone/locale
    const serverTimeContext = resolveServerTimeContext(timeContext);
    
    // Get user's allowed document IDs strictly scoped to owner (newest first for large-catalog prioritization)
    const hasExplicitSelection = Array.isArray(documentIds) && documentIds.length > 0;
    const docProjection = '_id title originalFilename category predictedCategory status createdAt metadata.extracted_title metadata.keywords metadata.summary_snippet';
    let docs;
    if (hasExplicitSelection) {
      // Verify user owns these documents
      docs = await Document.find({
        _id: { $in: documentIds },
        owner: ownerIdStr
      }).sort({ createdAt: -1 }).select(docProjection).lean();
    } else {
      // Use only documents owned by this user
      docs = await Document.find({ owner: ownerIdStr }).sort({ createdAt: -1 }).select(docProjection).lean();
    }

    const docTitleMap = {};
    const eligibleDocIds = [];
    const eligibleDocIdSet = new Set();
    const fullCatalog = [];
    docs.forEach(d => {
      const idStr = d._id.toString();
      const meta = d.metadata || {};
      const title = d.title || meta.extracted_title || d.originalFilename || 'Document';
      docTitleMap[idStr] = title;
      if (d.status !== 'failed') {
        eligibleDocIds.push(idStr);
        eligibleDocIdSet.add(idStr);
        const uploadedDate = d.createdAt ? new Date(d.createdAt) : null;
        const hasValidUploadDate = uploadedDate && !Number.isNaN(uploadedDate.getTime());
        fullCatalog.push({
          document_id: idStr,
          title,
          filename: d.originalFilename || '',
          category: d.category || d.predictedCategory || '',
          keywords: Array.isArray(meta.keywords)
            ? meta.keywords.map(k => String(k).trim()).filter(Boolean).slice(0, 8)
            : [],
          summary_snippet: meta.summary_snippet
            ? String(meta.summary_snippet).trim().slice(0, 300)
            : '',
          uploaded_at: hasValidUploadDate ? uploadedDate.toISOString() : '',
          uploaded_local_date: hasValidUploadDate
            ? formatLocalDateKey(uploadedDate, serverTimeContext.time_zone)
            : ''
        });
      }
    });

    const documentCatalog = selectPrioritizedCatalog(fullCatalog, question, MAX_CHAT_CATALOG_ITEMS);
    
    // Get prior chat history for context before executing AI call
    const history = await ChatMessage.find({ session: sessionId })
      .sort({ createdAt: -1, _id: -1 })
      .limit(10)
      .lean();
    
    const chatHistory = history.reverse().map(m => {
      const item = {
        role: m.role,
        content: m.content
      };
      if (m.createdAt) {
        const dt = new Date(m.createdAt);
        if (!Number.isNaN(dt.getTime())) {
          item.created_at = dt.toISOString();
        }
      }
      return item;
    });

    // Prefer indexed Qdrant/BM25 owner_id filtering when >2,000 unselected documents exist;
    // keep explicit allowed_document_ids (excluding failed docs, and keeping [] when zero eligible) otherwise.
    const sendExplicitIds =
      eligibleDocIds.length === 0 ||
      eligibleDocIds.length <= MAX_CHAT_SCOPED_IDS ||
      (hasExplicitSelection && eligibleDocIds.length <= MAX_CHAT_FILTERED_IDS);

    const chatPayload = {
      question,
      owner_id: ownerIdStr,
      document_catalog: documentCatalog,
      chat_history: chatHistory,
      pending_clarification: session.pendingClarification || null,
      time_context: serverTimeContext
    };
    if (sendExplicitIds) {
      chatPayload.allowed_document_ids = eligibleDocIds;
    }
    
    // Call AI service before persisting messages so failed turns leave history clean
    let aiResult;
    try {
      aiResult = await aiServiceClient.chat(chatPayload);
    } catch (err) {
      throw this._classifyAiError(err);
    }

    if (!aiResult || aiResult.success === false) {
      throw this._classifyAiError(null, aiResult);
    }

    const rawSources = Array.isArray(aiResult.sources) ? aiResult.sources : [];
    const scopedSources = rawSources.filter((src) => eligibleDocIdSet.has(String(src?.document_id || '')));

    const enrichedSources = scopedSources.map((src) => ({
      ...src,
      document_title: docTitleMap[src.document_id] || src.document_title || 'Document'
    }));

    // Persist turn only after a valid AI response is received
    const userMessage = await ChatMessage.create({
      session: sessionId,
      role: 'user',
      content: question
    });
    
    // Save assistant message
    const assistantMessage = await ChatMessage.create({
      session: sessionId,
      role: 'assistant',
      content: aiResult.answer || 'I could not generate a response.',
      sources: enrichedSources,
      metadata: {
        has_sufficient_context: aiResult.has_sufficient_context,
        needs_clarification: Boolean(aiResult.needs_clarification),
        clarification_candidates: Array.isArray(aiResult.clarification_candidates)
          ? aiResult.clarification_candidates
          : [],
        response_time_ms: aiResult.response_time_ms
      }
    });
    
    // Update session & clarification state
    session.messageCount = (session.messageCount || 0) + 2;
    session.lastMessageAt = new Date();
    session.pendingClarification = aiResult.pending_clarification || null;
    session.markModified('pendingClarification');
    if (session.title === 'New Chat') {
      session.title = question.substring(0, 50);
    }
    await session.save();
    
    return {
      userMessage,
      assistantMessage,
      sources: enrichedSources
    };
  }
}

export default new ChatService();
