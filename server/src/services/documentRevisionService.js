import crypto from 'crypto';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import Document from '../models/Document.js';
import DocumentRevision from '../models/DocumentRevision.js';
import PdfAnnotation from '../models/PdfAnnotation.js';
import Collection from '../models/Collection.js';
import config from '../config/index.js';
import ApiError from '../utils/ApiError.js';
import aiServiceClient from './aiServiceClient.js';
import documentService from './documentService.js';
import storageService from './storageService.js';
import workspaceService from './workspaceService.js';

export const EDITABLE_FILE_TYPES = new Set(['docx', 'md', 'txt', 'csv', 'xlsx', 'pdf']);
export const CREATABLE_FILE_TYPES = new Set(['docx', 'md', 'txt', 'csv', 'xlsx']);

const EXPORT_TARGETS_BY_SOURCE = {
  docx: new Set(['docx', 'pdf']),
  md: new Set(['md', 'txt', 'pdf']),
  txt: new Set(['txt', 'md', 'pdf']),
  csv: new Set(['csv', 'xlsx', 'pdf']),
  xlsx: new Set(['xlsx', 'csv', 'pdf']),
  pdf: new Set(['pdf']),
};

const MIME_BY_FORMAT = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
};

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

const sanitizeFilenameBase = (rawName, fallback = 'document') => {
  const base = path.basename(String(rawName || '').trim())
    .replace(/\.[^.]+$/, '')
    .replace(/[^\w.\- ]+/g, '_')
    .trim();
  return base || fallback;
};

const ensureExtension = (title, fileType) => {
  const base = sanitizeFilenameBase(title, 'Untitled Document');
  return `${base}.${fileType}`;
};

const buildStoragePointerFromDoc = (doc) => ({
  storage_provider: doc.storageProvider === 's3' ? 's3' : 'local',
  file_path: doc.filePath || null,
  storage_key: doc.storageKey || null,
  storage_bucket: doc.storageBucket || null,
});

const serializeRevisionSummary = (rev) => ({
  _id: rev._id,
  documentId: rev.documentId,
  revisionNumber: rev.revisionNumber,
  fileType: rev.fileType,
  mimeType: rev.mimeType,
  fileSize: rev.fileSize,
  changeSummary: rev.changeSummary || '',
  source: rev.source,
  restoredFromRevision: rev.restoredFromRevision ?? null,
  indexingStatus: rev.indexingStatus || 'indexed',
  indexingError: rev.indexingError || null,
  indexedAt: rev.indexedAt || null,
  createdBy: rev.createdBy,
  createdAt: rev.createdAt,
});

class DocumentRevisionService {
  _deps(options = {}) {
    return {
      docService: options.documentService || documentService,
      aiClient: options.aiClient || aiServiceClient,
      storage: options.storageService || storageService,
      wsService: options.workspaceService || workspaceService,
      DocumentModel: options.DocumentModel || Document,
      RevisionModel: options.RevisionModel || DocumentRevision,
      AnnotationModel: options.AnnotationModel || PdfAnnotation,
      CollectionModel: options.CollectionModel || Collection,
    };
  }

