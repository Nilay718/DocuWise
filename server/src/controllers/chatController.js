import chatService from '../services/chatService.js';
import { success } from '../utils/responseHelper.js';

class ChatController {
  async createSession(req, res, next) {
    try {
      const session = await chatService.createSession(req.user._id, req.body.title, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
        documentId: req.body.documentId,
        documentIds: req.body.documentIds,
      });
      return res.status(201).json(success('Chat session created', session));
    } catch (error) { next(error); }
  }
  async listSessions(req, res, next) {
    try {
      const sessions = await chatService.getSessions(req.user._id, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Chat sessions retrieved', sessions));
    } catch (error) { next(error); }
  }
  async getSession(req, res, next) {
    try {
      const session = await chatService.getSession(req.params.id, req.user._id, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Chat session retrieved', session));
    } catch (error) { next(error); }
  }
  async updateSession(req, res, next) {
    try {
      const session = await chatService.updateSession(req.params.id, req.user._id, req.body, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Chat session updated', session));
    } catch (error) { next(error); }
  }
  async deleteSession(req, res, next) {
    try {
      await chatService.deleteSession(req.params.id, req.user._id, {
        workspaceContext: req.workspaceContext,
        workspaceId: req.workspaceId,
      });
      return res.json(success('Chat session deleted'));
    } catch (error) { next(error); }
  }
  async sendMessage(req, res, next) {
    try {
      const msg = await chatService.sendMessage(
        req.params.id, req.user._id, req.user.role,
        req.body.question, req.body.documentIds, req.body.timeContext,
        { workspaceContext: req.workspaceContext, workspaceId: req.workspaceId }
      );
      return res.json(success('Message sent', msg));
    } catch (error) { next(error); }
  }
}
export default new ChatController();
