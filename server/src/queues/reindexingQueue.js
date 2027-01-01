import path from 'path';
import { Queue, Worker, UnrecoverableError } from 'bullmq';
import config from '../config/index.js';
import { createRedisClient } from '../config/redis.js';
import Document from '../models/Document.js';
import IndexMigrationRun from '../models/IndexMigrationRun.js';
import aiServiceClient from '../services/aiServiceClient.js';
import {
  IngestionProcessingError,
  classifyIngestionError,
} from '../services/documentIngestionProcessor.js';
import logger from '../utils/logger.js';

export const DEFAULT_REINDEX_QUEUE_NAME = 'docuwise-index-migration';

export const getReindexJobId = (indexVersion, documentId) => (
  `reindex-${String(indexVersion).replace(/[^A-Za-z0-9_.-]/g, '_')}-${String(documentId)}`
);

export const buildMigrationDocPayload = (doc, { targetCollection, targetIndexVersion, storageConfig = config.storage }) => {
  const docIdStr = String(doc._id);
  const ownerIdStr = (doc.owner?._id || doc.owner || '').toString();
  const storageProvider = doc.storageProvider === 's3' ? 's3' : 'local';

  const payload = {
    document_id: docIdStr,
    file_type: doc.fileType,
    original_filename: doc.originalFilename,
    owner_id: ownerIdStr,
    ...(doc.workspace ? { workspace_id: String(doc.workspace) } : {}),
    storage_provider: storageProvider,
    target_collection: targetCollection,
    index_version: targetIndexVersion,
    skip_bm25_update: true,
  };

  if (storageProvider === 's3') {
    if (!doc.storageKey) {
      throw new IngestionProcessingError('S3 storageKey is missing for document', {
        retryable: false,
        code: 'MISSING_STORAGE_KEY',
        statusCode: 400,
      });
    }
    payload.storage_key = doc.storageKey;
    payload.storage_bucket = doc.storageBucket || storageConfig?.s3?.bucket || null;
  } else {
    if (!doc.filePath) {
      throw new IngestionProcessingError('Local filePath is missing for document', {
        retryable: false,
        code: 'MISSING_FILE_PATH',
        statusCode: 400,
      });
    }
    payload.file_path = path.resolve(doc.filePath);
  }

  return payload;
};

/**
 * Builds the BullMQ job processor for Blue/Green document re-indexing.
 * Preserves live Document `status` ('processed'/'completed') so active search/RAG remain unaffected.
 */