  /**
   * Ensures Revision 1 exists for legacy/uploaded documents and snapshots `doc.originalFile`
   * so original uploaded bytes stay permanently preserved when edits create new revisions.
   */
  async ensureInitialRevisionSnapshot(doc, actorUserId, options = {}) {
    const { DocumentModel, RevisionModel } = this._deps(options);
    const existingRev1 = await RevisionModel.findOne({ documentId: doc._id, revisionNumber: 1 });

    if (!doc.isStudioCreated && !doc.originalFile?.storedFilename && (doc.filePath || doc.storageKey || doc.storedFilename)) {
      await DocumentModel.updateOne(
        { _id: doc._id, 'originalFile.storedFilename': null },
        {
          $set: {
            originalFile: {
              storageProvider: doc.storageProvider || 'local',
              storageKey: doc.storageKey || null,
              storageBucket: doc.storageBucket || null,
              filePath: doc.filePath || null,
              storedFilename: doc.storedFilename,
              fileSize: doc.fileSize ?? 0,
              contentHash: doc.contentHash || null,
              mimeType: doc.mimeType || MIME_BY_FORMAT[doc.fileType] || 'application/octet-stream',
              fileType: doc.fileType,
            },
          },
        }
      ).catch(() => {});
    }

    if (existingRev1) {
      if (!doc.activeRevisionId) {
        await DocumentModel.updateOne(
          { _id: doc._id, activeRevisionId: null },
          { $set: { activeRevisionId: existingRev1._id, currentRevisionNumber: doc.currentRevisionNumber || 1 } }
        ).catch(() => {});
      }
      return existingRev1;
    }

    const indexingStatus =
      doc.status === 'processed' || doc.status === 'completed'
        ? 'indexed'
        : doc.status === 'failed'
        ? 'failed'
        : 'pending';

    let rev1;
    try {
      rev1 = await RevisionModel.create({
        documentId: doc._id,
        workspace: doc.workspace,
        createdBy: doc.owner?._id || doc.owner || actorUserId,
        revisionNumber: 1,
        fileType: doc.fileType,
        mimeType: doc.mimeType || MIME_BY_FORMAT[doc.fileType] || 'application/octet-stream',
        storageProvider: doc.storageProvider || 'local',
        storageKey: doc.storageKey || null,
        storageBucket: doc.storageBucket || null,
        filePath: doc.filePath || null,
        storedFilename: doc.storedFilename,
        fileSize: doc.fileSize ?? 0,
        contentHash: doc.contentHash || null,
        extractedText: doc.extractedText || null,
        metadata: doc.metadata || {},
        changeSummary: doc.isStudioCreated ? 'Initial document created' : 'Original uploaded document',
        source: doc.isStudioCreated ? 'create' : 'upload',
        indexingStatus,
        indexingError: doc.processingError || null,
        indexedAt: doc.processedAt || null,
      });
    } catch (err) {
      if (err?.code === 11000) {
        rev1 = await RevisionModel.findOne({ documentId: doc._id, revisionNumber: 1 });
      } else {
        throw err;
      }
    }

    await DocumentModel.updateOne(
      { _id: doc._id, activeRevisionId: null },
      { $set: { activeRevisionId: rev1._id, currentRevisionNumber: doc.currentRevisionNumber || 1 } }
    ).catch(() => {});

    return rev1;
  }

