import rateLimit from 'express-rate-limit';
import config from '../config/index.js';
import { errorResponse } from '../utils/responseHelper.js';

const isTestEnv = (req) => {
  if (req.headers && req.headers['x-test-rate-limit'] === 'true') {
    return false;
  }
  return config.env === 'test' || process.env.NODE_ENV === 'test';
};

const createRateLimitHandler = (defaultMessage) => (req, res, next, options) => {
  res.status(options.statusCode).json(
    errorResponse(options.message || defaultMessage, 'RATE_LIMIT_EXCEEDED')
  );
};

export const generalLimiter = rateLimit({
  windowMs: config.rateLimit?.windowMs || 15 * 60 * 1000,
  max: config.rateLimit?.max || 100,
  message: 'Too many requests from this IP, please try again after 15 minutes',
  handler: createRateLimitHandler('Too many requests from this IP, please try again after 15 minutes'),
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => isTestEnv(req),
});

export const authLimiter = rateLimit({
  windowMs: config.rateLimit?.authWindowMs || 15 * 60 * 1000,
  max: config.rateLimit?.authMax || 20,
  message: 'Too many authentication attempts, please try again later',
  handler: createRateLimitHandler('Too many authentication attempts, please try again later'),
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => isTestEnv(req),
});

export const aiLimiter = rateLimit({
  windowMs: config.rateLimit?.aiWindowMs || 15 * 60 * 1000,
  max: config.rateLimit?.aiMax || 30,
  message: 'Too many AI processing requests, please try again later',
  handler: createRateLimitHandler('Too many AI processing requests, please try again later'),
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => isTestEnv(req),
});
