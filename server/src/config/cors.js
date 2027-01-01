import config, { parseCorsOrigins } from './index.js';
import ApiError from '../utils/ApiError.js';

export const createCorsOptions = (rawOriginOverride = null) => {
  const resolveConfigured = () => {
    const raw = rawOriginOverride !== null
      ? rawOriginOverride
      : (process.env.CORS_ORIGIN ?? config.cors.origin ?? 'http://localhost:5173');
    return parseCorsOrigins(raw);
  };

  return {
    origin: (origin, callback) => {
      // Allow same-origin or non-browser calls that do not send an Origin header
      if (!origin) {
        return callback(null, true);
      }

      const { origins, hasWildcard } = resolveConfigured();
      if (hasWildcard || origins.length === 0) {
        // Never reflect wildcard origins alongside credentials: true
        return callback(new ApiError(403, 'Origin not allowed by CORS', 'CORS_NOT_ALLOWED'));
      }

      let normalizedOrigin;
      try {
        normalizedOrigin = new URL(origin).origin;
      } catch {
        return callback(new ApiError(403, 'Invalid CORS origin', 'CORS_NOT_ALLOWED'));
      }

      if (origins.includes(normalizedOrigin)) {
        return callback(null, true);
      }

      return callback(new ApiError(403, 'Origin not allowed by CORS', 'CORS_NOT_ALLOWED'));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Workspace-Id'],
    credentials: true,
  };
};

export const corsOptions = createCorsOptions();
