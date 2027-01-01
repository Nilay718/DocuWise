class ApiError extends Error {
  constructor(
    statusCode,
    message,
    errorCode = 'INTERNAL_ERROR',
    isOperational = true,
    stack = '',
    data = null,
    retryAfterSeconds = null
  ) {
    super(message);
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.isOperational = isOperational;
    if (retryAfterSeconds !== null && retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = retryAfterSeconds;
    }
    if (data !== null && data !== undefined) {
      this.data = data;
    }
    if (stack) {
      this.stack = stack;
    } else {
      Error.captureStackTrace(this, this.constructor);
    }
  }
}

export default ApiError;
