import mongoose from 'mongoose';
import aiServiceClient, { classifyUpstreamAiError } from './aiServiceClient.js';
import Document from '../models/Document.js';
import ApiError from '../utils/ApiError.js';
import { buildFileTypeFilter } from '../utils/queryHelpers.js';
import workspaceService from './workspaceService.js';

export const MAX_SCOPED_DOCUMENT_IDS = 2000;
export const MAX_FILTERED_DOCUMENT_IDS = 20000;

class SearchService {
  async search(userId, role, query, options = {}) {
    const { q, type = 'hybrid', fileType, category, folder, tags, dateFrom, dateTo, page = 1, limit = 10 } = query;
    
    if (!q || q.trim().length === 0) {
      throw new ApiError(400, 'Search query is required', 'EMPTY_QUERY');
    }

    const ownerIdStr = userId ? String(userId).trim() : '';
    if (!ownerIdStr || !mongoose.Types.ObjectId.isValid(ownerIdStr)) {
      throw new ApiError(400, 'Valid user identifier is required', 'INVALID_OWNER_ID');
    }

    const workspaceContext = options.workspaceContext ||
      await workspaceService.resolvePersonalWorkspaceContext(ownerIdStr, options.workspaceId ?? null);
    
    // Strictly enforce document ownership + additive workspace scoping and exclude failed documents
    const baseFilter = { status: { $ne: 'failed' } };
    
    // Apply additional filters
    const fileTypeFilter = buildFileTypeFilter(fileType);
    if (fileTypeFilter !== undefined) {
      baseFilter.fileType = fileTypeFilter;
    }
    if (category) {
      baseFilter.$or = [
        { category },
        { predictedCategory: category }
      ];
    }
    if (dateFrom || dateTo) {
      baseFilter.createdAt = {};
      if (dateFrom) baseFilter.createdAt.$gte = new Date(dateFrom);
      if (dateTo) baseFilter.createdAt.$lte = new Date(dateTo);
    }

    let unfiledFolderClause = null;
    let hasFolderOrTagFilter = false;
    if (folder !== undefined && folder !== '') {
      const folderVal = String(folder).trim();
      if (folderVal.toLowerCase() === 'unfiled') {
        unfiledFolderClause = { $or: [{ folder: null }, { folder: { $exists: false } }] };
        hasFolderOrTagFilter = true;
      } else if (folderVal.toLowerCase() !== 'all') {
        if (!mongoose.Types.ObjectId.isValid(folderVal)) {
          throw new ApiError(400, 'Invalid folder filter', 'VALIDATION_ERROR');
        }
        baseFilter.folder = new mongoose.Types.ObjectId(folderVal);
        hasFolderOrTagFilter = true;
      }
    }

    if (tags !== undefined && tags !== '') {
      const tagTokens = String(tags).split(',').map((t) => t.trim()).filter(Boolean);
      if (tagTokens.length > 0) {
        if (tagTokens.some((t) => !mongoose.Types.ObjectId.isValid(t))) {
          throw new ApiError(400, 'Invalid tags filter', 'VALIDATION_ERROR');
        }
        baseFilter.tags = { $in: [...new Set(tagTokens)].map((id) => new mongoose.Types.ObjectId(id)) };
        hasFolderOrTagFilter = true;
      }
    }

    if (unfiledFolderClause) {
      baseFilter.$and = baseFilter.$and ? [...baseFilter.$and, unfiledFolderClause] : [unfiledFolderClause];
    }

    const documentFilter = workspaceService.buildDocumentScopeFilter(ownerIdStr, workspaceContext, baseFilter);

    const hasSubFilters = fileTypeFilter !== undefined || Boolean(category || dateFrom || dateTo) || hasFolderOrTagFilter;
    
    // Get allowed document IDs scoped strictly to owner + filters
    const allowedDocs = await Document.find(documentFilter).select('_id title fileType').lean();
    const allowedDocIds = allowedDocs.map(d => d._id.toString());
    
    if (allowedDocIds.length === 0) {
      return { results: [], total: 0, query: q };
    }
    
    // Build document title map
    const docMap = {};
    allowedDocs.forEach(d => { docMap[d._id.toString()] = { title: d.title, fileType: d.fileType }; });

    const parsedPage = Math.max(1, parseInt(page, 10) || 1);
    const parsedLimit = Math.max(1, Math.min(100, parseInt(limit, 10) || 10));
    const effectiveTopK = Math.max(20, parsedPage * parsedLimit);

    const searchPayload = {
      query: q,
      search_type: type,
      owner_id: ownerIdStr,
      workspace_id: workspaceContext.workspaceIdStr,
      workspace_strict: Boolean(workspaceContext.strictWorkspaceFilter),
      top_k: effectiveTopK,
      page: parsedPage,
      limit: parsedLimit
    };

    // Prefer indexed Qdrant/BM25 owner_id filtering when >2,000 unfiltered docs match,
    // while keeping explicit allowed_document_ids for smaller sets or filtered subsets.
    const sendExplicitIds =
      allowedDocIds.length <= MAX_SCOPED_DOCUMENT_IDS ||
      (hasSubFilters && allowedDocIds.length <= MAX_FILTERED_DOCUMENT_IDS);

    if (sendExplicitIds) {
      searchPayload.allowed_document_ids = allowedDocIds;
    }
    
    // Call AI service
    let searchResult;
    try {
      searchResult = await aiServiceClient.search(searchPayload);
    } catch (err) {
      throw classifyUpstreamAiError(err, null, 'Unable to complete search right now. Please try again.');
    }

    if (!searchResult || searchResult.success === false) {
      throw classifyUpstreamAiError(null, searchResult, 'Unable to complete search right now. Please try again.');
    }
    
    // Server-side scoping & title enrichment
    if (searchResult.results) {
      if (!sendExplicitIds) {
        const originalCount = searchResult.results.length;
        const scopedResults = searchResult.results.filter(r => Boolean(docMap[r.document_id]));
        const droppedCount = originalCount - scopedResults.length;
        searchResult.results = scopedResults.map(r => ({
          ...r,
          document_title: docMap[r.document_id].title || 'Unknown Document',
          file_type: docMap[r.document_id].fileType || r.file_type
        }));
        if (typeof searchResult.total === 'number' && droppedCount > 0) {
          searchResult.total = Math.max(searchResult.results.length, searchResult.total - droppedCount);
        }
      } else {
        searchResult.results = searchResult.results.map(r => ({
          ...r,
          document_title: docMap[r.document_id]?.title || 'Unknown Document',
          file_type: docMap[r.document_id]?.fileType || r.file_type
        }));
      }
    }
    
    return searchResult;
  }
}

export default new SearchService();
