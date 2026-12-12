import aiServiceClient from './aiServiceClient.js';
import Document from '../models/Document.js';
import ApiError from '../utils/ApiError.js';
import { buildFileTypeFilter } from '../utils/queryHelpers.js';

class SearchService {
  async search(userId, role, query) {
    const { q, type = 'hybrid', fileType, category, dateFrom, dateTo, page = 1, limit = 10 } = query;
    
    if (!q || q.trim().length === 0) {
      throw new ApiError(400, 'Search query is required', 'EMPTY_QUERY');
    }
    
    // Strictly enforce document ownership for permission filtering
    const documentFilter = { owner: userId };
    
    // Apply additional filters
    const fileTypeFilter = buildFileTypeFilter(fileType);
    if (fileTypeFilter !== undefined) {
      documentFilter.fileType = fileTypeFilter;
    }
    if (category) {
      documentFilter.$or = [
        { category },
        { predictedCategory: category }
      ];
    }
    if (dateFrom || dateTo) {
      documentFilter.createdAt = {};
      if (dateFrom) documentFilter.createdAt.$gte = new Date(dateFrom);
      if (dateTo) documentFilter.createdAt.$lte = new Date(dateTo);
    }
    
    // Get allowed document IDs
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
    
    // Call AI service
    const searchResult = await aiServiceClient.search({
      query: q,
      search_type: type,
      allowed_document_ids: allowedDocIds,
      top_k: effectiveTopK,
      page: parsedPage,
      limit: parsedLimit
    });
    
    // Enrich results with document titles
    if (searchResult.results) {
      searchResult.results = searchResult.results.map(r => ({
        ...r,
        document_title: docMap[r.document_id]?.title || 'Unknown Document',
        file_type: docMap[r.document_id]?.fileType || r.file_type
      }));
    }
    
    return searchResult;
  }
}

export default new SearchService();