  async createBlankDocument(userId, role, payload = {}, options = {}) {
    const {
      aiClient,
      storage,
      wsService,
      DocumentModel,
      RevisionModel,
      CollectionModel,
    } = this._deps(options);

    const fileType = String(payload.fileType || '').trim().toLowerCase();
    if (!CREATABLE_FILE_TYPES.has(fileType)) {
      throw new ApiError(400, `Unsupported creation format "${fileType}"`, 'UNSUPPORTED_STUDIO_FORMAT');
    }

    const title = String(payload.title || '').trim() || 'Untitled Document';
    const workspaceContext = options.workspaceContext || await wsService.resolvePersonalWorkspaceContext(userId, options.workspaceId || null);

    let folderRef = null;
    if (payload.folderId) {
      const folderDoc = await CollectionModel.findOne({
        _id: payload.folderId,
        workspace: workspaceContext.workspaceId,
      }).select('_id');
      if (!folderDoc) {
        throw new ApiError(404, 'Selected folder not found in active workspace', 'COLLECTION_NOT_FOUND');
      }
      folderRef = folderDoc._id;
    }

    const defaultHtml = payload.htmlContent ?? `<h1>${title.replace(/[<>&"]/g, '')}</h1><p></p>`;
    const defaultMd = payload.markdownContent ?? `# ${title}\n\n`;
    const defaultTxt = payload.textContent ?? `${title}\n\n`;
    const defaultCsv = payload.csvData ?? { rows: [['Column 1', 'Column 2', 'Column 3'], ['', '', '']], delimiter: ',' };
    const defaultXlsx = payload.xlsxData ?? { sheets: [{ name: 'Sheet1', rows: [['Column 1', 'Column 2', 'Column 3'], ['', '', '']] }] };

    const built = await aiClient.buildStudioDocument({
      target_format: fileType,
      source_format: fileType,
      title,
      ...(fileType === 'docx' ? { html_content: defaultHtml } : {}),
      ...(fileType === 'md' ? { markdown_content: defaultMd } : {}),
      ...(fileType === 'txt' ? { text_content: defaultTxt } : {}),
      ...(fileType === 'csv' ? { csv_data: defaultCsv } : {}),
      ...(fileType === 'xlsx' ? { xlsx_data: defaultXlsx } : {}),
    });

    if (!built?.success || !built?.content_base64) {
      throw new ApiError(502, 'Failed to generate initial studio document', 'STUDIO_BUILD_FAILED');
    }

    const buffer = Buffer.from(built.content_base64, 'base64');
    if (buffer.length > config.upload.maxFileSize) {
      throw new ApiError(400, 'Generated document exceeds maximum allowed file size', 'FILE_TOO_LARGE');
    }

    const storedFilename = `${uuidv4()}.${fileType}`;
    const originalFilename = ensureExtension(title, fileType);
    const mimeType = built.mime_type || MIME_BY_FORMAT[fileType];
    const stored = await storage.storeBuffer({
      buffer,
      storedFilename,
      mimeType,
      ownerId: userId,
    });

    const revHash = sha256(buffer);
    let doc = null;
    try {
      doc = await DocumentModel.create({
        owner: userId,
        workspace: workspaceContext.workspaceId,
        originalFilename,
        storedFilename,
        filePath: stored.filePath,
        storageProvider: stored.storageProvider,
        storageKey: stored.storageKey,
        storageBucket: stored.storageBucket,
        mimeType,
        fileType,
        fileSize: stored.fileSize,
        contentHash: null, // Studio documents avoid deduplication index collisions across empty templates
        title,
        description: String(payload.description || '').trim(),
        folder: folderRef,
        status: 'uploaded',
        aiStatus: 'pending',
        processingStage: 'queued',
        extractedText: built.extracted_text || '',
        pageCount: built.page_count || 1,
        currentRevisionNumber: 1,
        isStudioCreated: true,
        revisionIndexingStatus: 'pending',
      });

      const rev1 = await RevisionModel.create({
        documentId: doc._id,
        workspace: workspaceContext.workspaceId,
        createdBy: userId,
        revisionNumber: 1,
        fileType,
        mimeType,
        storageProvider: stored.storageProvider,
        storageKey: stored.storageKey,
        storageBucket: stored.storageBucket,
        filePath: stored.filePath,
        storedFilename,
        fileSize: stored.fileSize,
        contentHash: revHash,
        extractedText: built.extracted_text || '',
        changeSummary: 'Initial document created',
        source: 'create',
        indexingStatus: 'pending',
      });

      doc.activeRevisionId = rev1._id;
      await doc.save();

      return { doc, revision: serializeRevisionSummary(rev1) };
    } catch (err) {
      await storage.deleteDocumentFile({
        _id: doc?._id,
        storageProvider: stored.storageProvider,
        storageKey: stored.storageKey,
        storageBucket: stored.storageBucket,
        filePath: stored.filePath,
        storedFilename,
      }).catch(() => {});
      if (doc?._id) {
        await RevisionModel.deleteMany({ documentId: doc._id }).catch(() => {});
        await DocumentModel.deleteOne({ _id: doc._id }).catch(() => {});
      }
      throw err;
    }
  }

