import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import ChatSession from '../models/ChatSession.js';
import Document from '../models/Document.js';
import User from '../models/User.js';
import Workspace from '../models/Workspace.js';

export const printMigrateWorkspacesHelp = () => {
  console.log('Usage: npm run migrate:workspaces -- [--dry-run] [--batch-size N] [--user ID] [--skip-qdrant] [--retry-attempts N]');
};

export const parseWorkspaceMigrationArgs = (argv = []) => {
  const opts = {
    help: false,
    dryRun: false,
    batchSize: 50,
    userId: null,
    skipQdrant: false,
    retryAttempts: 3,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--skip-qdrant') {
      opts.skipQdrant = true;
    } else if (arg === '--batch-size' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 100) {
        throw new Error('--batch-size must be between 1 and 100');
      }
      opts.batchSize = parsed;
      i += 1;
    } else if (arg === '--retry-attempts' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 10) {
        throw new Error('--retry-attempts must be between 1 and 10');
      }
      opts.retryAttempts = parsed;
      i += 1;
    } else if (arg === '--user' && argv[i + 1]) {
      const rawUser = String(argv[i + 1]).trim();
      if (!mongoose.Types.ObjectId.isValid(rawUser)) {
        throw new Error('--user must be a valid 24-hex ObjectId');
      }
      opts.userId = rawUser;
      i += 1;
    }
  }

  return opts;
};

const isRetryableBackfillError = (err) => {
  const status = err?.response?.status;
  if (status === 400 || status === 401 || status === 403 || status === 409 || status === 422) {
    return false;
  }
  return isTransientHttpError(err) || status === 502 || status === 503 || status === 504;
};