export const createReindexJobProcessor = (deps = {}) => {
  const DocumentModel = deps.DocumentModel || Document;
  const MigrationRunModel = deps.MigrationRunModel || IndexMigrationRun;
  const aiClient = deps.aiClient || aiServiceClient;
  const storageConfig = deps.storageConfig || config.storage;
  const defaultAttempts = deps.attempts ?? config.ingestion.attempts;

  const recordTerminalFailure = async ({ migrationRunId, docIdStr, filename, errorMsg, errorCode, attempts }) => {
    if (!migrationRunId) return;
    await MigrationRunModel.updateOne(
      { _id: migrationRunId },
      {
        $inc: { processedCount: 1, failedCount: 1 },
        $pull: { failures: { documentId: docIdStr } },
      }
    ).catch(() => {});
    await MigrationRunModel.updateOne(
      { _id: migrationRunId },
      {
        $push: {
          failures: {
            documentId: docIdStr,
            originalFilename: filename || null,
            error: errorMsg,
            errorCode: errorCode || 'REINDEX_FAILED',
            attempts,
            failedAt: new Date(),
          },
        },
        $set: { lastError: errorMsg },
      }
    ).catch(() => {});
  };

  return async (job) => {
    const data = job?.data || {};
    const {
      documentId,
      targetCollection,
      targetIndexVersion,
      migrationRunId = null,
    } = data;

    const docIdStr = documentId ? String(documentId) : '';
    if (!docIdStr || !targetCollection || !targetIndexVersion) {
      throw new UnrecoverableError('Invalid reindex payload: documentId, targetCollection, and targetIndexVersion required');
    }

    const doc = await DocumentModel.findById(docIdStr);
    if (!doc) {
      if (migrationRunId) {
        await MigrationRunModel.updateOne(
          { _id: migrationRunId },
          { $inc: { processedCount: 1, skippedCount: 1 } }
        ).catch(() => {});
      }
      return { status: 'skipped', reason: 'document_deleted', documentId: docIdStr };
    }

    if (doc.indexVersion === targetIndexVersion && doc.indexedCollection === targetCollection) {
      if (migrationRunId) {
        await MigrationRunModel.updateOne(
          { _id: migrationRunId },
          { $inc: { processedCount: 1, skippedCount: 1 } }
        ).catch(() => {});
      }
      return { status: 'skipped', reason: 'already_indexed', documentId: docIdStr };
    }

    const maxAttempts = job?.opts?.attempts ?? defaultAttempts;
    const currentAttempt = (job?.attemptsMade ?? 0) + 1;

    try {
      const aiPayload = buildMigrationDocPayload(doc, {
        targetCollection,
        targetIndexVersion,
        storageConfig,
      });

      if (typeof job?.updateProgress === 'function') {
        await job.updateProgress({ documentId: docIdStr, stage: 'processing', attempt: currentAttempt }).catch(() => {});
      }

      const result = await aiClient.processDocument(aiPayload);
      if (!result?.success) {
        throw new IngestionProcessingError(result?.error || 'AI service rejected re-indexing', {
          retryable: Boolean(result?.retryable === true),
          code: result?.errorCode || 'AI_REINDEX_FAILED',
          statusCode: result?.statusCode ?? null,
        });
      }

      // Preserve live Document.status while recording new embedding/index version metadata
      await DocumentModel.updateOne(
        { _id: doc._id },
        {
          $set: {
            embeddingModel: result.embedding_model || null,
            embeddingDimensions: result.embedding_dimensions || null,
            indexVersion: result.index_version || targetIndexVersion,
            indexedCollection: result.indexed_collection || targetCollection,
            ...(typeof result.chunk_count === 'number' ? { chunkCount: result.chunk_count } : {}),
          },
        }
      );

      if (migrationRunId) {
        await MigrationRunModel.updateOne(
          { _id: migrationRunId },
          {
            $inc: { processedCount: 1, succeededCount: 1 },
            $pull: { failures: { documentId: doc._id } },
          }
        ).catch(() => {});
      }

      if (typeof job?.updateProgress === 'function') {
        await job.updateProgress({ documentId: docIdStr, stage: 'completed', chunkCount: result.chunk_count ?? 0 }).catch(() => {});
      }

      return {
        status: 'reindexed',
        documentId: docIdStr,
        targetCollection,
        targetIndexVersion,
        chunkCount: result.chunk_count ?? 0,
      };
    } catch (err) {
      const classified = err instanceof IngestionProcessingError
        ? err
        : classifyIngestionError(err, 'Re-indexing failed');

      const willStopHere = !classified.retryable || currentAttempt >= maxAttempts;
      if (willStopHere) {
        await recordTerminalFailure({
          migrationRunId,
          docIdStr: doc._id,
          filename: doc.originalFilename,
          errorMsg: classified.message,
          errorCode: classified.code,
          attempts: currentAttempt,
        });
      }

      if (!classified.retryable) {
        const unrec = new UnrecoverableError(classified.message);
        unrec.code = classified.code;
        unrec.statusCode = classified.statusCode;
        throw unrec;
      }

      throw classified;
    }
  };
};

/**
 * Orchestrates a resumable, Blue/Green BullMQ re-indexing run against a target versioned collection.
 * Keeps existing search/RAG active against the old collection until verification passes 100%.
 */
