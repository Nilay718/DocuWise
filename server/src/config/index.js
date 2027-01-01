import Joi from 'joi';
import path from 'path';

export const parseTrustProxy = (rawValue) => {
  if (rawValue === undefined || rawValue === null || rawValue === '') return false;
  if (typeof rawValue === 'boolean') return rawValue;
  if (typeof rawValue === 'number') {
    if (!Number.isInteger(rawValue) || rawValue < 0) {
      throw new Error('Config validation error: TRUST_PROXY number must be a non-negative integer');
    }
    return rawValue;
  }
  const trimmed = String(rawValue).trim();
  const lowered = trimmed.toLowerCase();
  if (lowered === 'false' || lowered === '0' || lowered === 'no') return false;
  if (lowered === 'true' || lowered === 'yes') {
    throw new Error('Config validation error: TRUST_PROXY="true" is unsafe; specify an explicit hop count (e.g., 1) or proxy subnet preset');
  }
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }
  return trimmed;
};

export const parseCorsOrigins = (rawOrigin) => {
  if (typeof rawOrigin !== 'string') return { origins: [], hasWildcard: false, invalidEntries: [] };
  const parts = rawOrigin
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  const origins = [];
  const invalidEntries = [];
  let hasWildcard = false;

  for (const part of parts) {
    if (part === '*' || part.includes('*')) {
      hasWildcard = true;
      continue;
    }
    try {
      const parsed = new URL(part);
      if (
        !['http:', 'https:'].includes(parsed.protocol) ||
        parsed.origin === 'null' ||
        (parsed.pathname && parsed.pathname !== '/') ||
        parsed.search ||
        parsed.hash
      ) {
        invalidEntries.push(part);
        continue;
      }
      origins.push(parsed.origin);
    } catch {
      invalidEntries.push(part);
    }
  }

  return {
    origins: [...new Set(origins)],
    hasWildcard,
    invalidEntries,
  };
};

const PLACEHOLDER_SECRET_PREFIXES = [
  'replace-with-',
  'your-',
  'changeme',
  'change-this',
];

export const isPlaceholderSecret = (value) => {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return false;
  return PLACEHOLDER_SECRET_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(prefix)
  );
};

export const extractEmailAddress = (rawSender = '') => {
  const trimmed = String(rawSender || '').trim();
  if (!trimmed) return '';
  const angleMatch = /^[^<>]*<\s*([^<>\s@]+@[^<>\s@]+\.[^<>\s@]+)\s*>$/.exec(trimmed);
  if (angleMatch) {
    return angleMatch[1].trim().toLowerCase();
  }
  const plainMatch = /^([^\s@]+@[^\s@]+\.[^\s@]+)$/.exec(trimmed);
  return plainMatch ? plainMatch[1].trim().toLowerCase() : '';
};

const isValidHttpUrl = (rawUrl) => {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || isPlaceholderSecret(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return ['http:', 'https:'].includes(parsed.protocol) && Boolean(parsed.hostname);
  } catch {
    return false;
  }
};

export const normalizeHttpBaseUrl = (rawUrl = '') => {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  const parsed = new URL(trimmed);
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error(`Invalid HTTP(S) base URL: ${trimmed}`);
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
};

export const resolveAppBaseUrl = (rawAppBaseUrl, rawCorsOrigin = '', nodeEnv = 'development') => {
  const explicit = String(rawAppBaseUrl ?? '').trim();
  if (explicit) {
    return isValidHttpUrl(explicit) ? normalizeHttpBaseUrl(explicit) : explicit;
  }
  const corsMeta = parseCorsOrigins(rawCorsOrigin);
  if (corsMeta.origins.length > 0) {
    return corsMeta.origins[0];
  }
  return '';
};

