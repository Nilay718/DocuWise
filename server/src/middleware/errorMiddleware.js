import { errorResponse } from '../utils/responseHelper.js';
import logger from '../utils/logger.js';
import config from '../config/index.js';

const redactSensitiveLogText = (value = '') => (
  String(value)
    .replace(/Bearer\s+[A-Za-z0-9\-_.]+/gi, 'Bearer [REDACTED]')
    .replace(/(api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
);

export const errorMiddleware = (err, req, res, next) => {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Internal Server Error';
  let errorCode = err.errorCode || 'INTERNAL_ERROR';

  if (err.name === 'ValidationError') {
    statusCode = 400;
    errorCode = 'VALIDATION_ERROR';
    message = Object.values(err.errors).map((val) => val.message).join(', ');
  } else if (err.name === 'CastError') {
    statusCode = 400;
    errorCode = 'INVALID_ID';
    message = 'Invalid resource identifier';
  } else if (err.code === 11000) {
    statusCode = 400;
    errorCode = 'DUPLICATE_KEY_ERROR';
    message = 'Duplicate field value entered';
  } else if (err.name === 'JsonWebTokenError') {
    statusCode = 401;
    errorCode = 'INVALID_TOKEN';
    message = 'Invalid token. Please log in again.';
  } else if (err.name === 'TokenExpiredError') {
    statusCode = 401;
    errorCode = 'TOKEN_EXPIRED';
    message = 'Your token has expired. Please log in again.';
  } else if (err.name === 'MulterError') {
    statusCode = 400;
    errorCode = 'FILE_UPLOAD_ERROR';
    message = err.message;
  }

  const isProd = process.env.NODE_ENV === 'production' || config.env === 'production';

  // Log server diagnostics without leaking sensitive strings
  if (statusCode >= 500) {
    logger.error(`[500] ${redactSensitiveLogText(err.message)}`, {
      stack: redactSensitiveLogText(err.stack || ''),
      path: req.path,
    });
    if (isProd) {
      message = 'Internal server error';
      errorCode = 'INTERNAL_ERROR';
    }
  } else {
    logger.warn(`[${statusCode}] ${redactSensitiveLogText(message)}`, { path: req.path });
  }

  const payload = errorResponse(message, errorCode);
  if (err.data !== undefined && err.data !== null) {
    payload.data = err.data;
  }
  const retryAfterSec = Number(err.retryAfterSeconds);
  if (Number.isFinite(retryAfterSec) && retryAfterSec > 0 && !res.getHeader('Retry-After')) {
    res.setHeader('Retry-After', String(Math.ceil(retryAfterSec)));
  }
  res.status(statusCode).json(payload);
};
