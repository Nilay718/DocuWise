import { errorResponse } from '../utils/responseHelper.js';
import logger from '../utils/logger.js';
import ApiError from '../utils/ApiError.js';

export const errorMiddleware = (err, req, res, next) => {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Internal Server Error';
  let errorCode = err.errorCode || 'INTERNAL_ERROR';

  if (err.name === 'ValidationError') {
    statusCode = 400;
    errorCode = 'VALIDATION_ERROR';
    message = Object.values(err.errors).map(val => val.message).join(', ');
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

  // Log error
  if (statusCode === 500) {
    logger.error(`[500] ${err.message}`, { stack: err.stack, path: req.path });
  } else {
    logger.warn(`[${statusCode}] ${message}`, { path: req.path });
  }

  res.status(statusCode).json(errorResponse(message, errorCode));
};