export const validateSecurityConfig = (envVarsObj) => {
  const env = envVarsObj.NODE_ENV || 'development';
  const corsMeta = parseCorsOrigins(envVarsObj.CORS_ORIGIN);

  if (corsMeta.hasWildcard) {
    if (env === 'production') {
      throw new Error('Config validation error: CORS_ORIGIN cannot contain wildcard "*" in production');
    }
  }

  const emailProvider = String(envVarsObj.EMAIL_PROVIDER || 'none').trim().toLowerCase();
  const resendWebhookEnabled = Boolean(envVarsObj.RESEND_WEBHOOK_ENABLED);

  if (resendWebhookEnabled) {
    const webhookSecret = String(envVarsObj.RESEND_WEBHOOK_SECRET || '').trim();
    if (!webhookSecret || isPlaceholderSecret(webhookSecret)) {
      throw new Error('Config validation error: RESEND_WEBHOOK_SECRET must be set when RESEND_WEBHOOK_ENABLED=true');
    }
  }

  if (env === 'production') {
    if (!envVarsObj.CORS_ORIGIN || !String(envVarsObj.CORS_ORIGIN).trim()) {
      throw new Error('Config validation error: CORS_ORIGIN must be explicitly configured in production');
    }
    if (corsMeta.invalidEntries.length > 0 || corsMeta.origins.length === 0) {
      throw new Error(`Config validation error: CORS_ORIGIN contains invalid origin(s): ${corsMeta.invalidEntries.join(', ')}`);
    }
    if (!envVarsObj.AI_SERVICE_API_KEY || !String(envVarsObj.AI_SERVICE_API_KEY).trim()) {
      throw new Error('Config validation error: AI_SERVICE_API_KEY must be set and non-empty in production');
    }
    if (isPlaceholderSecret(envVarsObj.AI_SERVICE_API_KEY)) {
      throw new Error('Config validation error: AI_SERVICE_API_KEY cannot use a placeholder value in production');
    }
    if (!envVarsObj.JWT_SECRET || String(envVarsObj.JWT_SECRET).trim().length < 32) {
      throw new Error('Config validation error: JWT_SECRET must be at least 32 characters in production');
    }
    if (isPlaceholderSecret(envVarsObj.JWT_SECRET)) {
      throw new Error('Config validation error: JWT_SECRET cannot use a placeholder value in production');
    }
    if (!envVarsObj.JWT_REFRESH_SECRET || String(envVarsObj.JWT_REFRESH_SECRET).trim().length < 32) {
      throw new Error('Config validation error: JWT_REFRESH_SECRET must be at least 32 characters in production');
    }
    if (isPlaceholderSecret(envVarsObj.JWT_REFRESH_SECRET)) {
      throw new Error('Config validation error: JWT_REFRESH_SECRET cannot use a placeholder value in production');
    }
    if (String(envVarsObj.JWT_SECRET).trim() === String(envVarsObj.JWT_REFRESH_SECRET).trim()) {
      throw new Error('Config validation error: JWT_SECRET and JWT_REFRESH_SECRET must be distinct in production');
    }
    if (emailProvider === 'webhook') {
      if (!isValidHttpUrl(envVarsObj.EMAIL_WEBHOOK_URL)) {
        throw new Error('Config validation error: EMAIL_WEBHOOK_URL must be a valid HTTP(S) URL when EMAIL_PROVIDER=webhook in production');
      }
    }
    if (emailProvider === 'resend') {
      const resendApiKey = String(envVarsObj.RESEND_API_KEY || '').trim();
      if (!resendApiKey || isPlaceholderSecret(resendApiKey)) {
        throw new Error('Config validation error: RESEND_API_KEY must be set and non-placeholder when EMAIL_PROVIDER=resend in production');
      }
      const senderAddr = extractEmailAddress(envVarsObj.EMAIL_FROM);
      if (!senderAddr || senderAddr.endsWith('.local') || senderAddr.endsWith('.invalid')) {
        throw new Error('Config validation error: EMAIL_FROM must be a valid non-.local sender email address when EMAIL_PROVIDER=resend in production');
      }
      if (!isValidHttpUrl(resolveAppBaseUrl(envVarsObj.APP_BASE_URL, envVarsObj.CORS_ORIGIN, env))) {
        throw new Error('Config validation error: APP_BASE_URL must be a valid HTTP(S) URL when EMAIL_PROVIDER=resend in production');
      }
      const queueDriver = String(envVarsObj.QUEUE_DRIVER || 'bullmq').trim().toLowerCase();
      if (queueDriver === 'bullmq') {
        const encKey = String(envVarsObj.EMAIL_PAYLOAD_ENCRYPTION_KEY || '').trim();
        if (!encKey || encKey.length < 32 || isPlaceholderSecret(encKey)) {
          throw new Error('Config validation error: EMAIL_PAYLOAD_ENCRYPTION_KEY must be at least 32 characters and non-placeholder when EMAIL_PROVIDER=resend with QUEUE_DRIVER=bullmq in production');
        }
        if (
          encKey === String(envVarsObj.JWT_SECRET).trim() ||
          encKey === String(envVarsObj.JWT_REFRESH_SECRET).trim() ||
          encKey === String(envVarsObj.AI_SERVICE_API_KEY).trim()
        ) {
          throw new Error('Config validation error: EMAIL_PAYLOAD_ENCRYPTION_KEY must be distinct from JWT_SECRET, JWT_REFRESH_SECRET, and AI_SERVICE_API_KEY');
        }
      }
    }
    if (envVarsObj.APP_BASE_URL && !isValidHttpUrl(envVarsObj.APP_BASE_URL)) {
      throw new Error('Config validation error: APP_BASE_URL must be a valid HTTP(S) URL in production');
    }
    if (envVarsObj.REQUIRE_EMAIL_VERIFICATION === true && emailProvider === 'none') {
      throw new Error('Config validation error: REQUIRE_EMAIL_VERIFICATION=true requires a functional EMAIL_PROVIDER (resend or webhook) in production');
    }
  }

  return corsMeta;
};

