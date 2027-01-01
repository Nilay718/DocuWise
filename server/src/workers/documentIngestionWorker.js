import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { Worker, UnrecoverableError } from 'bullmq';
import config from '../config/index.js';
import { createRedisClient, closeRedisConnections } from '../config/redis.js';
import {
  closeIngestionQueue,
  isDocumentDeleted,
  isOwnerBlockedRemote,
} from '../queues/documentIngestionQueue.js';
import { closeEmailQueue } from '../queues/emailQueue.js';
import { startEmailWorker } from './emailWorker.js';
import {
  executeDocumentIngestion,
  IngestionProcessingError,
  classifyIngestionError,
} from '../services/documentIngestionProcessor.js';
import aiServiceClient from '../services/aiServiceClient.js';
import documentService from '../services/documentService.js';
import notificationService from '../services/notificationService.js';
import logger from '../utils/logger.js';

/**
 * Builds the BullMQ job processor function with explicit dependency injection
 * so retry/terminal classification and tombstone checks can be verified cleanly.
 */
export const createIngestionJobProcessor = (deps = {}) => {
  const executeFn = deps.executeDocumentIngestion || executeDocumentIngestion;
  const checkDocumentDeleted = deps.isDocumentDeleted || isDocumentDeleted;
  const checkOwnerBlocked = deps.isOwnerBlockedRemote || isOwnerBlockedRemote;
  const aiClient = deps.aiServiceClient || aiServiceClient;
  const docService = deps.documentService || documentService;
  const notifService = deps.notificationService || notificationService;
  const defaultAttempts = deps.defaultAttempts ?? config.ingestion.attempts;

  return async (job) => {
    const payload = job?.data || {};
    const docIdStr = payload.documentId ? String(payload.documentId) : '';
    const ownerIdStr = payload.ownerIdStr
      ? String(payload.ownerIdStr)
      : (payload.ownerId ? String(payload.ownerId) : (payload.userId ? String(payload.userId) : ''));

    if (!docIdStr || !ownerIdStr) {
      throw new UnrecoverableError('Invalid ingestion job payload: documentId and ownerId are required');
    }

    if (await checkDocumentDeleted(docIdStr)) {
      logger.info(`Skipping queued ingestion for deleted document ${docIdStr}`);
      return { status: 'skipped', reason: 'document_deleted', documentId: docIdStr };
    }

    if (await checkOwnerBlocked(ownerIdStr)) {
      logger.info(`Skipping queued ingestion for blocked owner ${ownerIdStr} (doc ${docIdStr})`);
      return { status: 'skipped', reason: 'owner_blocked', documentId: docIdStr };
    }

    const maxAttempts = job?.opts?.attempts ?? defaultAttempts;
    const currentAttempt = (job?.attemptsMade ?? 0) + 1;

    try {
      const outcome = await executeFn(payload, {
        documentService: docService,
        aiServiceClient: aiClient,
        notificationService: notifService,
        isOwnerBlocked: (id) => checkOwnerBlocked(id),
        isDocumentDeleted: (id) => checkDocumentDeleted(id),
        skipPostCancelAiCleanup: true,
        shouldFinalizeFailure: (classifiedErr) => !classifiedErr.retryable || currentAttempt >= maxAttempts,
      });

      if (outcome?.status === 'skipped' && outcome?.reason === 'cancelled_after_ai') {
        if (await checkDocumentDeleted(docIdStr)) {
          await aiClient.deleteDocument(docIdStr).catch((cleanupErr) => {
            logger.warn(`Post-cancel AI vector cleanup failed for doc ${docIdStr}: ${cleanupErr.message}`);
          });
        }
      }

      return outcome;
    } catch (err) {
      const classified = err instanceof IngestionProcessingError
        ? err
        : classifyIngestionError(err);

      if (!classified.retryable) {
        const unrecoverable = new UnrecoverableError(classified.message);
        unrecoverable.code = classified.code;
        unrecoverable.statusCode = classified.statusCode;
        throw unrecoverable;
      }

      throw classified;
    }
  };
};

/**
 * Starts the standalone BullMQ document ingestion worker process.
 * Connects MongoDB (unless already connected) and Redis, starts the worker,
 * and registers idempotent SIGTERM/SIGINT graceful shutdown handlers.
 */
