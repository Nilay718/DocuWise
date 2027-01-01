import mongoose from 'mongoose';
import User from '../models/User.js';
import Workspace from '../models/Workspace.js';
import WorkspaceMember from '../models/WorkspaceMember.js';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';

const toObjectIdString = (val) => {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (val._id) return String(val._id).trim();
  return String(val).trim();
};

const isDuplicateKeyError = (err) => (
  err?.code === 11000 || String(err?.message || '').includes('E11000')
);

class WorkspaceService {
  /**
   * Ensures a user has exactly one active personal Workspace + active 'owner' WorkspaceMember
   * and repairs partial creation states safely without overwriting a valid defaultWorkspace.
   */
  async ensurePersonalWorkspace(rawUserId, options = {}) {
    const userIdStr = toObjectIdString(rawUserId);
    if (!userIdStr || !mongoose.Types.ObjectId.isValid(userIdStr)) {
      throw new ApiError(400, 'Valid user identifier is required', 'INVALID_USER_ID');
    }

    const UserModel = options.UserModel || User;
    const WorkspaceModel = options.WorkspaceModel || Workspace;
    const WorkspaceMemberModel = options.WorkspaceMemberModel || WorkspaceMember;

    const user = await UserModel.findById(userIdStr).select('_id defaultWorkspace isActive').lean();
    if (!user) {
      throw new ApiError(404, 'User not found', 'USER_NOT_FOUND');
    }

    const userObjectId = user._id;
    let workspace = null;
    let danglingWorkspaceId = null;

    // 1. Validate existing defaultWorkspace pointer if present; never replace a valid one.
    if (user.defaultWorkspace) {
      const existingByRef = await WorkspaceModel.findOne({
        _id: user.defaultWorkspace,
        owner: userObjectId,
        type: 'personal',
      });
      if (existingByRef) {
        if (!existingByRef.isActive) {
          existingByRef.isActive = true;
          await existingByRef.save();
        }
        workspace = existingByRef;
      } else {
        danglingWorkspaceId = user.defaultWorkspace;
        logger.warn(`Repairing dangling defaultWorkspace (${String(danglingWorkspaceId)}) for user ${userIdStr}`);
      }
    }

    // 2. Find existing personal workspace by (owner, type='personal') or create race-safely.
    if (!workspace) {
      workspace = await WorkspaceModel.findOne({
        owner: userObjectId,
        type: 'personal',
      });

      if (!workspace) {
        let initialBackfilledAt = null;
        if (options.markBackfilled === true) {
          initialBackfilledAt = new Date();
        }

        try {
          workspace = await WorkspaceModel.create({
            name: 'Personal Workspace',
            type: 'personal',
            owner: userObjectId,
            isDefault: true,
            isActive: true,
            backfilledAt: initialBackfilledAt,
          });
        } catch (err) {
          if (!isDuplicateKeyError(err)) {
            throw err;
          }
          workspace = await WorkspaceModel.findOne({
            owner: userObjectId,
            type: 'personal',
          });
          if (!workspace) {
            throw new ApiError(500, 'Failed to resolve personal workspace after race', 'WORKSPACE_PROVISION_FAILED');
          }
        }
      }

      if (!workspace.isActive) {
        workspace.isActive = true;
        await workspace.save();
      }
    }

    // 3. Reconcile active 'owner' WorkspaceMember idempotently (recovers partial failures & concurrent races).
    let member = null;
    try {
      member = await WorkspaceMemberModel.findOneAndUpdate(
        { workspace: workspace._id, user: userObjectId },
        {
          $set: { role: 'owner', status: 'active' },
          $setOnInsert: { joinedAt: new Date() },
        },
        { upsert: true, new: true }
      );
    } catch (err) {
      if (!isDuplicateKeyError(err)) {
        throw err;
      }
      member = await WorkspaceMemberModel.findOneAndUpdate(
        { workspace: workspace._id, user: userObjectId },
        { $set: { role: 'owner', status: 'active' } },
        { new: true }
      );
    }
    if (!member) {
      throw new ApiError(500, 'Failed to ensure personal workspace membership', 'WORKSPACE_MEMBER_FAILED');
    }

    // 4. Persist User.defaultWorkspace only when null/missing or repairing a confirmed dangling reference.
    if (!user.defaultWorkspace || danglingWorkspaceId) {
      const pointerConditions = [
        { defaultWorkspace: null },
        { defaultWorkspace: { $exists: false } },
      ];
      if (danglingWorkspaceId) {
        pointerConditions.push({ defaultWorkspace: danglingWorkspaceId });
      }
      await UserModel.updateOne(
        { _id: userObjectId, $or: pointerConditions },
        { $set: { defaultWorkspace: workspace._id } }
      );
    }

    return { workspace, member };
  }

