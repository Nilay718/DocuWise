import mongoose from 'mongoose';
import SavedSearch from '../models/SavedSearch.js';
import Collection from '../models/Collection.js';
import Tag from '../models/Tag.js';
import ApiError from '../utils/ApiError.js';
import workspaceService from './workspaceService.js';

class SavedSearchService {
  async _resolveWorkspaceContext(userId, options = {}) {
    if (options.workspaceContext) {
      return options.workspaceContext;
    }
    return await workspaceService.resolvePersonalWorkspaceContext(userId, options.workspaceId ?? null);
  }

  async _sanitizeAndAuthorizeFilters(rawFilters = {}, userId, workspaceContext) {
    const filters = {
      fileType: String(rawFilters?.fileType || '').trim(),
      category: String(rawFilters?.category || '').trim(),
      dateFrom: rawFilters?.dateFrom ? new Date(rawFilters.dateFrom) : null,
      dateTo: rawFilters?.dateTo ? new Date(rawFilters.dateTo) : null,
      folderId: null,
      unfiledOnly: Boolean(rawFilters?.unfiledOnly && !rawFilters?.folderId),
      tagIds: [],
    };

    if (rawFilters?.folderId) {
      const folderStr = String(rawFilters.folderId).trim();
      const folderDoc = await Collection.findOne({
        _id: folderStr,
        workspace: workspaceContext.workspaceId,
        createdBy: userId,
      }).select('_id').lean();
      if (!folderDoc) {
        throw new ApiError(404, 'Referenced folder not found in workspace', 'FOLDER_NOT_FOUND');
      }
      filters.folderId = folderDoc._id;
    }

    if (Array.isArray(rawFilters?.tagIds) && rawFilters.tagIds.length > 0) {
      const uniqueTagIds = [...new Set(rawFilters.tagIds.map((t) => String(t).trim()).filter(Boolean))];
      const tagsFound = await Tag.find({
        _id: { $in: uniqueTagIds },
        workspace: workspaceContext.workspaceId,
        createdBy: userId,
      }).select('_id').lean();
      if (tagsFound.length !== uniqueTagIds.length) {
        throw new ApiError(404, 'One or more referenced tags were not found in workspace', 'TAG_NOT_FOUND');
      }
      filters.tagIds = tagsFound.map((t) => t._id);
    }

    return filters;
  }

  async listSavedSearches(userId, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    return SavedSearch.find({
      workspace: workspaceContext.workspaceId,
      user: userId,
    })
      .sort({ updatedAt: -1 })
      .populate('filters.folderId', 'name color')
      .populate('filters.tagIds', 'name color')
      .lean();
  }

  async createSavedSearch(userId, payload = {}, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const cleanFilters = await this._sanitizeAndAuthorizeFilters(payload.filters || {}, userId, workspaceContext);

    const created = await SavedSearch.create({
      workspace: workspaceContext.workspaceId,
      user: userId,
      name: String(payload.name || '').trim(),
      query: String(payload.query || '').trim(),
      searchType: payload.searchType || 'hybrid',
      filters: cleanFilters,
    });

    return SavedSearch.findById(created._id)
      .populate('filters.folderId', 'name color')
      .populate('filters.tagIds', 'name color')
      .lean();
  }

  async updateSavedSearch(savedSearchId, userId, updates = {}, options = {}) {
    if (!mongoose.Types.ObjectId.isValid(savedSearchId)) {
      throw new ApiError(400, 'Invalid saved search ID', 'VALIDATION_ERROR');
    }
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const savedSearch = await SavedSearch.findOne({
      _id: savedSearchId,
      workspace: workspaceContext.workspaceId,
      user: userId,
    });
    if (!savedSearch) {
      throw new ApiError(404, 'Saved search not found', 'SAVED_SEARCH_NOT_FOUND');
    }

    if (updates.name !== undefined) {
      savedSearch.name = String(updates.name || '').trim();
    }
    if (updates.query !== undefined) {
      savedSearch.query = String(updates.query || '').trim();
    }
    if (updates.searchType !== undefined) {
      savedSearch.searchType = updates.searchType;
    }
    if (updates.filters !== undefined) {
      savedSearch.filters = await this._sanitizeAndAuthorizeFilters(updates.filters, userId, workspaceContext);
    }

    await savedSearch.save();
    return SavedSearch.findById(savedSearch._id)
      .populate('filters.folderId', 'name color')
      .populate('filters.tagIds', 'name color')
      .lean();
  }

  async deleteSavedSearch(savedSearchId, userId, options = {}) {
    if (!mongoose.Types.ObjectId.isValid(savedSearchId)) {
      throw new ApiError(400, 'Invalid saved search ID', 'VALIDATION_ERROR');
    }
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const deleted = await SavedSearch.findOneAndDelete({
      _id: savedSearchId,
      workspace: workspaceContext.workspaceId,
      user: userId,
    });
    if (!deleted) {
      throw new ApiError(404, 'Saved search not found', 'SAVED_SEARCH_NOT_FOUND');
    }
    return { deleted: true, id: String(deleted._id) };
  }
}

export default new SavedSearchService();
