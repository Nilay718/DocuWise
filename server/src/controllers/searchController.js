import searchService from '../services/searchService.js';
import { success } from '../utils/responseHelper.js';

class SearchController {
  async search(req, res, next) {
    try {
      const results = await searchService.search(req.user._id, req.user.role, req.query, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Search results retrieved', results));
    } catch (error) { next(error); }
  }
}
export default new SearchController();