  /**
   * Resolves and authorizes the authenticated user's personal workspace context.
   * Rejects any client-supplied foreign, non-personal, or malformed workspace ID.
   */
  async resolvePersonalWorkspaceContext(rawUserId, requestedWorkspaceId = null, options = {}) {
    const { workspace, member } = await this.ensurePersonalWorkspace(rawUserId, options);
    const workspaceIdStr = String(workspace._id);

    if (requestedWorkspaceId !== null && requestedWorkspaceId !== undefined && String(requestedWorkspaceId).trim() !== '') {
      const reqWsStr = String(requestedWorkspaceId).trim();
      if (!mongoose.Types.ObjectId.isValid(reqWsStr)) {
        throw new ApiError(400, 'Invalid workspace identifier', 'INVALID_WORKSPACE_ID');
      }
      if (
        reqWsStr !== workspaceIdStr ||
        workspace.type !== 'personal' ||
        String(workspace.owner) !== toObjectIdString(rawUserId) ||
        member?.status !== 'active'
      ) {
        throw new ApiError(403, 'Access denied to workspace', 'WORKSPACE_ACCESS_DENIED');
      }
    }

    return {
      workspace,
      member,
      workspaceId: workspace._id,
      workspaceIdStr,
      strictWorkspaceFilter: Boolean(workspace.backfilledAt),
    };
  }

  /**
   * Builds a MongoDB Document query filter that ALWAYS requires owner == userId
   * and additively enforces personal workspace scope (tightening to strict non-null once backfilled).
   */
  buildDocumentScopeFilter(ownerId, workspaceContext = null, baseFilter = {}) {
    const filter = { ...baseFilter, owner: ownerId };
    if (!workspaceContext?.workspaceId) {
      return filter;
    }

    const wsClause = workspaceContext.strictWorkspaceFilter
      ? { workspace: workspaceContext.workspaceId }
      : { $or: [{ workspace: workspaceContext.workspaceId }, { workspace: null }, { workspace: { $exists: false } }] };

    if (filter.$and) {
      return { ...filter, $and: [...filter.$and, wsClause] };
    }
    if (filter.$or && wsClause.$or) {
      return { ...filter, $and: [wsClause] };
    }
    if (wsClause.$or) {
      return { ...filter, $and: [wsClause] };
    }
    return { ...filter, ...wsClause };
  }

  /**
   * Builds a MongoDB ChatSession filter that ALWAYS enforces creator user == userId
   * (chat privacy preserved even in future shared workspaces) plus additive workspace scoping.
   */
  buildChatSessionScopeFilter(userId, workspaceContext = null, extraFilter = {}) {
    const filter = { ...extraFilter, user: userId };
    if (!workspaceContext?.workspaceId) {
      return filter;
    }

    if (workspaceContext.strictWorkspaceFilter) {
      return { ...filter, workspace: workspaceContext.workspaceId };
    }
    return {
      ...filter,
      $or: [{ workspace: workspaceContext.workspaceId }, { workspace: null }, { workspace: { $exists: false } }],
    };
  }
}

export { WorkspaceService };
export default new WorkspaceService();
