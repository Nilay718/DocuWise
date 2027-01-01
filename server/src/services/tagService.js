import mongoose from 'mongoose';
import Tag, { normalizeTagName } from '../models/Tag.js';
import Document from '../models/Document.js';
import SavedSearch from '../models/SavedSearch.js';
import ApiError from '../utils/ApiError.js';
import workspaceService from './workspaceService.js';

const isDuplicateKeyError = (err) => (
  err?.code === 11000 || String(err?.message || '').includes('E11000')
);

class TagService {
  async _resolveWorkspaceContext(userId, options = {}) {
    if (options.workspaceContext) {
      return options.workspaceContext;
    }
    return await workspaceService.resolvePersonalWorkspaceContext(userId, options.workspaceId ?? null);
  }

  async listTags(userId, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const tags = await Tag.find({
      workspace: workspaceContext.workspaceId,
      createdBy: userId,
    })
      .sort({ name: 1 })
      .lean();

    const docScopeFilter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext, {
      tags: { $exists: true, $ne: [] },
    });
    const countsAgg = await Document.aggregate([
      { $match: docScopeFilter },
      { $unwind: '$tags' },
      { $group: { _id: '$tags', count: { $sum: 1 } } },
    ]);
    const countByTag = new Map(countsAgg.map((r) => [String(r._id), r.count]));

    return tags.map((tag) => ({
      ...tag,
      documentCount: countByTag.get(String(tag._id)) || 0,
    }));
  }

  async createTag(userId, data = {}, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const name = String(data.name || '').trim();
    const normalizedName = normalizeTagName(name);
    if (!normalizedName) {
      throw new ApiError(400, 'Tag name is required', 'VALIDATION_ERROR');
    }

    try {
      const created = await Tag.create({
        workspace: workspaceContext.workspaceId,
        createdBy: userId,
        name,
        normalizedName,
        color: data.color || 'slate',
      });
      return { ...created.toObject(), documentCount: 0 };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new ApiError(409, 'A tag with this name already exists in this workspace', 'DUPLICATE_TAG');
      }
      throw err;
    }
  }

  async updateTag(tagId, userId, updates = {}, options = {}) {
    if (!mongoose.Types.ObjectId.isValid(tagId)) {
      throw new ApiError(400, 'Invalid tag ID', 'VALIDATION_ERROR');
    }
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const tag = await Tag.findOne({
      _id: tagId,
      workspace: workspaceContext.workspaceId,
      createdBy: userId,
    });
    if (!tag) {
      throw new ApiError(404, 'Tag not found', 'TAG_NOT_FOUND');
    }

    if (updates.name !== undefined) {
      const cleanName = String(updates.name || '').trim();
      const norm = normalizeTagName(cleanName);
      if (!norm) {
        throw new ApiError(400, 'Tag name cannot be empty', 'VALIDATION_ERROR');
      }
      tag.name = cleanName;
      tag.normalizedName = norm;
    }
    if (updates.color !== undefined) {
      tag.color = updates.color;
    }

    try {
      await tag.save();
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new ApiError(409, 'A tag with this name already exists in this workspace', 'DUPLICATE_TAG');
      }
      throw err;
    }

    const docScopeFilter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext, {
      tags: tag._id,
    });
    const documentCount = await Document.countDocuments(docScopeFilter);
    return { ...tag.toObject(), documentCount };
  }

  async deleteTag(tagId, userId, options = {}) {
    if (!mongoose.Types.ObjectId.isValid(tagId)) {
      throw new ApiError(400, 'Invalid tag ID', 'VALIDATION_ERROR');
    }
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const tag = await Tag.findOne({
      _id: tagId,
      workspace: workspaceContext.workspaceId,
      createdBy: userId,
    });
    if (!tag) {
      throw new ApiError(404, 'Tag not found', 'TAG_NOT_FOUND');
    }

    const docScopeFilter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext, {
      tags: tag._id,
    });
    const pullRes = await Document.updateMany(docScopeFilter, { $pull: { tags: tag._id } });
    await SavedSearch.updateMany(
      { workspace: workspaceContext.workspaceId, 'filters.tagIds': tag._id },
      { $pull: { 'filters.tagIds': tag._id } }
    ).catch(() => {});
    await Tag.deleteOne({ _id: tag._id });

    return {
      deleted: true,
      tagId: String(tag._id),
      detachedDocumentsCount: Number(pullRes?.modifiedCount || 0),
    };
  }
}

export default new TagService();
