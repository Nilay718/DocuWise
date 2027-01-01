import workspaceService from '../services/workspaceService.js';
import documentService from '../services/documentService.js';
import { success } from '../utils/responseHelper.js';

class WorkspaceController {
  async getCurrentWorkspace(req, res, next) {
    try {
      const ctx = req.workspaceContext || await workspaceService.resolvePersonalWorkspaceContext(
        req.user._id,
        req.headers['x-workspace-id'] ?? null
      );
      return res.json(success('Workspace retrieved', {
        workspace: {
          _id: ctx.workspace._id,
          name: ctx.workspace.name,
          type: ctx.workspace.type,
          role: ctx.member?.role || 'owner',
          isDefault: Boolean(ctx.workspace.isDefault),
          backfilledAt: ctx.workspace.backfilledAt || null,
        },
      }));
    } catch (error) {
      next(error);
    }
  }

  async getCurrentWorkspaceStorage(req, res, next) {
    try {
      const storage = await documentService.getWorkspaceStorage(req.user._id, req.user.role, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Workspace storage retrieved', storage));
    } catch (error) {
      next(error);
    }
  }
}

export default new WorkspaceController();