export const validateRedisUrl = (rawUrl) => {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('Config validation error: REDIS_URL must be a valid redis:// or rediss:// URL');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Config validation error: REDIS_URL must be a valid redis:// or rediss:// URL');
  }
  if (!['redis:', 'rediss:'].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error('Config validation error: REDIS_URL must be a valid redis:// or rediss:// URL');
  }
  if (parsed.pathname && parsed.pathname !== '/') {
    const dbPart = parsed.pathname.slice(1);
    if (!/^\d+$/.test(dbPart)) {
      throw new Error('Config validation error: REDIS_URL database index in path must be a non-negative integer');
    }
  }
  return trimmed;
};

export const storageEnvSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  STORAGE_DRIVER: Joi.string().valid('local', 's3').default('local'),
  S3_BUCKET: Joi.string().allow('').default(''),
  S3_REGION: Joi.string().trim().min(1).max(64).default('auto'),
  S3_ENDPOINT: Joi.string().allow('').default(''),
  S3_ACCESS_KEY_ID: Joi.string().allow('').default(''),
  S3_SECRET_ACCESS_KEY: Joi.string().allow('').default(''),
  S3_FORCE_PATH_STYLE: Joi.boolean().default(false),
  S3_KEY_PREFIX: Joi.string().allow('').default('documents'),
  S3_TIMEOUT_MS: Joi.number().integer().min(1000).max(300000).default(30000),
}).unknown();

