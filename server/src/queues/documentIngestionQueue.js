import { Queue } from 'bullmq';
import config from '../config/index.js';
import { createRedisClient, getSharedRedisClient } from '../config/redis.js';
import ApiError from '../utils/ApiError.js';
import ingestionTracker from '../utils/ingestionTracker.js';
import logger from '../utils/logger.js';

export const DOCUMENT_DELETED_KEY_PREFIX = 'docuwise:doc:deleted:';
export const OWNER_BLOCKED_KEY_PREFIX = 'docuwise:owner:blocked:';
export const DEFAULT_TOMBSTONE_TTL_SECONDS = 3600;
export const DEFAULT_REDIS_OP_TIMEOUT_MS = 5000;

export const ACTIVE_JOB_STATES = new Set([
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'waiting-children',
  'paused',
]);

const TERMINAL_JOB_STATES = new Set(['completed', 'failed']);

let sharedQueue = null;
let sharedQueueConnection = null;
let testQueueHooks = null;

/**
 * Registers isolated test doubles for queue/Redis operations without modifying API route contracts.
 * Pass `null` to restore real BullMQ/Redis clients.
 */
export const setIngestionQueueTestHooks = (hooks = null) => {
  testQueueHooks = hooks;
};

const withRedisTimeout = async (promise, timeoutMs = DEFAULT_REDIS_OP_TIMEOUT_MS, context = 'Redis queue operation') => {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new ApiError(503, `${context} timed out`, 'QUEUE_UNAVAILABLE'));
        }, timeoutMs);
      }),
    ]);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(503, `${context} failed: ${err?.message || 'Redis unavailable'}`, 'QUEUE_UNAVAILABLE');
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export const getDocumentJobId = (documentId) => `ingest-${String(documentId)}`;

export const buildDefaultJobOptions = (cfg = config) => ({
  attempts: cfg.ingestion.attempts,
  backoff: {
    type: 'exponential',
    delay: cfg.ingestion.backoffMs,
  },
  removeOnComplete: {
    count: 1000,
    age: 86400,
  },
  removeOnFail: {
    count: 1000,
    age: 604800,
  },
});

/**
 * Lazily returns the BullMQ queue instance for document ingestion.
 * Passing custom `queue` or `connection` skips singleton caching (for isolated tests).
 */
export const getIngestionQueue = (options = {}) => {
  if (options.queue) {
    return options.queue;
  }
  if (testQueueHooks?.queue) {
    return testQueueHooks.queue;
  }

  const queueName = options.queueName || config.ingestion.queueName;
  const QueueClass = options.QueueClass || Queue;

  if (options.connection || options.QueueClass || options.queueName) {
    const conn = options.connection || createRedisClient({ name: 'ingestion-queue-custom' });
    return new QueueClass(queueName, {
      connection: conn,
      defaultJobOptions: buildDefaultJobOptions(config),
    });
  }

  if (!sharedQueue) {
    sharedQueueConnection = createRedisClient({ name: 'ingestion-queue' });
    sharedQueue = new QueueClass(queueName, {
      connection: sharedQueueConnection,
      defaultJobOptions: buildDefaultJobOptions(config),
    });
    if (typeof sharedQueue.on === 'function') {
      sharedQueue.on('error', (err) => {
        logger.error(`Document ingestion queue error: ${err?.message || 'Unknown error'}`);
      });
    }
  }

  return sharedQueue;
};

export const closeIngestionQueue = async () => {
  const q = sharedQueue;
  sharedQueue = null;
  sharedQueueConnection = null;
  if (q && typeof q.close === 'function') {
    await q.close();
  }
};

const resolveRedisClient = (options = {}) => (
  options.redisClient || testQueueHooks?.redisClient || getSharedRedisClient()
);

