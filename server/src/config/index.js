import Joi from 'joi';
import path from 'path';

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
  MAX_FILE_SIZE: Joi.number().default(52428800), // 50MB
  UPLOAD_DIR: Joi.string().default('./uploads'),
  CORS_ORIGIN: Joi.string().default('http://localhost:5173'),
  RATE_LIMIT_WINDOW_MS: Joi.number().default(900000),
  RATE_LIMIT_MAX: Joi.number().default(100),
  AUTH_RATE_LIMIT_WINDOW_MS: Joi.number().default(900000),
  AUTH_RATE_LIMIT_MAX: Joi.number().default(20),
  AI_RATE_LIMIT_WINDOW_MS: Joi.number().default(900000),
  AI_RATE_LIMIT_MAX: Joi.number().default(30),
}).unknown();

const { value: envVars, error } = envVarsSchema.prefs({ errors: { label: 'key' } }).validate(process.env);

if (error) {
  throw new Error(`Config validation error: ${error.message}`);
}

export default {
  env: envVars.NODE_ENV,
  port: envVars.PORT,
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
  },
  upload: {
    maxFileSize: envVars.MAX_FILE_SIZE,
    dir: path.resolve(envVars.UPLOAD_DIR),
  },
  cors: {
    origin: envVars.CORS_ORIGIN,
  },
  rateLimit: {
    windowMs: envVars.RATE_LIMIT_WINDOW_MS,
    max: envVars.RATE_LIMIT_MAX,
    authWindowMs: envVars.AUTH_RATE_LIMIT_WINDOW_MS,
    authMax: envVars.AUTH_RATE_LIMIT_MAX,
    aiWindowMs: envVars.AI_RATE_LIMIT_WINDOW_MS,
    aiMax: envVars.AI_RATE_LIMIT_MAX,
  },
};