export const runPersonalWorkspaceMigration = async (options = {}, deps = {}) => {
  const opts = {
    dryRun: Boolean(options.dryRun),
    batchSize: Math.max(1, Math.min(100, Number(options.batchSize) || 50)),
    userId: options.userId ? String(options.userId).trim() : null,
    skipQdrant: Boolean(options.skipQdrant),
    retryAttempts: Math.max(1, Math.min(10, Number(options.retryAttempts) || 3)),
  };

  const UserModel = deps.UserModel || User;
  const WorkspaceModel = deps.WorkspaceModel || Workspace;
  const DocumentModel = deps.DocumentModel || Document;
  const ChatSessionModel = deps.ChatSessionModel || ChatSession;
  const wsService = deps.workspaceService || (await import('../services/workspaceService.js')).default;
  const aiClient = deps.aiServiceClient || (await import('../services/aiServiceClient.js')).default;
  const { isTransientHttpError, withRetry } = await import('../utils/deletionHelpers.js');
  const isRetryableBackfillErr = (err) => {
    const status = err?.response?.status;
    if (status === 400 || status === 401 || status === 403 || status === 409 || status === 422) {
      return false;
    }
    return isTransientHttpError(err) || status === 502 || status === 503 || status === 504;
  };

  const summary = {
    dryRun: opts.dryRun,
    skipQdrant: opts.skipQdrant,
    usersInspected: 0,
    workspacesCreatedOrResolved: 0,
    documentsBackfilled: 0,
    chatSessionsBackfilled: 0,
    qdrantPointsUpdated: 0,
    qdrantPointsVerified: 0,
    workspacesVerifiedStrict: 0,
    remainingNullDocuments: 0,
    remainingNullChatSessions: 0,
    conflicts: [],
    errors: [],
    perUser: [],
    complete: false,
  };

  let lastUserId = null;
  const baseUserQuery = opts.userId
    ? { _id: new mongoose.Types.ObjectId(opts.userId) }
    : {};

  while (true) {
    const pageQuery = lastUserId
      ? { ...baseUserQuery, _id: { $gt: lastUserId } }
      : { ...baseUserQuery };

    const usersBatch = await UserModel.find(pageQuery)
      .sort({ _id: 1 })
      .limit(opts.batchSize)
      .select('_id email defaultWorkspace')
      .lean();

    if (!usersBatch.length) {
      break;
    }

    lastUserId = usersBatch[usersBatch.length - 1]._id;
    const batchRecords = [];
    const qdrantMappings = [];

    for (const u of usersBatch) {
      summary.usersInspected += 1;
      const userIdStr = String(u._id);
      const nullDocFilter = {
        owner: u._id,
        $or: [{ workspace: null }, { workspace: { $exists: false } }],
      };
      const nullSessionFilter = {
        user: u._id,
        $or: [{ workspace: null }, { workspace: { $exists: false } }],
      };

      let wsDoc = null;
      let docsUpdated = 0;
      let sessionsUpdated = 0;
      let remNullDocs = 0;
      let remNullSessions = 0;

      if (opts.dryRun) {
        wsDoc = await WorkspaceModel.findOne({ owner: u._id, type: 'personal' }).lean();
        remNullDocs = await DocumentModel.countDocuments(nullDocFilter);
        remNullSessions = await ChatSessionModel.countDocuments(nullSessionFilter);
        summary.documentsBackfilled += remNullDocs;
        summary.chatSessionsBackfilled += remNullSessions;
        if (wsDoc?._id) {
          summary.workspacesCreatedOrResolved += 1;
        }
      } else {
        const ensured = await wsService.ensurePersonalWorkspace(u._id, { markBackfilled: false });
        wsDoc = ensured.workspace;
        summary.workspacesCreatedOrResolved += 1;

        const docUpdateRes = await DocumentModel.updateMany(nullDocFilter, {
          $set: { workspace: wsDoc._id },
        });
        docsUpdated = Number(docUpdateRes?.modifiedCount || 0);
        summary.documentsBackfilled += docsUpdated;

        const sessionUpdateRes = await ChatSessionModel.updateMany(nullSessionFilter, {
          $set: { workspace: wsDoc._id },
        });
        sessionsUpdated = Number(sessionUpdateRes?.modifiedCount || 0);
        summary.chatSessionsBackfilled += sessionsUpdated;

        remNullDocs = await DocumentModel.countDocuments(nullDocFilter);
        remNullSessions = await ChatSessionModel.countDocuments(nullSessionFilter);
      }

      const wsIdStr = wsDoc?._id ? String(wsDoc._id) : null;
      const entry = {
        userId: userIdStr,
        workspaceId: wsIdStr,
        docsUpdated,
        sessionsUpdated,
        remainingNullDocs: remNullDocs,
        remainingNullSessions: remNullSessions,
        qdrantTotal: null,
        qdrantUpdated: 0,
        qdrantVerified: null,
        qdrantConflict: false,
        strictVerified: Boolean(wsDoc?.backfilledAt),
      };
      batchRecords.push({ entry, wsDoc });
      if (!opts.skipQdrant && wsIdStr) {
        qdrantMappings.push({ ownerId: userIdStr, workspaceId: wsIdStr });
      }
    }

    const qdrantByOwner = new Map();
    if (!opts.skipQdrant && qdrantMappings.length > 0) {
      let aiResp = null;
      try {
        aiResp = await withRetry(
          () => aiClient.backfillWorkspaces(qdrantMappings, {
            dryRun: opts.dryRun,
            rebuildBm25: true,
          }),
          {
            attempts: opts.retryAttempts,
            baseDelayMs: 250,
            shouldRetry: isRetryableBackfillErr,
          }
        );
      } catch (err) {
        const respData = err?.response?.data;
        if (err?.response?.status === 409 && Array.isArray(respData?.results)) {
          aiResp = respData;
        } else {
          summary.errors.push({
            stage: 'qdrant_backfill',
            ownerIds: qdrantMappings.map((m) => m.ownerId),
            message: respData?.error || err?.message || 'Qdrant backfill request failed',
          });
        }
      }

      for (const r of (aiResp?.results || [])) {
        qdrantByOwner.set(String(r.owner_id), r);
      }
    }

    for (const { entry, wsDoc } of batchRecords) {
      const qr = qdrantByOwner.get(entry.userId);
      if (qr) {
        entry.qdrantTotal = Number(qr.total_owner_points || 0);
        entry.qdrantUpdated = Number(qr.updated_points || 0);
        entry.qdrantVerified = Number(qr.verified_workspace_points || 0);
        entry.qdrantConflict = Boolean(qr.conflict);
        summary.qdrantPointsUpdated += entry.qdrantUpdated;
        summary.qdrantPointsVerified += entry.qdrantVerified;
        if (qr.conflict) {
          summary.conflicts.push({
            userId: entry.userId,
            workspaceId: entry.workspaceId,
            conflictingPoints: qr.conflicting_points || 0,
          });
        }
      }

      const qdrantVerifiedForStrict = !opts.skipQdrant && qr && !qr.conflict && Boolean(qr.complete);
      if (
        !opts.dryRun &&
        wsDoc?._id &&
        entry.remainingNullDocs === 0 &&
        entry.remainingNullSessions === 0 &&
        qdrantVerifiedForStrict
      ) {
        if (!wsDoc.backfilledAt) {
          await WorkspaceModel.updateOne(
            { _id: wsDoc._id, backfilledAt: null },
            { $set: { backfilledAt: new Date() } }
          );
        }
        entry.strictVerified = true;
        summary.workspacesVerifiedStrict += 1;
      }

      summary.remainingNullDocuments += entry.remainingNullDocs;
      summary.remainingNullChatSessions += entry.remainingNullSessions;
      summary.perUser.push(entry);
    }

    if (opts.userId) {
      break;
    }
  }

  if (!opts.dryRun) {
    summary.complete = (
      summary.remainingNullDocuments === 0 &&
      summary.remainingNullChatSessions === 0 &&
      summary.conflicts.length === 0 &&
      summary.errors.length === 0 &&
      (opts.skipQdrant || summary.perUser.every((u) => !u.qdrantConflict && (u.strictVerified || !u.workspaceId)))
    );
  } else {
    summary.complete = (
      summary.remainingNullDocuments === 0 &&
      summary.remainingNullChatSessions === 0 &&
      summary.conflicts.length === 0 &&
      summary.errors.length === 0
    );
  }

  return summary;
};

export const migratePersonalWorkspacesCli = async (argv = []) => {
  const opts = parseWorkspaceMigrationArgs(argv);
  if (opts.help) {
    printMigrateWorkspacesHelp();
    return { help: true };
  }

  let connected = false;
  try {
    const config = (await import('../config/index.js')).default;
    await mongoose.connect(config.mongoose.url);
    connected = true;

    const summary = await runPersonalWorkspaceMigration(opts);
    console.log(JSON.stringify(summary, null, 2));

    if (!opts.dryRun && !summary.complete) {
      process.exitCode = 1;
    } else if (opts.dryRun && (summary.conflicts.length > 0 || summary.errors.length > 0)) {
      process.exitCode = 1;
    }
    return summary;
  } catch (err) {
    console.error(`Personal workspace migration failed: ${err.message}`);
    process.exitCode = 1;
    return { complete: false, error: err.message };
  } finally {
    if (connected) {
      await mongoose.disconnect();
    }
  }
};

const isDirectExecution =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const localEnvPath = path.resolve(__dirname, '../../.env');
  if (fs.existsSync(localEnvPath)) {
    dotenv.config({ path: localEnvPath });
  }
  await migratePersonalWorkspacesCli(process.argv.slice(2));
}