  async openForEditing(documentId, userId, role, options = {}) {
    const { docService, aiClient, RevisionModel, AnnotationModel } = this._deps(options);
    const doc = await docService.getDocumentById(documentId, userId, role, options);
    const fileType = String(doc.fileType || '').toLowerCase();

    if (!EDITABLE_FILE_TYPES.has(fileType)) {
      throw new ApiError(
        400,
        `Format "${fileType}" is view-only and does not support Studio editing`,
        'FORMAT_NOT_EDITABLE'
      );
    }

    await this.ensureInitialRevisionSnapshot(doc, userId, options);
    const freshDoc = await docService.getDocumentById(documentId, userId, role, options);

    const inspected = await aiClient.inspectStudioDocument({
      file_type: fileType,
      ...buildStoragePointerFromDoc(freshDoc),
    });

    const revisions = await RevisionModel.find({ documentId: freshDoc._id })
      .sort({ revisionNumber: -1 })
      .limit(50)
      .lean();

    const annotations = fileType === 'pdf'
      ? await AnnotationModel.find({ documentId: freshDoc._id })
          .sort({ pageNumber: 1, createdAt: 1 })
          .lean()
      : [];

    const allowedExports = Array.from(EXPORT_TARGETS_BY_SOURCE[fileType] || [fileType]);

    return {
      document: freshDoc,
      editorType: inspected.editorType,
      content: inspected,
      warnings: Array.isArray(inspected.warnings) ? inspected.warnings : [],
      hasUnsupportedElements: Boolean(inspected.hasUnsupportedElements),
      currentRevisionNumber: freshDoc.currentRevisionNumber || 1,
      activeRevisionId: freshDoc.activeRevisionId || null,
      revisionIndexingStatus: freshDoc.revisionIndexingStatus || (freshDoc.status === 'processed' ? 'indexed' : freshDoc.status),
      revisionIndexingError: freshDoc.revisionIndexingError || null,
      revisions: revisions.map(serializeRevisionSummary),
      annotations,
      allowedExports,
    };
  }

