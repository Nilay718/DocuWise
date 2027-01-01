import tagService from '../services/tagService.js';
import { success } from '../utils/responseHelper.js';

class TagController {
  async listTags(req, res, next) {
    try {
      const tags = await tagService.listTags(req.user._id, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Tags retrieved', tags));
    } catch (error) { next(error); }
  }

  async createTag(req, res, next) {
    try {
      const tag = await tagService.createTag(req.user._id, req.body, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.status(201).json(success('Tag created', tag));
    } catch (error) { next(error); }
  }

  async updateTag(req, res, next) {
    try {
      const tag = await tagService.updateTag(req.params.id, req.user._id, req.body, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Tag updated', tag));
    } catch (error) { next(error); }
  }

  async deleteTag(req, res, next) {
    try {
      const result = await tagService.deleteTag(req.params.id, req.user._id, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Tag deleted', result));
    } catch (error) { next(error); }
  }
}

export default new TagController();