export const validateStorageConfig = (envVarsObj = {}) => {
  const { value: validated, error } = storageEnvSchema
    .prefs({ errors: { label: 'key' } })
    .validate(envVarsObj);

  if (error) {
    throw new Error(`Config validation error: ${error.message}`);
  }

  const driver = validated.STORAGE_DRIVER || 'local';
  const bucket = String(validated.S3_BUCKET || '').trim();
  const region = String(validated.S3_REGION || 'auto').trim() || 'auto';
  const endpoint = String(validated.S3_ENDPOINT || '').trim();
  const accessKeyId = String(validated.S3_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = String(validated.S3_SECRET_ACCESS_KEY || '').trim();
  const rawPrefix = String(validated.S3_KEY_PREFIX || '').trim();

  if (rawPrefix) {
    const cleanPrefix = rawPrefix.replace(/^\/+|\/+$/g, '');
    if (cleanPrefix.includes('..') || /[\0\r\n\\]/.test(cleanPrefix)) {
      throw new Error('Config validation error: S3_KEY_PREFIX contains unsafe path characters');
    }
  }

  if (endpoint) {
    let parsedEndpoint;
    try {
      parsedEndpoint = new URL(endpoint);
    } catch {
      throw new Error('Config validation error: S3_ENDPOINT must be a valid http:// or https:// URL');
    }
    if (!['http:', 'https:'].includes(parsedEndpoint.protocol) || !parsedEndpoint.hostname) {
      throw new Error('Config validation error: S3_ENDPOINT must be a valid http:// or https:// URL');
    }
  }

  if ((accessKeyId && !secretAccessKey) || (!accessKeyId && secretAccessKey)) {
    throw new Error('Config validation error: S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must both be set together');
  }

  if (driver === 's3') {
    if (!bucket) {
      throw new Error('Config validation error: S3_BUCKET must be configured when STORAGE_DRIVER=s3');
    }
    if (endpoint && (!accessKeyId || !secretAccessKey)) {
      throw new Error('Config validation error: S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required when using custom S3_ENDPOINT');
    }
  }

  return {
    STORAGE_DRIVER: driver,
    S3_BUCKET: bucket,
    S3_REGION: region,
    S3_ENDPOINT: endpoint,
    S3_ACCESS_KEY_ID: accessKeyId,
    S3_SECRET_ACCESS_KEY: secretAccessKey,
    S3_FORCE_PATH_STYLE: Boolean(validated.S3_FORCE_PATH_STYLE),
    S3_KEY_PREFIX: rawPrefix.replace(/^\/+|\/+$/g, ''),
    S3_TIMEOUT_MS: validated.S3_TIMEOUT_MS,
  };
};

export const ingestionEnvSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  QUEUE_DRIVER: Joi.string().valid('bullmq', 'inline').default('bullmq'),
  REDIS_URL: Joi.string().allow('').default(''),
  INGESTION_QUEUE_NAME: Joi.string().trim().min(1).max(128).pattern(/^[A-Za-z0-9._-]+$/).default('docuwise-document-ingestion'),
  INGESTION_WORKER_CONCURRENCY: Joi.number().integer().min(1).max(20).default(2),
  INGESTION_JOB_ATTEMPTS: Joi.number().integer().min(1).max(10).default(4),
  INGESTION_BACKOFF_MS: Joi.number().integer().min(500).max(300000).default(5000),
  INGESTION_LOCK_DURATION_MS: Joi.number().integer().min(30000).max(900000).default(180000),
}).unknown();

export const validateIngestionConfig = (envVarsObj = {}) => {
  const { value: validated, error } = ingestionEnvSchema
    .prefs({ errors: { label: 'key' } })
    .validate(envVarsObj);

  if (error) {
    throw new Error(`Config validation error: ${error.message}`);
  }

  const env = validated.NODE_ENV || 'development';
  const rawRedisUrl = String(validated.REDIS_URL || '').trim();

  if (rawRedisUrl) {
    validateRedisUrl(rawRedisUrl);
  }

  if (env === 'production') {
    if (validated.QUEUE_DRIVER !== 'bullmq') {
      throw new Error('Config validation error: QUEUE_DRIVER must be "bullmq" in production');
    }
    if (!rawRedisUrl) {
      throw new Error('Config validation error: REDIS_URL must be explicitly configured in production');
    }
  }

  return {
    ...validated,
    REDIS_URL: rawRedisUrl || 'redis://127.0.0.1:6379',
  };
};

