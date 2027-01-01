import mongoose from 'mongoose';
import Collection, { normalizeCollectionName } from '../models/Collection.js';
import Document from '../models/Document.js';
import SavedSearch from '../models/SavedSearch.js';
import ApiError from '../utils/ApiError.js';
import workspaceService from './workspaceService.js';

const isDuplicateKeyError = (err) => (
  err?.code === 11000 || String(err?.message || '').includes('E11000')
);

class CollectionService {
  async _resolveWorkspaceContext(userId, options = {}) {
    if (options.workspaceContext) {
      return options.workspaceContext;
    }
    return await workspaceService.resolvePersonalWorkspaceContext(userId, options.workspaceId ?? null);
  }

  async listCollections(userId, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const collections = await Collection.find({
      workspace: workspaceContext.workspaceId,
      createdBy: userId,
    })
      .sort({ name: 1 })
      .lean();

    const docScopeFilter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext);
    const countsAgg = await Document.aggregate([
      { $match: docScopeFilter },
      {
        $group: {
          _id: { $ifNull: ['$folder', null] },
          count: { $sum: 1 },
        },
      },
    ]);

    const countByFolder = new Map();
    let unfiledCount = 0;
    for (const row of countsAgg) {
      if (row._id === null) {
        unfiledCount = row.count;
      } else {
        countByFolder.set(String(row._id), row.count);
      }
    }

    return {
      collections: collections.map((col) => ({
        ...col,
        documentCount: countByFolder.get(String(col._id)) || 0,
      })),
      unfiledCount,
    };
  }

  async createCollection(userId, data = {}, options = {}) {
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const name = String(data.name || '').trim();
    const normalizedName = normalizeCollectionName(name);
    if (!normalizedName) {
      throw new ApiError(400, 'Folder name is required', 'VALIDATION_ERROR');
    }

    try {
      const created = await Collection.create({
        workspace: workspaceContext.workspaceId,
        createdBy: userId,
        name,
        normalizedName,
        description: String(data.description || '').trim(),
        color: data.color || 'blue',
      });
      return { ...created.toObject(), documentCount: 0 };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new ApiError(409, 'A folder with this name already exists in this workspace', 'DUPLICATE_FOLDER');
      }
      throw err;
    }
  }

  async updateCollection(collectionId, userId, updates = {}, options = {}) {
    if (!mongoose.Types.ObjectId.isValid(collectionId)) {
      throw new ApiError(400, 'Invalid folder ID', 'VALIDATION_ERROR');
    }
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const collection = await Collection.findOne({
      _id: collectionId,
      workspace: workspaceContext.workspaceId,
      createdBy: userId,
    });
    if (!collection) {
      throw new ApiError(404, 'Folder not found', 'FOLDER_NOT_FOUND');
    }

    if (updates.name !== undefined) {
      const cleanName = String(updates.name || '').trim();
      const norm = normalizeCollectionName(cleanName);
      if (!norm) {
        throw new ApiError(400, 'Folder name cannot be empty', 'VALIDATION_ERROR');
      }
      collection.name = cleanName;
      collection.normalizedName = norm;
    }
    if (updates.description !== undefined) {
      collection.description = String(updates.description || '').trim();
    }
    if (updates.color !== undefined) {
      collection.color = updates.color;
    }

    try {
      await collection.save();
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new ApiError(409, 'A folder with this name already exists in this workspace', 'DUPLICATE_FOLDER');
      }
      throw err;
    }

    const docScopeFilter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext, {
      folder: collection._id,
    });
    const documentCount = await Document.countDocuments(docScopeFilter);
    return { ...collection.toObject(), documentCount };
  }

  async deleteCollection(collectionId, userId, options = {}) {
    if (!mongoose.Types.ObjectId.isValid(collectionId)) {
      throw new ApiError(400, 'Invalid folder ID', 'VALIDATION_ERROR');
    }
    const workspaceContext = await this._resolveWorkspaceContext(userId, options);
    const collection = await Collection.findOne({
      _id: collectionId,
      workspace: workspaceContext.workspaceId,
      createdBy: userId,
    });
    if (!collection) {
      throw new ApiError(404, 'Folder not found', 'FOLDER_NOT_FOUND');
    }

    // Safely unfile all documents referencing this folder before removing the folder itself.
    const docScopeFilter = workspaceService.buildDocumentScopeFilter(userId, workspaceContext, {
      folder: collection._id,
    });
    const unfileRes = await Document.updateMany(docScopeFilter, { $set: { folder: null } });
    await SavedSearch.updateMany(
      { workspace: workspaceContext.workspaceId, 'filters.folderId': collection._id },
      { $set: { 'filters.folderId': null } }
    ).catch(() => {});
    await Collection.deleteOne({ _id: collection._id });

    return {
      deleted: true,
      folderId: String(collection._id),
      unfiledDocumentsCount: Number(unfileRes?.modifiedCount || 0),
    };
  }
}

export default new CollectionService();