export const markDocumentDeleted = async (documentId, options = {}) => {
  if (!documentId) return false;
  const client = resolveRedisClient(options);
  const ttl = Number.isFinite(options.ttlSeconds) && options.ttlSeconds > 0
    ? Math.floor(options.ttlSeconds)
    : DEFAULT_TOMBSTONE_TTL_SECONDS;
  const opTimeoutMs = options.timeoutMs ?? DEFAULT_REDIS_OP_TIMEOUT_MS;
  await withRedisTimeout(
    client.set(`${DOCUMENT_DELETED_KEY_PREFIX}${String(documentId)}`, '1', 'EX', ttl),
    opTimeoutMs,
    'Document deletion tombstone update'
  );
  return true;
};

export const isDocumentDeleted = async (documentId, options = {}) => {
  if (!documentId) return false;
  const client = resolveRedisClient(options);
  const opTimeoutMs = options.timeoutMs ?? DEFAULT_REDIS_OP_TIMEOUT_MS;
  const value = await withRedisTimeout(
    client.get(`${DOCUMENT_DELETED_KEY_PREFIX}${String(documentId)}`),
    opTimeoutMs,
    'Document deletion tombstone lookup'
  );
  return value === '1';
};

export const markOwnerBlocked = async (ownerId, options = {}) => {
  if (!ownerId) return false;
  const ownerStr = String(ownerId);
  ingestionTracker.markOwnerBlocked(ownerStr);
  const client = resolveRedisClient(options);
  const ttl = Number.isFinite(options.ttlSeconds) && options.ttlSeconds > 0
    ? Math.floor(options.ttlSeconds)
    : DEFAULT_TOMBSTONE_TTL_SECONDS;
  const opTimeoutMs = options.timeoutMs ?? DEFAULT_REDIS_OP_TIMEOUT_MS;
  await withRedisTimeout(
    client.set(`${OWNER_BLOCKED_KEY_PREFIX}${ownerStr}`, '1', 'EX', ttl),
    opTimeoutMs,
    'Owner block tombstone update'
  );
  return true;
};

export const isOwnerBlockedRemote = async (ownerId, options = {}) => {
  if (!ownerId) return false;
  const ownerStr = String(ownerId);
  if (ingestionTracker.isOwnerBlocked(ownerStr)) {
    return true;
  }
  const client = resolveRedisClient(options);
  const opTimeoutMs = options.timeoutMs ?? DEFAULT_REDIS_OP_TIMEOUT_MS;
  const value = await withRedisTimeout(
    client.get(`${OWNER_BLOCKED_KEY_PREFIX}${ownerStr}`),
    opTimeoutMs,
    'Owner block tombstone lookup'
  );
  return value === '1';
};

const normalizeJobPayload = (payload = {}) => {
  const resolvedOwner = payload.ownerId || payload.userId || payload.recipientId;
  const docIdStr = payload.documentId ? String(payload.documentId) : '';
  const ownerIdStr = payload.ownerIdStr
    ? String(payload.ownerIdStr)
    : (resolvedOwner ? String(resolvedOwner) : '');

  if (!docIdStr || !ownerIdStr) {
    throw new ApiError(400, 'Invalid ingestion job payload: documentId and ownerId are required', 'INVALID_INGESTION_PAYLOAD');
  }

  return {
    documentId: docIdStr,
    ownerId: ownerIdStr,
    ownerIdStr,
    workspaceId: payload.workspaceId ? String(payload.workspaceId) : null,
    recipientId: payload.recipientId ? String(payload.recipientId) : ownerIdStr,
    userId: payload.userId ? String(payload.userId) : ownerIdStr,
    role: payload.role || 'user',
    fallbackTitle: payload.fallbackTitle || 'Untitled',
    isReprocess: Boolean(payload.isReprocess),
    reprocessRunId: payload.reprocessRunId ?? null,
    revisionNumber: payload.revisionNumber !== undefined && payload.revisionNumber !== null
      ? Number(payload.revisionNumber)
      : null,
    revisionId: payload.revisionId ? String(payload.revisionId) : null,
    isRevisionSync: Boolean(payload.isRevisionSync),
  };
};