export const validateRateLimitConfig = (envVarsObj = {}, rawEnv = {}) => {
  const env = envVarsObj.NODE_ENV || 'development';
  const configuredStore = String(envVarsObj.RATE_LIMIT_STORE || 'auto').trim().toLowerCase();
  const rawRedisUrl = String(rawEnv.REDIS_URL ?? envVarsObj.REDIS_URL ?? '').trim();

  if (env === 'production') {
    if (configuredStore === 'memory') {
      throw new Error('Config validation error: RATE_LIMIT_STORE cannot be "memory" in production');
    }
    if (!rawRedisUrl) {
      throw new Error('Config validation error: REDIS_URL must be configured for Redis rate limiting in production');
    }
    if (envVarsObj.RATE_LIMIT_AUTH_FAILURE_POLICY === 'fail-open') {
      throw new Error('Config validation error: RATE_LIMIT_AUTH_FAILURE_POLICY cannot be "fail-open" in production');
    }
    if (envVarsObj.RATE_LIMIT_AI_FAILURE_POLICY === 'fail-open') {
      throw new Error('Config validation error: RATE_LIMIT_AI_FAILURE_POLICY cannot be "fail-open" in production');
    }
  }

  let resolvedStore;
  if (configuredStore === 'redis') {
    if (rawRedisUrl) {
      validateRedisUrl(rawRedisUrl);
    } else if (env === 'production') {
      throw new Error('Config validation error: REDIS_URL must be configured when RATE_LIMIT_STORE=redis');
    }
    resolvedStore = 'redis';
  } else if (configuredStore === 'memory') {
    resolvedStore = 'memory';
  } else {
    // auto: require Redis in production; allow Redis-free local test/inline dev without breaking CI
    if (env === 'production') {
      resolvedStore = 'redis';
    } else if (env === 'test') {
      resolvedStore = 'memory';
    } else {
      const hasRedisConfigured = Boolean(rawRedisUrl) || envVarsObj.QUEUE_DRIVER === 'bullmq';
      resolvedStore = hasRedisConfigured ? 'redis' : 'memory';
    }
  }

  const rawPrefix = String(envVarsObj.RATE_LIMIT_REDIS_PREFIX || 'docuwise:rl:').trim();
  const normalizedPrefix = rawPrefix.endsWith(':') ? rawPrefix : `${rawPrefix}:`;

  return {
    store: resolvedStore,
    configuredStore,
    prefix: normalizedPrefix,
    failurePolicy: {
      general: envVarsObj.RATE_LIMIT_GENERAL_FAILURE_POLICY || 'fail-open',
      auth: envVarsObj.RATE_LIMIT_AUTH_FAILURE_POLICY || 'fail-closed',
      ai: envVarsObj.RATE_LIMIT_AI_FAILURE_POLICY || 'fail-closed',
    },
  };
};

const envVarsSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  PORT: Joi.number().default(5000),
  MONGODB_URI: Joi.string().required().description('Mongo DB URL'),
  JWT_SECRET: Joi.string().required().description('JWT Secret Key'),
  JWT_REFRESH_SECRET: Joi.string().required().description('JWT Refresh Secret Key'),
  JWT_ACCESS_EXPIRY: Joi.string().default('15m'),
  JWT_REFRESH_EXPIRY: Joi.string().default('7d'),
  AI_SERVICE_URL: Joi.string().default('http://localhost:8000'),
  AI_SERVICE_API_KEY: Joi.string().allow('').default(''),
  AI_REQUEST_TIMEOUT_MS: Joi.number().integer().min(5000).max(300000).default(90000),
  AI_PROCESS_TIMEOUT_MS: Joi.number().integer().min(10000).max(840000).default(150000),
  MAX_FILE_SIZE: Joi.number().default(52428800), // 50MB
  UPLOAD_DIR: Joi.string().default('./uploads'),
  CORS_ORIGIN: Joi.string().allow('').default('http://localhost:5173'),
  TRUST_PROXY: Joi.alternatives().try(Joi.boolean(), Joi.number().integer().min(0), Joi.string().trim().max(100)).default(false),
  EMAIL_PROVIDER: Joi.string().valid('none', 'webhook', 'resend').default('none'),
  EMAIL_FROM: Joi.string().allow('').default(''),
  EMAIL_REPLY_TO: Joi.string().allow('').default(''),
  EMAIL_WEBHOOK_URL: Joi.string().allow('').default(''),
  EMAIL_WEBHOOK_TOKEN: Joi.string().allow('').default(''),
  RESEND_API_KEY: Joi.string().allow('').default(''),
  RESEND_WEBHOOK_ENABLED: Joi.boolean().default(false),
  RESEND_WEBHOOK_SECRET: Joi.string().allow('').default(''),
  EMAIL_PAYLOAD_ENCRYPTION_KEY: Joi.string().allow('').default(''),
  EMAIL_QUEUE_NAME: Joi.string().trim().min(1).max(128).pattern(/^[A-Za-z0-9._-]+$/).default('docuwise-transactional-email'),
  EMAIL_WORKER_CONCURRENCY: Joi.number().integer().min(1).max(20).default(2),
  EMAIL_JOB_ATTEMPTS: Joi.number().integer().min(1).max(10).default(5),
  EMAIL_BACKOFF_MS: Joi.number().integer().min(500).max(300000).default(5000),
  EMAIL_COOLDOWN_SECONDS: Joi.number().integer().min(0).max(3600).default(60),
  EMAIL_REQUEST_TIMEOUT_MS: Joi.number().integer().min(1000).max(60000).default(10000),
  PASSWORD_RESET_EXPIRY_MINUTES: Joi.number().integer().min(5).max(120).default(15),
  EMAIL_VERIFICATION_EXPIRY_HOURS: Joi.number().integer().min(1).max(168).default(24),
  REQUIRE_EMAIL_VERIFICATION: Joi.boolean().default(false),
  APP_BASE_URL: Joi.string().trim().allow('').default(''),
  RATE_LIMIT_WINDOW_MS: Joi.number().integer().min(1000).default(900000),
  RATE_LIMIT_MAX: Joi.number().integer().min(1).default(1000),
  AUTH_RATE_LIMIT_WINDOW_MS: Joi.number().integer().min(1000).default(900000),
  AUTH_RATE_LIMIT_MAX: Joi.number().integer().min(1).default(20),
  AI_RATE_LIMIT_WINDOW_MS: Joi.number().integer().min(1000).default(900000),
  AI_RATE_LIMIT_MAX: Joi.number().integer().min(1).default(30),
  RATE_LIMIT_STORE: Joi.string().valid('auto', 'redis', 'memory').default('auto'),
  RATE_LIMIT_REDIS_PREFIX: Joi.string().trim().min(1).max(64).pattern(/^[A-Za-z0-9:._-]+$/).default('docuwise:rl:'),
  RATE_LIMIT_GENERAL_FAILURE_POLICY: Joi.string().valid('fail-open', 'fail-closed').default('fail-open'),
  RATE_LIMIT_AUTH_FAILURE_POLICY: Joi.string().valid('fail-closed', 'fail-open').default('fail-closed'),
  RATE_LIMIT_AI_FAILURE_POLICY: Joi.string().valid('fail-closed', 'fail-open').default('fail-closed'),
  QUEUE_DRIVER: Joi.string().valid('bullmq', 'inline').default('bullmq'),
  REDIS_URL: Joi.string().allow('').default(''),
  INGESTION_QUEUE_NAME: Joi.string().trim().min(1).max(128).pattern(/^[A-Za-z0-9._-]+$/).default('docuwise-document-ingestion'),
  INGESTION_WORKER_CONCURRENCY: Joi.number().integer().min(1).max(20).default(2),
  INGESTION_JOB_ATTEMPTS: Joi.number().integer().min(1).max(10).default(4),
  INGESTION_BACKOFF_MS: Joi.number().integer().min(500).max(300000).default(5000),
  INGESTION_LOCK_DURATION_MS: Joi.number().integer().min(30000).max(900000).default(180000),
  STORAGE_DRIVER: Joi.string().valid('local', 's3').default('local'),
  S3_BUCKET: Joi.string().allow('').default(''),
  S3_REGION: Joi.string().trim().min(1).max(64).default('auto'),
  S3_ENDPOINT: Joi.string().allow('').default(''),
  S3_ACCESS_KEY_ID: Joi.string().allow('').default(''),
  S3_SECRET_ACCESS_KEY: Joi.string().allow('').default(''),
  S3_FORCE_PATH_STYLE: Joi.boolean().default(false),
  S3_KEY_PREFIX: Joi.string().allow('').default('documents'),
  S3_TIMEOUT_MS: Joi.number().integer().min(1000).max(300000).default(30000),
}).unknown();