  async saveRevision(documentId, userId, role, payload = {}, options = {}) {
    const {
      docService,
      aiClient,
      storage,
      DocumentModel,
      RevisionModel,
    } = this._deps(options);

    const doc = await docService.getDocumentById(documentId, userId, role, options);
    const fileType = String(doc.fileType || '').toLowerCase();
    if (!CREATABLE_FILE_TYPES.has(fileType)) {
      throw new ApiError(
        400,
        fileType === 'pdf'
          ? 'PDF base text cannot be overwritten directly; use PDF annotations instead'
          : `Format "${fileType}" cannot be edited in Studio`,
        'FORMAT_NOT_EDITABLE'
      );
    }

    if (payload.truncated === true && !payload.confirmTruncatedSave) {
      throw new ApiError(
        400,
        'Spreadsheet/CSV preview was truncated at row/column limits. Saving is blocked to prevent data loss.',
        'TRUNCATED_EDIT_BLOCKED'
      );
    }

    await this.ensureInitialRevisionSnapshot(doc, userId, options);
    const latestDoc = await DocumentModel.findById(doc._id);
    const currentRev = latestDoc.currentRevisionNumber || 1;

    if (payload.expectedRevisionNumber !== undefined && payload.expectedRevisionNumber !== null) {
      const expected = Number(payload.expectedRevisionNumber);
      if (expected !== currentRev) {
        throw new ApiError(
          409,
          `Revision conflict: document is now at revision v${currentRev} (your editor loaded v${expected}). Review or reload before saving.`,
          'REVISION_CONFLICT',
          true,
          '',
          {
            expectedRevisionNumber: expected,
            currentRevisionNumber: currentRev,
            updatedAt: latestDoc.updatedAt,
          }
        );
      }
    }

    const nextTitle = payload.title !== undefined && String(payload.title).trim()
      ? String(payload.title).trim()
      : (latestDoc.title || latestDoc.originalFilename);

    const built = await aiClient.buildStudioDocument({
      target_format: fileType,
      source_format: fileType,
      title: nextTitle,
      html_content: payload.htmlContent,
      markdown_content: payload.markdownContent,
      text_content: payload.textContent,
      csv_data: payload.csvData,
      xlsx_data: payload.xlsxData,
      ...(fileType === 'xlsx' ? { preserve_source: buildStoragePointerFromDoc(latestDoc) } : {}),
    });

    if (!built?.success || !built?.content_base64) {
      throw new ApiError(502, 'Failed to build updated document revision', 'STUDIO_BUILD_FAILED');
    }

    const buffer = Buffer.from(built.content_base64, 'base64');
    if (buffer.length > config.upload.maxFileSize) {
      throw new ApiError(400, 'Saved document exceeds maximum allowed file size', 'FILE_TOO_LARGE');
    }

    const nextRevNumber = currentRev + 1;
    const storedFilename = `${uuidv4()}.${fileType}`;
    const mimeType = built.mime_type || MIME_BY_FORMAT[fileType];
    const stored = await storage.storeBuffer({
      buffer,
      storedFilename,
      mimeType,
      ownerId: (latestDoc.owner._id || latestDoc.owner).toString(),
    });

    const revHash = sha256(buffer);
    let createdRev = null;
    try {
      createdRev = await RevisionModel.create({
        documentId: latestDoc._id,
        workspace: latestDoc.workspace,
        createdBy: userId,
        revisionNumber: nextRevNumber,
        fileType,
        mimeType,
        storageProvider: stored.storageProvider,
        storageKey: stored.storageKey,
        storageBucket: stored.storageBucket,
        filePath: stored.filePath,
        storedFilename,
        fileSize: stored.fileSize,
        contentHash: revHash,
        extractedText: built.extracted_text || '',
        changeSummary: String(payload.changeSummary || '').trim() || (payload.isAutosave ? `Autosaved v${nextRevNumber}` : `Edited v${nextRevNumber}`),
        source: 'edit',
        indexingStatus: 'pending',
      });

      const updatedDoc = await DocumentModel.findOneAndUpdate(
        { _id: latestDoc._id, currentRevisionNumber: currentRev },
        {
          $set: {
            title: nextTitle,
            storedFilename,
            filePath: stored.filePath,
            storageProvider: stored.storageProvider,
            storageKey: stored.storageKey,
            storageBucket: stored.storageBucket,
            mimeType,
            fileSize: stored.fileSize,
            extractedText: built.extracted_text || '',
            pageCount: built.page_count || latestDoc.pageCount || 1,
            currentRevisionNumber: nextRevNumber,
            activeRevisionId: createdRev._id,
            revisionIndexingStatus: 'pending',
            revisionIndexingError: null,
            aiStatus: 'pending',
            processingStage: 'queued',
            summary: {
              text: null,
              keyPoints: [],
              generatedAt: null,
              model: null,
              provider: null,
              maxLength: null,
            },
          },
        },
        { new: true }
      );

      if (!updatedDoc) {
        await RevisionModel.deleteOne({ _id: createdRev._id }).catch(() => {});
        await storage.deleteDocumentFile({
          _id: latestDoc._id,
          storageProvider: stored.storageProvider,
          storageKey: stored.storageKey,
          storageBucket: stored.storageBucket,
          filePath: stored.filePath,
          storedFilename,
        }).catch(() => {});
        const latestAfterRace = await DocumentModel.findById(latestDoc._id).select('currentRevisionNumber updatedAt').lean();
        throw new ApiError(
          409,
          `Concurrent save detected; document is now at v${latestAfterRace?.currentRevisionNumber || nextRevNumber}`,
          'REVISION_CONFLICT',
          true,
          '',
          {
            expectedRevisionNumber: currentRev,
            currentRevisionNumber: latestAfterRace?.currentRevisionNumber || nextRevNumber,
            updatedAt: latestAfterRace?.updatedAt || null,
          }
        );
      }

      return {
        document: updatedDoc,
        revision: serializeRevisionSummary(createdRev),
        warnings: Array.isArray(built.warnings) ? built.warnings : [],
      };
    } catch (err) {
      if (err?.errorCode === 'REVISION_CONFLICT' || err?.code === 'REVISION_CONFLICT') throw err;
      if (createdRev?._id) {
        await RevisionModel.deleteOne({ _id: createdRev._id }).catch(() => {});
      }
      await storage.deleteDocumentFile({
        _id: latestDoc._id,
        storageProvider: stored.storageProvider,
        storageKey: stored.storageKey,
        storageBucket: stored.storageBucket,
        filePath: stored.filePath,
        storedFilename,
      }).catch(() => {});
      if (err?.code === 11000) {
        throw new ApiError(409, 'Concurrent revision save detected; please retry', 'REVISION_CONFLICT');
      }
      throw err;
    }
  }

