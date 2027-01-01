import mongoose from 'mongoose';
import ChatSession from '../models/ChatSession.js';
import ChatMessage from '../models/ChatMessage.js';
import Document from '../models/Document.js';
import aiServiceClient, { classifyUpstreamAiError } from './aiServiceClient.js';
import ApiError from '../utils/ApiError.js';
import { formatLocalDateKey, resolveServerTimeContext } from '../utils/timeContext.js';
import workspaceService from './workspaceService.js';

const MAX_CHAT_HISTORY_CHARS = 6000;
const MAX_CHAT_HISTORY_MESSAGE_CHARS = 1500;

export const buildBoundedChatHistory = (
  messages = [],
  { maxChars = MAX_CHAT_HISTORY_CHARS, maxMessageChars = MAX_CHAT_HISTORY_MESSAGE_CHARS } = {}
) => {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const selected = [];
  let usedChars = 0;

  for (const m of messages) {
    const rawContent = String(m?.content || '').trim();
    if (!rawContent) continue;
    const clipped = rawContent.length > maxMessageChars
      ? `${rawContent.slice(0, maxMessageChars).trimEnd()}...`
      : rawContent;

    if (selected.length > 0 && usedChars + clipped.length > maxChars) {
      break;
    }

    const item = {
      role: m.role || 'user',
      content: clipped,
    };
    if (m.createdAt) {
      const dt = new Date(m.createdAt);
      if (!Number.isNaN(dt.getTime())) {
        item.created_at = dt.toISOString();
      }
    }
    selected.push(item);
    usedChars += clipped.length;
  }

  return selected.reverse();
};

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
  async _resolveWorkspaceContext(userId, options = {}) {
    if (options.workspaceContext) {
      return options.workspaceContext;
    }
    return await workspaceService.resolvePersonalWorkspaceContext(userId, options.workspaceId ?? null);
  }

  async _resolveAuthorizedScopedDocuments(userId, workspaceContext, rawIds = []) {
    const seen = new Set();
    const uniqueIds = [];
    for (const raw of Array.isArray(rawIds) ? rawIds : []) {
      const idStr = String(raw || '').trim();
      if (!idStr) continue;
      if (!mongoose.Types.ObjectId.isValid(idStr)) {
        throw new ApiError(400, 'Invalid document ID in workspace scope', 'VALIDATION_ERROR');
      }
      if (!seen.has(idStr)) {
        seen.add(idStr);
        uniqueIds.push(idStr);
      }
    }

    if (uniqueIds.length === 0) {
      return { uniqueIds: [], authorizedDocs: [], authorizedIds: [] };
    }

    const filter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext, {
      _id: { $in: uniqueIds },
    });
    const docs = await Document.find(filter)
      .select('_id title originalFilename fileType status')
      .lean();

    const byId = new Map(docs.map((doc) => [String(doc._id), doc]));
    const authorizedDocs = uniqueIds.map((id) => byId.get(id)).filter(Boolean);
    const authorizedIds = authorizedDocs.map((doc) => doc._id);
    return { uniqueIds, authorizedDocs, authorizedIds };
  }

  async _attachScopedDocuments(sessions = []) {
    const list = Array.isArray(sessions) ? sessions : [sessions];
    const allIds = [];
    const seen = new Set();
    for (const s of list) {
      if (!s) continue;
      const rawRefs = Array.isArray(s.scopedDocuments) && s.scopedDocuments.length > 0
        ? s.scopedDocuments
        : (s.document ? [s.document] : []);
      for (const ref of rawRefs) {
        const idStr = String(ref?._id || ref || '').trim();
        if (idStr && mongoose.Types.ObjectId.isValid(idStr) && !seen.has(idStr)) {
          seen.add(idStr);
          allIds.push(idStr);
        }
      }
    }

    let docsById = new Map();
    if (allIds.length > 0) {
      const docs = await Document.find({ _id: { $in: allIds } })
        .select('_id owner workspace title originalFilename fileType status')
        .lean();
      docsById = new Map(docs.map((d) => [String(d._id), d]));
    }

    return list.map((s) => {
      if (!s) return s;
      const plain = typeof s.toObject === 'function' ? s.toObject() : { ...s };
      const ownerStr = String(plain.user?._id || plain.user || '');
      const wsStr = plain.workspace ? String(plain.workspace) : null;
      const rawRefs = Array.isArray(plain.scopedDocuments) && plain.scopedDocuments.length > 0
        ? plain.scopedDocuments
        : (plain.document ? [plain.document] : []);

      const hydrated = [];
      for (const ref of rawRefs) {
        const idStr = String(ref?._id || ref || '').trim();
        const found = docsById.get(idStr);
        if (!found) continue;
        if (ownerStr && String(found.owner) !== ownerStr) continue;
        if (wsStr && found.workspace && String(found.workspace) !== wsStr) continue;
        hydrated.push({
          _id: found._id,
          title: found.title || found.originalFilename || 'Document',
          originalFilename: found.originalFilename,
          fileType: found.fileType,
          status: found.status,
        });
      }
      plain.scopedDocuments = hydrated;
      return plain;
    });
  }

  async createSession(userId, title = 'New Chat', options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    if (!workspaceContext?.workspaceId) {
      throw new ApiError(500, 'Personal workspace could not be resolved for chat session creation', 'WORKSPACE_REQUIRED');
    }

    const rawScopedInput = Array.isArray(options.documentIds)
      ? options.documentIds
      : (options.documentId ? [options.documentId] : []);
    const { uniqueIds, authorizedIds } = await this._resolveAuthorizedScopedDocuments(
      userId,
      workspaceContext,
      rawScopedInput
    );
    if (uniqueIds.length > 0 && authorizedIds.length !== uniqueIds.length) {
      throw new ApiError(404, 'Selected document not found', 'DOCUMENT_NOT_FOUND');
    }

    const session = await ChatSession.create({
      user: userId,
      workspace: workspaceContext.workspaceId,
      title,
      ...(authorizedIds.length === 1 ? { document: authorizedIds[0] } : {}),
      scopedDocuments: authorizedIds,
    });
    const [enriched] = await this._attachScopedDocuments([session]);
    return enriched;
  }
  
  async getSessions(userId, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const filter = workspaceService.buildChatSessionScopeFilter(userId, workspaceContext);
    const sessions = await ChatSession.find(filter)
      .sort({ updatedAt: -1 })
      .lean();
    return this._attachScopedDocuments(sessions);
  }
  
  async getSession(sessionId, userId, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const filter = workspaceService.buildChatSessionScopeFilter(userId, workspaceContext, { _id: sessionId });
    const session = await ChatSession.findOne(filter).lean();
    if (!session) throw new ApiError(404, 'Session not found');
    
    const messages = await ChatMessage.find({ session: sessionId })
      .sort({ createdAt: 1, _id: 1 })
      .lean();
    
    const [enriched] = await this._attachScopedDocuments([session]);
    return { ...enriched, messages };
  }

  async updateSession(sessionId, userId, updates = {}, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const filter = workspaceService.buildChatSessionScopeFilter(userId, workspaceContext, { _id: sessionId });
    const session = await ChatSession.findOne(filter);
    if (!session) throw new ApiError(404, 'Session not found');

    if (updates.title !== undefined) {
      const trimmedTitle = typeof updates.title === 'string' ? updates.title.trim() : '';
      if (!trimmedTitle || trimmedTitle.length > 200) {
        throw new ApiError(400, 'Session title must be between 1 and 200 characters', 'VALIDATION_ERROR');
      }
      session.title = trimmedTitle;
    }

    if (updates.documentIds !== undefined) {
      const { uniqueIds, authorizedIds } = await this._resolveAuthorizedScopedDocuments(
        userId,
        workspaceContext,
        updates.documentIds
      );
      if (uniqueIds.length > 0 && authorizedIds.length !== uniqueIds.length) {
        throw new ApiError(404, 'Selected document not found', 'DOCUMENT_NOT_FOUND');
      }
      session.scopedDocuments = authorizedIds;
      session.document = authorizedIds.length === 1 ? authorizedIds[0] : undefined;
    }

    await session.save();
    const [enriched] = await this._attachScopedDocuments([session]);
    return enriched;
  }
  
  async deleteSession(sessionId, userId, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const filter = workspaceService.buildChatSessionScopeFilter(userId, workspaceContext, { _id: sessionId });
    const session = await ChatSession.findOneAndDelete(filter);
    if (!session) throw new ApiError(404, 'Session not found');
    await ChatMessage.deleteMany({ session: sessionId });
    return session;
  }
  
  _classifyAiError(err, payload = null) {
    return classifyUpstreamAiError(
      err,
      payload,
      'Unable to process your question right now. Please try again.'
    );
  }

  async sendMessage(sessionId, userId, role, question, documentIds = undefined, timeContext = null, options = {}) {
    const ownerIdStr = userId ? String(userId).trim() : '';
    if (!ownerIdStr || !mongoose.Types.ObjectId.isValid(ownerIdStr)) {
      throw new ApiError(400, 'Valid user identifier is required', 'INVALID_OWNER_ID');
    }

    const workspaceContext = await this._resolveWorkspaceContext(ownerIdStr, options);

    // Verify session ownership (always creator-private) & additive workspace scoping
    const sessionFilter = workspaceService.buildChatSessionScopeFilter(ownerIdStr, workspaceContext, { _id: sessionId });
    const session = await ChatSession.findOne(sessionFilter);
    if (!session) throw new ApiError(404, 'Session not found');

    // Always resolve current time from server clock using validated user timezone/locale
    const serverTimeContext = resolveServerTimeContext(timeContext);
    
    // Get user's allowed document IDs strictly scoped to owner + personal workspace (newest first)
    const fallbackSessionScopeIds = Array.isArray(session.scopedDocuments) && session.scopedDocuments.length > 0
      ? session.scopedDocuments.map((id) => String(id))
      : (session.document ? [String(session.document)] : []);
    const effectiveRequestedIds = Array.isArray(documentIds)
      ? documentIds
      : fallbackSessionScopeIds;
    const hasExplicitSelection = Array.isArray(effectiveRequestedIds) && effectiveRequestedIds.length > 0;
    const docProjection = '_id title originalFilename category predictedCategory status createdAt metadata.extracted_title metadata.keywords metadata.summary_snippet';
    const docFilter = workspaceService.buildDocumentScopeFilter(
      ownerIdStr,
      workspaceContext,
      hasExplicitSelection ? { _id: { $in: effectiveRequestedIds } } : {}
    );
    const docs = await Document.find(docFilter).sort({ createdAt: -1 }).select(docProjection).lean();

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
    
    // Get prior chat history for context before executing AI call, bounded by character budget
    const history = await ChatMessage.find({ session: sessionId })
      .sort({ createdAt: -1, _id: -1 })
      .limit(10)
      .lean();

    const chatHistory = buildBoundedChatHistory(history);

    // Prefer indexed Qdrant/BM25 owner_id filtering when >2,000 unselected documents exist;
    // keep explicit allowed_document_ids (excluding failed docs, and keeping [] when zero eligible) otherwise.
    const sendExplicitIds =
      eligibleDocIds.length === 0 ||
      eligibleDocIds.length <= MAX_CHAT_SCOPED_IDS ||
      (hasExplicitSelection && eligibleDocIds.length <= MAX_CHAT_FILTERED_IDS);

    const chatPayload = {
      question,
      owner_id: ownerIdStr,
      workspace_id: workspaceContext.workspaceIdStr,
      workspace_strict: Boolean(workspaceContext.strictWorkspaceFilter),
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