/**
 * Enqueues a document ingestion job into BullMQ with deterministic job IDs (`ingest-<docId>`).
 * - Rejects duplicate enqueues when an existing job is waiting, delayed, or active (`409`).
 * - Safely removes completed/failed terminal jobs so reprocessing can re-use the deterministic ID.
 * - Refuses to enqueue if document deletion or owner-block tombstones are active.
 */
export const enqueueDocument = async (payload, options = {}) => {
  const normalized = normalizeJobPayload(payload);
  const jobId = getDocumentJobId(normalized.documentId);

  if (await isDocumentDeleted(normalized.documentId, options)) {
    return {
      queued: false,
      reason: 'document_deleted',
      jobId,
    };
  }

  if (await isOwnerBlockedRemote(normalized.ownerIdStr, options)) {
    return {
      queued: false,
      reason: 'owner_blocked',
      jobId,
    };
  }

  const opTimeoutMs = options.timeoutMs ?? DEFAULT_REDIS_OP_TIMEOUT_MS;
  const queue = getIngestionQueue(options);
  const existingJob = typeof queue.getJob === 'function'
    ? await withRedisTimeout(queue.getJob(jobId), opTimeoutMs, 'Queue job lookup')
    : null;

  if (existingJob) {
    const state = typeof existingJob.getState === 'function'
      ? await withRedisTimeout(existingJob.getState(), opTimeoutMs, 'Queue job state check')
      : null;

    if (ACTIVE_JOB_STATES.has(state)) {
      if (options.allowRevisionSupersede && normalized.revisionNumber != null) {
        if (state !== 'active' && typeof existingJob.remove === 'function') {
          await withRedisTimeout(existingJob.remove(), opTimeoutMs, 'Superseded job removal').catch(() => {});
        } else {
          const revJobId = `${jobId}-r${normalized.revisionNumber}`;
          const existingRevJob = typeof queue.getJob === 'function'
            ? await withRedisTimeout(queue.getJob(revJobId), opTimeoutMs, 'Revision job lookup').catch(() => null)
            : null;
          if (existingRevJob && typeof existingRevJob.remove === 'function') {
            await withRedisTimeout(existingRevJob.remove(), opTimeoutMs, 'Stale revision job removal').catch(() => {});
          }
          const revJobOptions = {
            ...buildDefaultJobOptions(config),
            ...(options.jobOptions || {}),
            delay: options.revisionDelayMs ?? 800,
            jobId: revJobId,
          };
          const revJobName = normalized.isReprocess ? 'reprocess-document' : 'ingest-document';
          const revJob = await withRedisTimeout(
            queue.add(revJobName, normalized, revJobOptions),
            opTimeoutMs,
            'Revision document ingestion enqueue'
          );
          return {
            queued: true,
            jobId: revJob?.id || revJobId,
            jobName: revJobName,
            payload: normalized,
            job: revJob,
          };
        }
      } else {
        throw new ApiError(
          409,
          'Document is already queued or being processed',
          'DOCUMENT_PROCESSING_IN_PROGRESS'
        );
      }
    }

    if (TERMINAL_JOB_STATES.has(state) || state === null || state === 'unknown') {
      if (typeof existingJob.remove === 'function') {
        try {
          await withRedisTimeout(existingJob.remove(), opTimeoutMs, 'Terminal job removal');
        } catch (removeErr) {
          const latestState = typeof existingJob.getState === 'function'
            ? await withRedisTimeout(existingJob.getState(), opTimeoutMs, 'Queue job state re-check').catch(() => null)
            : null;
          if (ACTIVE_JOB_STATES.has(latestState)) {
            throw new ApiError(
              409,
              'Document is already queued or being processed',
              'DOCUMENT_PROCESSING_IN_PROGRESS'
            );
          }
          throw removeErr;
        }
      }
    }
  }

  const jobOptions = {
    ...buildDefaultJobOptions(config),
    ...(options.jobOptions || {}),
    jobId,
  };

  const jobName = normalized.isReprocess ? 'reprocess-document' : 'ingest-document';
  const job = await withRedisTimeout(
    queue.add(jobName, normalized, jobOptions),
    opTimeoutMs,
    'Document ingestion enqueue'
  );

  return {
    queued: true,
    jobId: job?.id || jobId,
    jobName,
    payload: normalized,
    job,
  };
};

