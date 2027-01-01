import savedSearchService from '../services/savedSearchService.js';
import { success } from '../utils/responseHelper.js';

class SavedSearchController {
  async listSavedSearches(req, res, next) {
    try {
      const items = await savedSearchService.listSavedSearches(req.user._id, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Saved searches retrieved', items));
    } catch (error) { next(error); }
  }

  async createSavedSearch(req, res, next) {
    try {
      const item = await savedSearchService.createSavedSearch(req.user._id, req.body, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.status(201).json(success('Search saved', item));
    } catch (error) { next(error); }
  }

  async updateSavedSearch(req, res, next) {
    try {
      const item = await savedSearchService.updateSavedSearch(req.params.id, req.user._id, req.body, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Saved search updated', item));
    } catch (error) { next(error); }
  }

  async deleteSavedSearch(req, res, next) {
    try {
      const result = await savedSearchService.deleteSavedSearch(req.params.id, req.user._id, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Saved search deleted', result));
    } catch (error) { next(error); }
  }
}

export default new SavedSearchController();