export const buildServerConfig = (rawEnv = process.env) => {
  const { value: envVars, error } = envVarsSchema.prefs({ errors: { label: 'key' } }).validate(rawEnv);

  if (error) {
    throw new Error(`Config validation error: ${error.message}`);
  }

  // Keep isolated NODE_ENV=test runs Redis-free unless QUEUE_DRIVER or REDIS_URL is explicitly configured.
  const effectiveEnvVars = (
    envVars.NODE_ENV === 'test' &&
    rawEnv.QUEUE_DRIVER === undefined &&
    !String(rawEnv.REDIS_URL || '').trim()
  )
    ? { ...envVars, QUEUE_DRIVER: 'inline' }
    : envVars;

  validateSecurityConfig(effectiveEnvVars);
  const ingestionVars = validateIngestionConfig(effectiveEnvVars);
  const storageVars = validateStorageConfig(effectiveEnvVars);
  const rateLimitVars = validateRateLimitConfig(effectiveEnvVars, rawEnv);
  const parsedTrustProxy = parseTrustProxy(effectiveEnvVars.TRUST_PROXY);

  const lockDurationMs = ingestionVars.INGESTION_LOCK_DURATION_MS;
  const maxSafeProcessTimeoutMs = Math.max(10000, lockDurationMs - 15000);
  const explicitProcessTimeout = rawEnv.AI_PROCESS_TIMEOUT_MS !== undefined && String(rawEnv.AI_PROCESS_TIMEOUT_MS).trim() !== '';
  if (explicitProcessTimeout && ingestionVars.QUEUE_DRIVER === 'bullmq' && envVars.AI_PROCESS_TIMEOUT_MS > maxSafeProcessTimeoutMs) {
    throw new Error(
      `Config validation error: AI_PROCESS_TIMEOUT_MS (${envVars.AI_PROCESS_TIMEOUT_MS}) must leave at least 15000ms headroom below INGESTION_LOCK_DURATION_MS (${lockDurationMs})`
    );
  }
  const effectiveProcessTimeoutMs = explicitProcessTimeout
    ? envVars.AI_PROCESS_TIMEOUT_MS
    : (ingestionVars.QUEUE_DRIVER === 'bullmq'
      ? Math.min(envVars.AI_PROCESS_TIMEOUT_MS, maxSafeProcessTimeoutMs)
      : envVars.AI_PROCESS_TIMEOUT_MS);

  return {
    env: envVars.NODE_ENV,
    port: envVars.PORT,
    trustProxy: parsedTrustProxy,
    mongoose: {
      url: envVars.MONGODB_URI,
    },
    jwt: {
      secret: envVars.JWT_SECRET,
      refreshSecret: envVars.JWT_REFRESH_SECRET,
      accessExpiry: envVars.JWT_ACCESS_EXPIRY,
      refreshExpiry: envVars.JWT_REFRESH_EXPIRY,
    },
    aiService: {
      url: envVars.AI_SERVICE_URL,
      apiKey: envVars.AI_SERVICE_API_KEY,
      requestTimeoutMs: envVars.AI_REQUEST_TIMEOUT_MS,
      processTimeoutMs: effectiveProcessTimeoutMs,
    },
    upload: {
      maxFileSize: envVars.MAX_FILE_SIZE,
      dir: path.resolve(envVars.UPLOAD_DIR),
    },
    cors: {
      origin: envVars.CORS_ORIGIN,
    },
    email: {
      provider: envVars.EMAIL_PROVIDER,
      from: envVars.EMAIL_FROM,
      replyTo: envVars.EMAIL_REPLY_TO,
      webhookUrl: envVars.EMAIL_WEBHOOK_URL,
      webhookToken: envVars.EMAIL_WEBHOOK_TOKEN,
      resendApiKey: envVars.RESEND_API_KEY,
      resendWebhookEnabled: Boolean(envVars.RESEND_WEBHOOK_ENABLED),
      resendWebhookSecret: envVars.RESEND_WEBHOOK_SECRET,
      payloadEncryptionKey: envVars.EMAIL_PAYLOAD_ENCRYPTION_KEY,
      queueName: envVars.EMAIL_QUEUE_NAME,
      workerConcurrency: envVars.EMAIL_WORKER_CONCURRENCY,
      jobAttempts: envVars.EMAIL_JOB_ATTEMPTS,
      backoffMs: envVars.EMAIL_BACKOFF_MS,
      cooldownSeconds: envVars.EMAIL_COOLDOWN_SECONDS,
      requestTimeoutMs: envVars.EMAIL_REQUEST_TIMEOUT_MS,
      appBaseUrl: resolveAppBaseUrl(envVars.APP_BASE_URL, envVars.CORS_ORIGIN, envVars.NODE_ENV) || (envVars.NODE_ENV === 'production' ? '' : envVars.CORS_ORIGIN),
    },
    authSecurity: {
      passwordResetExpiryMinutes: envVars.PASSWORD_RESET_EXPIRY_MINUTES,
      emailVerificationExpiryHours: envVars.EMAIL_VERIFICATION_EXPIRY_HOURS,
      requireEmailVerification: Boolean(envVars.REQUIRE_EMAIL_VERIFICATION),
    },
    rateLimit: {
      store: rateLimitVars.store,
      configuredStore: rateLimitVars.configuredStore,
      prefix: rateLimitVars.prefix,
      failurePolicy: rateLimitVars.failurePolicy,
      windowMs: envVars.RATE_LIMIT_WINDOW_MS,
      max: envVars.RATE_LIMIT_MAX,
      authWindowMs: envVars.AUTH_RATE_LIMIT_WINDOW_MS,
      authMax: envVars.AUTH_RATE_LIMIT_MAX,
      aiWindowMs: envVars.AI_RATE_LIMIT_WINDOW_MS,
      aiMax: envVars.AI_RATE_LIMIT_MAX,
    },
    redis: {
      url: ingestionVars.REDIS_URL,
    },
    ingestion: {
      queueDriver: ingestionVars.QUEUE_DRIVER,
      queueName: ingestionVars.INGESTION_QUEUE_NAME,
      workerConcurrency: ingestionVars.INGESTION_WORKER_CONCURRENCY,
      attempts: ingestionVars.INGESTION_JOB_ATTEMPTS,
      backoffMs: ingestionVars.INGESTION_BACKOFF_MS,
      lockDurationMs: ingestionVars.INGESTION_LOCK_DURATION_MS,
    },
    storage: {
      driver: storageVars.STORAGE_DRIVER,
      s3: {
        bucket: storageVars.S3_BUCKET,
        region: storageVars.S3_REGION,
        endpoint: storageVars.S3_ENDPOINT,
        accessKeyId: storageVars.S3_ACCESS_KEY_ID,
        secretAccessKey: storageVars.S3_SECRET_ACCESS_KEY,
        forcePathStyle: storageVars.S3_FORCE_PATH_STYLE,
        keyPrefix: storageVars.S3_KEY_PREFIX,
        timeoutMs: storageVars.S3_TIMEOUT_MS,
      },
    },
  };
};

export default buildServerConfig(process.env);