  async listRevisions(documentId, userId, role, options = {}) {
    const { docService, RevisionModel } = this._deps(options);
    const doc = await docService.getDocumentById(documentId, userId, role, options);
    await this.ensureInitialRevisionSnapshot(doc, userId, options);
    const revisions = await RevisionModel.find({ documentId: doc._id })
      .sort({ revisionNumber: -1 })
      .lean();
    return {
      documentId: doc._id,
      currentRevisionNumber: doc.currentRevisionNumber || 1,
      revisions: revisions.map(serializeRevisionSummary),
    };
  }

  async getRevision(documentId, revisionNumber, userId, role, options = {}) {
    const { docService, RevisionModel } = this._deps(options);
    const doc = await docService.getDocumentById(documentId, userId, role, options);
    await this.ensureInitialRevisionSnapshot(doc, userId, options);
    const revNum = Number(revisionNumber);
    const rev = await RevisionModel.findOne({ documentId: doc._id, revisionNumber: revNum }).lean();
    if (!rev) {
      throw new ApiError(404, `Revision v${revNum} not found`, 'REVISION_NOT_FOUND');
    }
    return serializeRevisionSummary(rev);
  }

  async restoreRevision(documentId, targetRevisionNumber, userId, role, payload = {}, options = {}) {
    const {
      docService,
      storage,
      DocumentModel,
      RevisionModel,
    } = this._deps(options);

    const doc = await docService.getDocumentById(documentId, userId, role, options);
    await this.ensureInitialRevisionSnapshot(doc, userId, options);
    const latestDoc = await DocumentModel.findById(doc._id);
    const currentRev = latestDoc.currentRevisionNumber || 1;

    if (payload.expectedRevisionNumber !== undefined && payload.expectedRevisionNumber !== null) {
      const expected = Number(payload.expectedRevisionNumber);
      if (expected !== currentRev) {
        throw new ApiError(
          409,
          `Revision conflict: document is now at revision v${currentRev}`,
          'REVISION_CONFLICT',
          true,
          '',
          {
            expectedRevisionNumber: expected,
            currentRevisionNumber: currentRev,
            updatedAt: latestDoc.updatedAt,
          }
        );
      }
    }

    const revNum = Number(targetRevisionNumber);
    const targetRev = await RevisionModel.findOne({ documentId: latestDoc._id, revisionNumber: revNum });
    if (!targetRev) {
      throw new ApiError(404, `Revision v${revNum} not found`, 'REVISION_NOT_FOUND');
    }

    const streamRes = await storage.getDocumentStream({
      _id: latestDoc._id,
      storageProvider: targetRev.storageProvider,
      storageKey: targetRev.storageKey,
      storageBucket: targetRev.storageBucket,
      filePath: targetRev.filePath,
      storedFilename: targetRev.storedFilename,
      fileSize: targetRev.fileSize,
      mimeType: targetRev.mimeType,
    });
    const chunks = [];
    for await (const chunk of streamRes.stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const buffer = Buffer.concat(chunks);

    const nextRevNumber = currentRev + 1;
    const storedFilename = `${uuidv4()}.${targetRev.fileType}`;
    const stored = await storage.storeBuffer({
      buffer,
      storedFilename,
      mimeType: targetRev.mimeType || MIME_BY_FORMAT[targetRev.fileType],
      ownerId: (latestDoc.owner._id || latestDoc.owner).toString(),
    });

    let createdRev = null;
    try {
      createdRev = await RevisionModel.create({
        documentId: latestDoc._id,
        workspace: latestDoc.workspace,
        createdBy: userId,
        revisionNumber: nextRevNumber,
        fileType: targetRev.fileType,
        mimeType: targetRev.mimeType,
        storageProvider: stored.storageProvider,
        storageKey: stored.storageKey,
        storageBucket: stored.storageBucket,
        filePath: stored.filePath,
        storedFilename,
        fileSize: stored.fileSize,
        contentHash: sha256(buffer),
        extractedText: targetRev.extractedText || '',
        changeSummary: String(payload.changeSummary || '').trim() || `Restored from v${revNum}`,
        source: 'restore',
        restoredFromRevision: revNum,
        indexingStatus: 'pending',
      });

      const updatedDoc = await DocumentModel.findOneAndUpdate(
        { _id: latestDoc._id, currentRevisionNumber: currentRev },
        {
          $set: {
            storedFilename,
            filePath: stored.filePath,
            storageProvider: stored.storageProvider,
            storageKey: stored.storageKey,
            storageBucket: stored.storageBucket,
            mimeType: targetRev.mimeType,
            fileSize: stored.fileSize,
            extractedText: targetRev.extractedText || '',
            currentRevisionNumber: nextRevNumber,
            activeRevisionId: createdRev._id,
            revisionIndexingStatus: 'pending',
            revisionIndexingError: null,
            aiStatus: 'pending',
            processingStage: 'queued',
            summary: {
              text: null,
              keyPoints: [],
              generatedAt: null,
              model: null,
              provider: null,
              maxLength: null,
            },
          },
        },
        { new: true }
      );

      if (!updatedDoc) {
        await RevisionModel.deleteOne({ _id: createdRev._id }).catch(() => {});
        await storage.deleteDocumentFile({
          _id: latestDoc._id,
          storageProvider: stored.storageProvider,
          storageKey: stored.storageKey,
          storageBucket: stored.storageBucket,
          filePath: stored.filePath,
          storedFilename,
        }).catch(() => {});
        const latestAfterRace = await DocumentModel.findById(latestDoc._id).select('currentRevisionNumber updatedAt').lean();
        throw new ApiError(
          409,
          `Concurrent revision restore conflict; document is now at v${latestAfterRace?.currentRevisionNumber || nextRevNumber}`,
          'REVISION_CONFLICT',
          true,
          '',
          {
            expectedRevisionNumber: currentRev,
            currentRevisionNumber: latestAfterRace?.currentRevisionNumber || nextRevNumber,
            updatedAt: latestAfterRace?.updatedAt || null,
          }
        );
      }

      return {
        document: updatedDoc,
        revision: serializeRevisionSummary(createdRev),
      };
    } catch (err) {
      if (err?.errorCode === 'REVISION_CONFLICT' || err?.code === 'REVISION_CONFLICT') throw err;
      if (createdRev?._id) {
        await RevisionModel.deleteOne({ _id: createdRev._id }).catch(() => {});
      }
      await storage.deleteDocumentFile({
        _id: latestDoc._id,
        storageProvider: stored.storageProvider,
        storageKey: stored.storageKey,
        storageBucket: stored.storageBucket,
        filePath: stored.filePath,
        storedFilename,
      }).catch(() => {});
      throw err;
    }
  }

  async prepareRevisionRetryIndex(documentId, revisionNumber, userId, role, options = {}) {
    const { docService, DocumentModel, RevisionModel } = this._deps(options);
    const doc = await docService.getDocumentById(documentId, userId, role, options);
    const activeRevNum = doc.currentRevisionNumber || 1;
    const requestedRevNum = Number(revisionNumber || activeRevNum);
    if (requestedRevNum !== activeRevNum) {
      throw new ApiError(
        400,
        `Only the active revision (v${activeRevNum}) can be re-indexed`,
        'NOT_ACTIVE_REVISION'
      );
    }

    const rev = await this.ensureInitialRevisionSnapshot(doc, userId, options);
    const targetRev = requestedRevNum === 1 ? rev : await RevisionModel.findOne({ documentId: doc._id, revisionNumber: requestedRevNum });
    if (!targetRev) {
      throw new ApiError(404, `Revision v${requestedRevNum} not found`, 'REVISION_NOT_FOUND');
    }

    await RevisionModel.updateOne(
      { _id: targetRev._id },
      { $set: { indexingStatus: 'pending', indexingError: null } }
    );
    await DocumentModel.updateOne(
      { _id: doc._id },
      { $set: { revisionIndexingStatus: 'pending', revisionIndexingError: null, processingStage: 'queued' } }
    );

    return { document: doc, revision: targetRev };
  }

  async exportDocument(documentId, targetFormat, userId, role, { includeAnnotations = true } = {}, options = {}) {
    const { docService, aiClient, storage, AnnotationModel } = this._deps(options);
    const doc = await docService.getDocumentById(documentId, userId, role, options);
    const sourceFormat = String(doc.fileType || '').toLowerCase();
    const fmt = String(targetFormat || sourceFormat).toLowerCase();

    const allowed = EXPORT_TARGETS_BY_SOURCE[sourceFormat];
    if (!allowed || !allowed.has(fmt)) {
      throw new ApiError(
        400,
        `Export from "${sourceFormat}" to "${fmt}" is not supported`,
        'UNSUPPORTED_EXPORT_FORMAT'
      );
    }

    const downloadFilename = ensureExtension(doc.title || doc.originalFilename, fmt);

    // Direct stream when exporting same format (unless PDF annotations are embedded)
    if (fmt === sourceFormat && !(sourceFormat === 'pdf' && includeAnnotations)) {
      const streamData = await storage.getDocumentStream(doc);
      return {
        mode: 'stream',
        filename: downloadFilename,
        mimeType: MIME_BY_FORMAT[fmt] || streamData.contentType,
        ...streamData,
      };
    }

    if (sourceFormat === 'pdf' && fmt === 'pdf' && includeAnnotations) {
      const annotations = await AnnotationModel.find({ documentId: doc._id }).sort({ pageNumber: 1, createdAt: 1 }).lean();
      if (annotations.length === 0) {
        const streamData = await storage.getDocumentStream(doc);
        return {
          mode: 'stream',
          filename: downloadFilename,
          mimeType: MIME_BY_FORMAT.pdf,
          ...streamData,
        };
      }
      const builtAnnotated = await aiClient.buildStudioDocument({
        target_format: 'pdf',
        source_format: 'pdf',
        title: doc.title || doc.originalFilename,
        preserve_source: buildStoragePointerFromDoc(doc),
        annotations: annotations.map((a) => ({
          pageNumber: a.pageNumber,
          type: a.type,
          color: a.color,
          coordinates: a.coordinates,
          selectedText: a.selectedText,
          comment: a.comment,
          authorName: a.authorName,
        })),
      });
      if (!builtAnnotated?.success || !builtAnnotated?.content_base64) {
        throw new ApiError(502, 'Failed to export annotated PDF', 'EXPORT_FAILED');
      }
      return {
        mode: 'buffer',
        filename: downloadFilename,
        mimeType: MIME_BY_FORMAT.pdf,
        buffer: Buffer.from(builtAnnotated.content_base64, 'base64'),
      };
    }

    // Cross-format conversion from latest saved revision
    const inspected = await aiClient.inspectStudioDocument({
      file_type: sourceFormat,
      ...buildStoragePointerFromDoc(doc),
      max_csv_rows: 2000,
      max_xlsx_rows: 2000,
      max_xlsx_cols: 100,
    });

    const built = await aiClient.buildStudioDocument({
      target_format: fmt,
      source_format: sourceFormat,
      title: doc.title || doc.originalFilename,
      html_content: inspected.html || null,
      markdown_content: inspected.markdown || null,
      text_content: inspected.text || inspected.plainText || null,
      csv_data: inspected.editorType === 'csv' ? { rows: inspected.rows, delimiter: inspected.delimiter } : null,
      xlsx_data: inspected.editorType === 'xlsx' ? { sheets: inspected.sheets, activeSheetIndex: 0 } : null,
    });

    if (!built?.success || !built?.content_base64) {
      throw new ApiError(502, 'Failed to convert document for export', 'EXPORT_FAILED');
    }

    return {
      mode: 'buffer',
      filename: downloadFilename,
      mimeType: built.mime_type || MIME_BY_FORMAT[fmt],
      buffer: Buffer.from(built.content_base64, 'base64'),
      warnings: built.warnings || [],
    };
  }
}

export default new DocumentRevisionService();