export const getDocumentJobStatus = async (documentId, options = {}) => {
  const opTimeoutMs = options.timeoutMs ?? DEFAULT_REDIS_OP_TIMEOUT_MS;
  const jobId = getDocumentJobId(documentId);
  const queue = getIngestionQueue(options);
  const job = typeof queue.getJob === 'function'
    ? await withRedisTimeout(queue.getJob(jobId), opTimeoutMs, 'Queue job status lookup')
    : null;
  if (!job) {
    return { jobId, exists: false, state: null };
  }
  const state = typeof job.getState === 'function'
    ? await withRedisTimeout(job.getState(), opTimeoutMs, 'Queue job state lookup')
    : null;
  return {
    jobId,
    exists: true,
    state,
    attemptsMade: job.attemptsMade ?? 0,
    failedReason: job.failedReason || null,
    data: job.data,
  };
};

/**
 * Sets a Redis deletion tombstone and cancels any queued/delayed BullMQ job for the document.
 * If the job is currently active in a worker, optionally waits up to `waitForActiveMs` for completion.
 */
export const cancelDocumentJob = async (documentId, options = {}) => {
  if (!documentId) return { cancelled: true, removed: false, state: null };
  const docIdStr = String(documentId);
  const jobId = getDocumentJobId(docIdStr);
  const waitForActiveMs = Number.isFinite(options.waitForActiveMs) ? Math.max(0, options.waitForActiveMs) : 0;
  const pollIntervalMs = Number.isFinite(options.pollIntervalMs) ? Math.max(10, options.pollIntervalMs) : 50;
  const opTimeoutMs = options.timeoutMs ?? DEFAULT_REDIS_OP_TIMEOUT_MS;

  await markDocumentDeleted(docIdStr, options);

  const queue = getIngestionQueue(options);
  const job = typeof queue.getJob === 'function'
    ? await withRedisTimeout(queue.getJob(jobId), opTimeoutMs, 'Queue cancellation lookup')
    : null;
  if (!job) {
    return { cancelled: true, removed: false, active: false, jobId, state: null };
  }

  let state = typeof job.getState === 'function'
    ? await withRedisTimeout(job.getState(), opTimeoutMs, 'Queue cancellation state check')
    : null;

  if (state !== 'active') {
    if (typeof job.remove === 'function') {
      await withRedisTimeout(job.remove(), opTimeoutMs, 'Queue job removal');
    }
    return { cancelled: true, removed: true, active: false, jobId, state };
  }

  const deadline = Date.now() + waitForActiveMs;
  while (state === 'active' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    const refreshed = typeof queue.getJob === 'function'
      ? await withRedisTimeout(queue.getJob(jobId), opTimeoutMs, 'Queue active job wait').catch(() => null)
      : null;
    if (!refreshed) {
      state = null;
      break;
    }
    state = typeof refreshed.getState === 'function'
      ? await withRedisTimeout(refreshed.getState(), opTimeoutMs, 'Queue active job state poll').catch(() => null)
      : null;
  }

  const stillActive = state === 'active';
  return {
    cancelled: !stillActive,
    removed: false,
    active: stillActive,
    jobId,
    state,
  };
};

export const cancelOwnerJobs = async (ownerId, documentIds = [], options = {}) => {
  const ownerIdStr = String(ownerId);
  await markOwnerBlocked(ownerIdStr, options);

  const results = [];
  for (const docId of documentIds) {
    const res = await cancelDocumentJob(docId, options);
    results.push({ documentId: String(docId), ...res });
  }

  return {
    ownerId: ownerIdStr,
    blocked: true,
    cancelledCount: results.filter((r) => r.cancelled).length,
    pendingActiveIds: results.filter((r) => r.active).map((r) => r.documentId),
    results,
  };
};