export const runBlueGreenReindexMigration = async (options = {}) => {
  const dryRun = Boolean(options.dryRun);
  const resume = options.resume !== false;
  const retryFailed = Boolean(options.retryFailed);
  const switchAlias = options.switchAlias !== false;
  const dropLegacyCollection = Boolean(options.dropLegacyCollection);
  const concurrency = Number.isFinite(options.concurrency) ? Math.max(1, options.concurrency) : config.ingestion.workerConcurrency;
  const attempts = Number.isFinite(options.attempts) ? Math.max(1, options.attempts) : config.ingestion.attempts;
  const backoffMs = Number.isFinite(options.backoffMs) ? Math.max(50, options.backoffMs) : config.ingestion.backoffMs;
  const queueName = options.queueName || process.env.REINDEX_QUEUE_NAME || DEFAULT_REINDEX_QUEUE_NAME;

  const DocumentModel = options.DocumentModel || Document;
  const MigrationRunModel = options.MigrationRunModel || IndexMigrationRun;
  const aiClient = options.aiClient || aiServiceClient;
  const QueueClass = options.QueueClass || Queue;
  const WorkerClass = options.WorkerClass || Worker;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  const colStatus = await aiClient.getCollectionStatus();
  const targetCollection = options.targetCollection || colStatus.target_versioned_collection;
  const targetIndexVersion = options.targetIndexVersion || colStatus.configured_index_version;
  const embeddingModel = colStatus.configured_model;
  const embeddingDimensions = colStatus.configured_dimensions;
  const aliasName = options.aliasName || colStatus.active_alias || 'docuwise_chunks';
  const sourceCollection = colStatus.active_collection || null;

  if (!targetCollection || !targetIndexVersion) {
    throw new Error('AI service did not return valid targetCollection or targetIndexVersion metadata');
  }

  // Filter all ready documents not yet migrated to (targetIndexVersion, targetCollection)
  const pendingFilter = {
    status: { $in: ['processed', 'completed'] },
    $or: [
      { indexVersion: { $ne: targetIndexVersion } },
      { indexedCollection: { $ne: targetCollection } },
    ],
  };

  let existingRun = null;
  if (options.runId) {
    existingRun = await MigrationRunModel.findById(options.runId);
  } else if (resume) {
    existingRun = await MigrationRunModel.findOne({
      targetCollection,
      targetIndexVersion,
      status: { $in: ['running', 'failed', 'pending'] },
      aliasSwitched: false,
    }).sort({ createdAt: -1 });
  }

  if (retryFailed && existingRun?.failures?.length > 0) {
    const failedIds = existingRun.failures.map((f) => f.documentId);
    pendingFilter._id = { $in: failedIds };
  }

  const docsToMigrate = await DocumentModel.find(pendingFilter)
    .sort({ _id: 1 })
    .select('_id owner originalFilename fileType filePath storageProvider storageKey storageBucket chunkCount indexVersion indexedCollection')
    .lean();

  if (dryRun) {
    return {
      dryRun: true,
      targetCollection,
      targetIndexVersion,
      embeddingModel,
      embeddingDimensions,
      aliasName,
      sourceCollection,
      pendingCount: docsToMigrate.length,
      resumingRunId: existingRun?._id?.toString() || null,
      aliasSwitched: false,
    };
  }

  // Ensure green target collection + payload indexes exist WITHOUT switching the active alias
  await aiClient.prepareCollection(targetCollection);

  let migrationRun = existingRun;
  if (!migrationRun) {
    migrationRun = await MigrationRunModel.create({
      targetCollection,
      targetIndexVersion,
      embeddingModel,
      embeddingDimensions,
      sourceCollection,
      aliasName,
      status: 'running',
      totalDocuments: docsToMigrate.length,
    });
  } else {
    migrationRun.status = 'running';
    migrationRun.failedCount = 0;
    migrationRun.lastError = null;
    if (docsToMigrate.length > 0) {
      migrationRun.totalDocuments = Math.max(migrationRun.totalDocuments || 0, docsToMigrate.length);
    }
    await migrationRun.save();
  }

  if (docsToMigrate.length > 0) {
    const queueConn = options.queueConnection || createRedisClient({ name: 'reindex-queue' });
    const workerConn = options.workerConnection || createRedisClient({ name: 'reindex-worker' });
    const ownsQueueConn = !options.queueConnection;
    const ownsWorkerConn = !options.workerConnection;
    const prefix = options.prefix || 'bull';

    const queue = new QueueClass(queueName, {
      connection: queueConn,
      prefix,
      defaultJobOptions: {
        attempts,
        backoff: { type: 'exponential', delay: backoffMs },
        removeOnComplete: false,
        removeOnFail: false,
      },
    });

    const processor = createReindexJobProcessor({
      DocumentModel,
      MigrationRunModel,
      aiClient,
      storageConfig: options.storageConfig || config.storage,
      attempts,
    });

    const trackedJobIds = new Set();
    const settledJobIds = new Set();
    let worker = null;

    try {
      // Check BEFORE starting our worker whether any external worker is alive on this queue.
      const priorWorkers = typeof queue.getWorkers === 'function'
        ? await queue.getWorkers().catch(() => [])
        : [];
      const hasExternalWorker = Array.isArray(priorWorkers) && priorWorkers.length > 0;

      for (const doc of docsToMigrate) {
        const docIdStr = doc._id.toString();
        const jobId = getReindexJobId(targetIndexVersion, docIdStr);
        const existingJob = typeof queue.getJob === 'function' ? await queue.getJob(jobId) : null;
        if (existingJob) {
          const state = typeof existingJob.getState === 'function' ? await existingJob.getState() : null;
          if (state === 'failed' || state === 'completed') {
            await existingJob.remove().catch(() => {});
          } else if (state === 'active' && !hasExternalWorker && typeof queueConn.del === 'function') {
            // Prior CLI/worker died (e.g. SIGKILL) leaving an orphaned lock -> release lock and re-enqueue cleanly
            await queueConn.del(`${prefix}:${queueName}:${jobId}:lock`).catch(() => {});
            if (typeof existingJob.moveToFailed === 'function') {
              await existingJob.moveToFailed(new Error('Reclaimed interrupted job'), '0', false).catch(() => {});
            }
            await existingJob.remove().catch(() => {});
          } else if (state && state !== 'unknown') {
            trackedJobIds.add(jobId);
            continue;
          }
        }
        trackedJobIds.add(jobId);
        await queue.add(
          'migrate-reindex-document',
          {
            documentId: docIdStr,
            targetCollection,
            targetIndexVersion,
            migrationRunId: migrationRun._id.toString(),
          },
          {
            jobId,
            attempts,
            backoff: { type: 'exponential', delay: backoffMs },
          }
        );
      }

      worker = new WorkerClass(queueName, processor, {
        connection: workerConn,
        prefix,
        concurrency,
        lockDuration: options.lockDuration ?? Math.min(config.ingestion.lockDurationMs, 60000),
        stalledInterval: options.stalledInterval ?? 10000,
      });

      const completionPromise = new Promise((resolve) => {
        if (trackedJobIds.size === 0) {
          resolve();
          return;
        }
        const maybeDone = () => {
          if (settledJobIds.size >= trackedJobIds.size) {
            resolve();
          }
        };

        worker.on('completed', async (job) => {
          if (!job || !trackedJobIds.has(job.id) || settledJobIds.has(job.id)) return;
          settledJobIds.add(job.id);
          const runDoc = await MigrationRunModel.findById(migrationRun._id).lean().catch(() => null);
          onProgress?.({
            event: 'completed',
            documentId: job.data?.documentId,
            settled: settledJobIds.size,
            totalQueued: trackedJobIds.size,
            succeeded: runDoc?.succeededCount ?? settledJobIds.size,
            failed: runDoc?.failedCount ?? 0,
          });
          maybeDone();
        });

        worker.on('failed', async (job, err) => {
          if (!job || !trackedJobIds.has(job.id) || settledJobIds.has(job.id)) return;
          const maxAtt = job?.opts?.attempts ?? attempts;
          const isFinal = err?.name === 'UnrecoverableError' || (job.attemptsMade ?? 0) >= maxAtt;
          if (!isFinal) {
            onProgress?.({
              event: 'retry_scheduled',
              documentId: job.data?.documentId,
              attempt: job.attemptsMade,
              error: err?.message,
            });
            return;
          }
          settledJobIds.add(job.id);
          const runDoc = await MigrationRunModel.findById(migrationRun._id).lean().catch(() => null);
          onProgress?.({
            event: 'failed',
            documentId: job.data?.documentId,
            settled: settledJobIds.size,
            totalQueued: trackedJobIds.size,
            succeeded: runDoc?.succeededCount ?? 0,
            failed: runDoc?.failedCount ?? 1,
            error: err?.message,
          });
          maybeDone();
        });
      });

      if (typeof worker.waitUntilReady === 'function') {
        await worker.waitUntilReady();
      }

      if (trackedJobIds.size > 0) {
        await completionPromise;
      }

      // Clean up completed jobs for this migration run
      for (const jobId of trackedJobIds) {
        const j = typeof queue.getJob === 'function' ? await queue.getJob(jobId).catch(() => null) : null;
        if (j) {
          const st = typeof j.getState === 'function' ? await j.getState().catch(() => null) : null;
          if (st === 'completed') {
            await j.remove().catch(() => {});
          }
        }
      }
    } finally {
      if (worker && typeof worker.close === 'function') await worker.close().catch(() => {});
      if (typeof queue.close === 'function') await queue.close().catch(() => {});
      if (ownsWorkerConn && typeof workerConn.quit === 'function') await workerConn.quit().catch(() => {});
      if (ownsQueueConn && typeof queueConn.quit === 'function') await queueConn.quit().catch(() => {});
    }
  }

  // Re-fetch authoritative state after worker run
  const refreshedRun = await MigrationRunModel.findById(migrationRun._id);
  const remainingUnmigrated = await DocumentModel.countDocuments({
    status: { $in: ['processed', 'completed'] },
    $or: [
      { indexVersion: { $ne: targetIndexVersion } },
      { indexedCollection: { $ne: targetCollection } },
    ],
  });

  if ((refreshedRun?.failedCount || 0) > 0 || remainingUnmigrated > 0) {
    refreshedRun.status = 'failed';
    refreshedRun.aliasSwitched = false;
    if (!refreshedRun.lastError) {
      refreshedRun.lastError = `${refreshedRun.failedCount || 0} failed / ${remainingUnmigrated} remaining documents`;
    }
    await refreshedRun.save();
    return {
      dryRun: false,
      runId: refreshedRun._id.toString(),
      status: 'failed',
      targetCollection,
      targetIndexVersion,
      aliasSwitched: false,
      remainingUnmigrated,
      failedCount: refreshedRun.failedCount,
      succeededCount: refreshedRun.succeededCount,
      failures: refreshedRun.failures,
    };
  }

  refreshedRun.status = 'verifying';
  await refreshedRun.save();

  const verification = await aiClient.verifyCollection(targetCollection);
  if (!verification?.success) {
    refreshedRun.status = 'failed';
    refreshedRun.aliasSwitched = false;
    refreshedRun.lastError = `Verification failed for target collection ${targetCollection}`;
    await refreshedRun.save();
    return {
      dryRun: false,
      runId: refreshedRun._id.toString(),
      status: 'failed',
      targetCollection,
      targetIndexVersion,
      aliasSwitched: false,
      verification,
    };
  }

  const migratedChunksExpected = await DocumentModel.aggregate([
    {
      $match: {
        status: { $in: ['processed', 'completed'] },
        indexedCollection: targetCollection,
        indexVersion: targetIndexVersion,
        chunkCount: { $gt: 0 },
      },
    },
    { $group: { _id: null, totalChunks: { $sum: '$chunkCount' } } },
  ]);
  const expectedTotalPoints = migratedChunksExpected[0]?.totalChunks || 0;
  const actualPoints = verification?.info?.points_count ?? 0;
  if (expectedTotalPoints > 0 && actualPoints < expectedTotalPoints) {
    refreshedRun.status = 'failed';
    refreshedRun.aliasSwitched = false;
    refreshedRun.lastError = `Verification point mismatch in ${targetCollection}: expected >= ${expectedTotalPoints}, got ${actualPoints}`;
    await refreshedRun.save();
    return {
      dryRun: false,
      runId: refreshedRun._id.toString(),
      status: 'failed',
      targetCollection,
      targetIndexVersion,
      aliasSwitched: false,
      expectedTotalPoints,
      actualPoints,
    };
  }

  let switchResult = null;
  if (switchAlias) {
    switchResult = await aiClient.switchCollectionAlias({
      targetCollection,
      aliasName,
      dropLegacyCollection,
      rebuildBm25: true,
    });
    refreshedRun.aliasSwitched = Boolean(switchResult?.switched);
  }

  refreshedRun.status = 'completed';
  refreshedRun.completedAt = new Date();
  await refreshedRun.save();

  logger.info(
    `Completed Blue/Green index migration ${refreshedRun._id}: ` +
    `collection=${targetCollection}, aliasSwitched=${refreshedRun.aliasSwitched}`
  );

  return {
    dryRun: false,
    runId: refreshedRun._id.toString(),
    status: refreshedRun.status,
    targetCollection,
    targetIndexVersion,
    succeededCount: refreshedRun.succeededCount,
    failedCount: refreshedRun.failedCount,
    skippedCount: refreshedRun.skippedCount,
    verifiedPoints: actualPoints,
    aliasSwitched: refreshedRun.aliasSwitched,
    switchResult,
    failures: [],
  };
};
