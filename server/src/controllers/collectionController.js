import collectionService from '../services/collectionService.js';
import { success } from '../utils/responseHelper.js';

class CollectionController {
  async listCollections(req, res, next) {
    try {
      const data = await collectionService.listCollections(req.user._id, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Folders retrieved', data));
    } catch (error) { next(error); }
  }

  async createCollection(req, res, next) {
    try {
      const folder = await collectionService.createCollection(req.user._id, req.body, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.status(201).json(success('Folder created', folder));
    } catch (error) { next(error); }
  }

  async updateCollection(req, res, next) {
    try {
      const folder = await collectionService.updateCollection(req.params.id, req.user._id, req.body, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Folder updated', folder));
    } catch (error) { next(error); }
  }

  async deleteCollection(req, res, next) {
    try {
      const result = await collectionService.deleteCollection(req.params.id, req.user._id, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Folder deleted', result));
    } catch (error) { next(error); }
  }
}

export default new CollectionController();