export const startDocumentIngestionWorker = async (options = {}) => {
  const queueDriver = options.queueDriver ?? config.ingestion.queueDriver;
  if (queueDriver !== 'bullmq') {
    throw new Error(`Cannot start BullMQ document ingestion worker when QUEUE_DRIVER="${queueDriver}"`);
  }

  const WorkerClass = options.WorkerClass || Worker;
  const mongoUri = options.mongoUri || config.mongoose.url;
  const startupTimeoutMs = Number.isFinite(options.startupTimeoutMs) ? options.startupTimeoutMs : 10000;
  let ownsMongoConnection = false;
  let worker = null;
  let emailWorker = null;
  let workerConnection = null;
  let shutdownPromise = null;
  let sigintHandler = null;
  let sigtermHandler = null;

  const cleanupSignalHandlers = () => {
    if (sigintHandler) {
      process.off('SIGINT', sigintHandler);
      sigintHandler = null;
    }
    if (sigtermHandler) {
      process.off('SIGTERM', sigtermHandler);
      sigtermHandler = null;
    }
  };

  const shutdown = async ({ signal = null } = {}) => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      cleanupSignalHandlers();
      if (signal) {
        logger.info(`${signal} received. Shutting down document ingestion worker gracefully...`);
      }
      try {
        if (emailWorker && typeof emailWorker.close === 'function') {
          await emailWorker.close();
        }
      } catch (err) {
        logger.error(`Error closing email BullMQ worker: ${err?.message || 'Unknown error'}`);
      }
      try {
        if (worker && typeof worker.close === 'function') {
          await worker.close();
        }
      } catch (err) {
        logger.error(`Error closing BullMQ worker: ${err?.message || 'Unknown error'}`);
      }
      try {
        await closeIngestionQueue();
      } catch (err) {
        logger.error(`Error closing ingestion queue: ${err?.message || 'Unknown error'}`);
      }
      try {
        await closeEmailQueue();
      } catch (err) {
        logger.error(`Error closing email queue: ${err?.message || 'Unknown error'}`);
      }
      try {
        await closeRedisConnections();
      } catch (err) {
        logger.error(`Error closing Redis connections: ${err?.message || 'Unknown error'}`);
      }
      if (ownsMongoConnection && mongoose.connection.readyState !== 0) {
        try {
          await mongoose.disconnect();
        } catch (err) {
          logger.error(`Error disconnecting MongoDB: ${err?.message || 'Unknown error'}`);
        }
      }
    })();
    return shutdownPromise;
  };

  try {
    if (mongoose.connection.readyState === 0) {
      const connectFn = options.connectMongo || ((uri) => mongoose.connect(uri));
      await connectFn(mongoUri);
      ownsMongoConnection = true;
      logger.info(`Worker connected to MongoDB: ${mongoose.connection.host || 'connected'}`);
    }

    workerConnection = options.connection || createRedisClient({ name: 'ingestion-worker' });
    const processor = options.processor || createIngestionJobProcessor(options.processorDeps);

    worker = new WorkerClass(
      options.queueName || config.ingestion.queueName,
      processor,
      {
        connection: workerConnection,
        concurrency: options.concurrency ?? config.ingestion.workerConcurrency,
        lockDuration: options.lockDuration ?? config.ingestion.lockDurationMs,
        stalledInterval: options.stalledInterval ?? 30000,
        maxStalledCount: options.maxStalledCount ?? 2,
      }
    );

    if (typeof worker.on === 'function') {
      worker.on('error', (err) => {
        logger.error(`Document ingestion worker error: ${err?.message || 'Unknown error'}`);
      });
      worker.on('stalled', (jobId) => {
        logger.warn(`Document ingestion job stalled: ${jobId}`);
      });
      worker.on('failed', (job, err) => {
        const jobId = job?.id || 'unknown';
        const attemptsMade = job?.attemptsMade ?? 0;
        const maxAttempts = job?.opts?.attempts ?? config.ingestion.attempts;
        const isTerminal = err?.name === 'UnrecoverableError' || attemptsMade >= maxAttempts;
        logger.error(
          `Worker job ${jobId} ${isTerminal ? 'failed permanently' : 'failed; retry scheduled'} ` +
          `(attempt ${attemptsMade}/${maxAttempts}): ${err?.message || 'Unknown error'}`
        );
      });
    }

    if (typeof worker.waitUntilReady === 'function') {
      let timer = null;
      try {
        await Promise.race([
          worker.waitUntilReady(),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Worker Redis readiness timed out after ${startupTimeoutMs}ms`)),
              startupTimeoutMs
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    if (options.enableEmailWorker === true) {
      emailWorker = await startEmailWorker(options.emailWorkerOptions || {});
    }

    if (options.installSignalHandlers !== false) {
      sigintHandler = () => {
        shutdown({ signal: 'SIGINT' }).finally(() => {
          if (options.exitOnSignal) process.exit(0);
        });
      };
      sigtermHandler = () => {
        shutdown({ signal: 'SIGTERM' }).finally(() => {
          if (options.exitOnSignal) process.exit(0);
        });
      };
      process.on('SIGINT', sigintHandler);
      process.on('SIGTERM', sigtermHandler);
    }

    logger.info(
      `Document ingestion worker listening on queue "${options.queueName || config.ingestion.queueName}" ` +
      `(concurrency=${options.concurrency ?? config.ingestion.workerConcurrency})`
    );

    return { worker, emailWorker, shutdown };
  } catch (err) {
    logger.error(`Failed to start document ingestion worker: ${err?.message || 'Unknown error'}`);
    await shutdown();
    throw err;
  }
};

const isDirectExecution = () => {
  if (!process.argv[1]) return false;
  return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
};

if (isDirectExecution()) {
  startDocumentIngestionWorker({ exitOnSignal: true, enableEmailWorker: true }).catch(() => {
    process.exit(1);
  });
}
