import { Worker, UnrecoverableError } from 'bullmq';
import config from '../config/index.js';
import { createRedisClient } from '../config/redis.js';
import { executeEmailDelivery } from '../services/emailDeliveryProcessor.js';
import { EmailDeliveryError } from '../services/emailService.js';
import logger from '../utils/logger.js';

export const calculateEmailRetryDelayMs = (attemptsMade, baseDelayMs, err) => {
  if (Number.isFinite(err?.retryAfterMs) && err.retryAfterMs > 0) {
    return err.retryAfterMs;
  }
  const safeBase = Number.isFinite(baseDelayMs) && baseDelayMs > 0 ? baseDelayMs : 5000;
  const exp = safeBase * (2 ** Math.max(0, Number(attemptsMade || 1) - 1));
  const bounded = Math.min(300000, exp);
  const jitter = Math.floor(Math.random() * Math.min(1000, bounded * 0.1));
  return bounded + jitter;
};

export const createEmailJobProcessor = (deps = {}) => {
  const executeFn = deps.executeEmailDelivery || executeEmailDelivery;
  const defaultAttempts = deps.defaultAttempts ?? config.email?.jobAttempts ?? 5;

  return async (job) => {
    const payload = job?.data || {};
    const maxAttempts = job?.opts?.attempts ?? defaultAttempts;
    const currentAttempt = (job?.attemptsMade ?? 0) + 1;

    try {
      return await executeFn(payload, {
        ...deps,
        shouldFinalizeFailure: (classified) => !classified.retryable || currentAttempt >= maxAttempts,
      });
    } catch (err) {
      const classified = err instanceof EmailDeliveryError
        ? err
        : new EmailDeliveryError(err?.message || 'Email delivery failed', {
          retryable: true,
          errorCode: 'EMAIL_DELIVERY_FAILED',
        });

      if (!classified.retryable) {
        const unrec = new UnrecoverableError(classified.message);
        unrec.errorCode = classified.errorCode;
        unrec.statusCode = classified.statusCode;
        throw unrec;
      }

      throw classified;
    }
  };
};

/**
 * Starts the BullMQ transactional email worker using a dedicated Redis connection.
 * Designed to run alongside the ingestion worker inside the existing worker container.
 */
export const startEmailWorker = async (options = {}) => {
  const WorkerClass = options.WorkerClass || Worker;
  const baseDelayMs = options.backoffMs ?? config.email?.backoffMs ?? 5000;
  const defaultAttempts = options.attempts ?? config.email?.jobAttempts ?? 5;
  const workerConnection = options.connection || createRedisClient({ name: 'email-worker' });
  const processor = options.processor || createEmailJobProcessor({
    defaultAttempts,
    ...(options.processorDeps || {}),
  });

  const workerOpts = {
    connection: workerConnection,
    concurrency: options.concurrency ?? config.email?.workerConcurrency ?? 2,
    settings: {
      backoffStrategy: (attemptsMade, _type, err) => (
        calculateEmailRetryDelayMs(attemptsMade, baseDelayMs, err)
      ),
    },
  };

  if (options.limiter !== false) {
    workerOpts.limiter = options.limiter || { max: 2, duration: 1000 };
  }

  const worker = new WorkerClass(
    options.queueName || config.email?.queueName || 'docuwise-transactional-email',
    processor,
    workerOpts
  );

  if (typeof worker.on === 'function') {
    worker.on('error', (err) => {
      logger.error(`Transactional email worker error: ${err?.message || 'Unknown error'}`);
    });
    worker.on('failed', async (job, err) => {
      const jobId = job?.id || 'unknown';
      const attemptsMade = job?.attemptsMade ?? 0;
      const maxAttempts = job?.opts?.attempts ?? defaultAttempts;
      const isTerminal = err?.name === 'UnrecoverableError' || attemptsMade >= maxAttempts;

      // Scrub encrypted temporary action link once retries are exhausted cleanly
      if (isTerminal && job?.data?.encryptedPayload && typeof job.updateData === 'function') {
        await job.updateData({ ...job.data, encryptedPayload: null }).catch(() => {});
      }

      logger.warn(
        `Email job ${jobId} ${isTerminal ? 'failed permanently' : 'failed; retry scheduled'} ` +
        `(attempt ${attemptsMade}/${maxAttempts}): ${err?.message || 'Unknown error'}`
      );
    });
  }

  if (typeof worker.waitUntilReady === 'function') {
    const startupTimeoutMs = Number.isFinite(options.startupTimeoutMs) ? options.startupTimeoutMs : 10000;
    let timer = null;
    try {
      await Promise.race([
        worker.waitUntilReady(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Email worker Redis readiness timed out after ${startupTimeoutMs}ms`)),
            startupTimeoutMs
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  logger.info(
    `Transactional email worker listening on queue "${options.queueName || config.email?.queueName || 'docuwise-transactional-email'}" ` +
    `(concurrency=${workerOpts.concurrency})`
  );

  return worker;
};
