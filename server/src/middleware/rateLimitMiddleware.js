import rateLimit from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import config from '../config/index.js';
import { getRateLimitRedisClient } from '../config/redis.js';
import logger from '../utils/logger.js';
import { errorResponse } from '../utils/responseHelper.js';

const LOG_THROTTLE_MS = 10000;

/**
 * Normalize client IP derived strictly from Express (`trust proxy` controls proxy parsing).
 * Arbitrary spoofed X-Forwarded-For headers are ignored when TRUST_PROXY=false.
 */
export const getClientIp = (req) => {
  const rawIp = req.ip || req.socket?.remoteAddress || 'unknown';
  return String(rawIp).replace(/^::ffff:/i, '');
};

const isTestEnv = (req, rateLimitConfig = config.rateLimit) => {
  if (req.headers && req.headers['x-test-rate-limit'] === 'true') {
    return false;
  }
  if (rateLimitConfig?.forceActive) {
    return false;
  }
  return config.env === 'test' || process.env.NODE_ENV === 'test';
};

const createRateLimitHandler = (defaultMessage) => (req, res, next, options) => {
  res.status(options.statusCode).json(
    errorResponse(options.message || defaultMessage, 'RATE_LIMIT_EXCEEDED')
  );
};

const createRedisRateLimitStore = (redisClient, prefix) => {
  const store = new RedisStore({
    prefix,
    sendCommand: (...args) => redisClient.call(...args),
  });

  // Prevent unhandled rejections if Redis is momentarily unavailable at boot;
  // rate-limit-redis reloads scripts automatically on subsequent requests.
  Promise.resolve(store.incrementScriptSha).catch(() => {});
  Promise.resolve(store.getScriptSha).catch(() => {});

  return store;
};

/**
 * Wrap an express-rate-limit middleware with an explicit failure policy:
 * - generalLimiter (`fail-open`): preserves general API & healthcheck availability during Redis blips.
 * - authLimiter (`fail-closed`): returns 503 RATE_LIMIT_UNAVAILABLE so auth never turns unrestricted.
 * - aiLimiter (`fail-closed`): returns 503 RATE_LIMIT_UNAVAILABLE so expensive AI/upload endpoints stay guarded.
 */
const wrapLimiterWithPolicy = ({ name, limiter, failurePolicy, unavailableMessage }) => {
  let lastLoggedAt = 0;

  const middleware = (req, res, next) => {
    limiter(req, res, (err) => {
      if (!err) {
        return next();
      }

      const now = Date.now();
      if (now - lastLoggedAt >= LOG_THROTTLE_MS) {
        lastLoggedAt = now;
        logger.error(
          `Rate limiter (${name}) store failure [${failurePolicy}]: ${err?.message || 'Unknown Redis error'}`
        );
      }

      if (failurePolicy === 'fail-open') {
        return next();
      }

      res.setHeader('Retry-After', '30');
      return res.status(503).json(
        errorResponse(unavailableMessage, 'RATE_LIMIT_UNAVAILABLE')
      );
    });
  };

  middleware.resetKey = limiter.resetKey?.bind(limiter);
  middleware.getKey = limiter.getKey?.bind(limiter);
  return middleware;
};

/**
 * Factory creating the three DocuWise rate limiters (`generalLimiter`, `authLimiter`, `aiLimiter`).
 * Shares a single fail-fast Redis client across all three limiters when `store` is `'redis'`,
 * while giving each limiter a distinct key prefix so counters never collide.
 */
export const createRateLimiters = (options = {}) => {
  const rateLimitConfig = {
    ...(config.rateLimit || {}),
    ...(options.rateLimitConfig || {}),
  };
  const storeType = options.storeType || rateLimitConfig.store || 'memory';
  const basePrefix = String(rateLimitConfig.prefix || 'docuwise:rl:');
  const normalizedPrefix = basePrefix.endsWith(':') ? basePrefix : `${basePrefix}:`;
  const failurePolicies = {
    general: 'fail-open',
    auth: 'fail-closed',
    ai: 'fail-closed',
    ...(rateLimitConfig.failurePolicy || {}),
    ...(options.failurePolicy || {}),
  };

  let redisClient = options.redisClient || null;
  if (storeType === 'redis' && !redisClient) {
    redisClient = getRateLimitRedisClient({
      redisUrl: options.redisUrl || config.redis?.url,
    });
  }

  const buildLimiter = ({
    name,
    windowMs,
    max,
    message,
    unavailableMessage,
    keyGenerator,
    validate,
    failurePolicy,
  }) => {
    const rawLimiter = rateLimit({
      windowMs,
      max,
      message,
      handler: createRateLimitHandler(message),
      standardHeaders: true,
      legacyHeaders: false,
      passOnStoreError: false,
      keyGenerator,
      validate,
      store: storeType === 'redis'
        ? createRedisRateLimitStore(redisClient, `${normalizedPrefix}${name}:`)
        : undefined,
      skip: (req) => isTestEnv(req, rateLimitConfig),
    });

    return wrapLimiterWithPolicy({
      name,
      limiter: rawLimiter,
      failurePolicy,
      unavailableMessage,
    });
  };

  const generalLimiter = buildLimiter({
    name: 'general',
    windowMs: rateLimitConfig.windowMs || 15 * 60 * 1000,
    max: rateLimitConfig.max || 1000,
    message: 'Too many requests from this IP, please try again after 15 minutes',
    unavailableMessage: 'Rate-limiting service is temporarily unavailable. Please try again shortly.',
    keyGenerator: (req) => getClientIp(req),
    validate: { xForwardedForHeader: false },
    failurePolicy: failurePolicies.general,
  });

  const authLimiter = buildLimiter({
    name: 'auth',
    windowMs: rateLimitConfig.authWindowMs || 15 * 60 * 1000,
    max: rateLimitConfig.authMax || 20,
    message: 'Too many authentication attempts, please try again later',
    unavailableMessage: 'Authentication rate-limiting service is temporarily unavailable. Please try again shortly.',
    keyGenerator: (req) => getClientIp(req),
    validate: { xForwardedForHeader: false },
    failurePolicy: failurePolicies.auth,
  });

  const aiLimiter = buildLimiter({
    name: 'ai',
    windowMs: rateLimitConfig.aiWindowMs || 15 * 60 * 1000,
    max: rateLimitConfig.aiMax || 30,
    message: 'Too many AI processing requests, please try again later',
    unavailableMessage: 'AI processing rate-limiting service is temporarily unavailable. Please try again shortly.',
    keyGenerator: (req) => (req.user?._id ? `user:${String(req.user._id)}` : `ip:${getClientIp(req)}`),
    validate: { xForwardedForHeader: false, ip: false },
    failurePolicy: failurePolicies.ai,
  });

  return {
    generalLimiter,
    authLimiter,
    aiLimiter,
    storeType,
    prefix: normalizedPrefix,
    failurePolicies,
    redisClient,
  };
};

const defaultLimiters = createRateLimiters();

export const { generalLimiter, authLimiter, aiLimiter } = defaultLimiters;
