import Joi from 'joi';
import { isValidLocale, isValidTimeZone } from './timeContext.js';

export const escapeRegex = (value = '') => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const ALLOWED_DOCUMENT_STATUSES = [
  'uploaded',
  'pending',
  'processing',
  'processed',
  'completed',
  'failed',
];

export const ALLOWED_DOCUMENT_CATEGORIES = [
  'Academic',
  'Administrative',
  'Legal',
  'Financial',
  'Finance',
  'Research',
  'Notice',
  'Report',
  'Invoice',
  'Technical',
  'Medical',
  'Other',
];

export const ALLOWED_DOCUMENT_SORT_VALUES = [
  'createdAt',
  '-createdAt',
  'updatedAt',
  '-updatedAt',
  'title',
  '-title',
  'fileSize',
  '-fileSize',
  'status',
  '-status',
];

export const ALLOWED_DOCUMENT_SORT_BY = ['createdAt', 'updatedAt', 'title', 'fileSize', 'status'];
const ALLOWED_DOCUMENT_FILE_TYPE_TOKENS = new Set(['pdf', 'docx', 'txt', 'jpg', 'jpeg', 'png', 'image', 'images']);

// Auth schemas
export const authSchemas = {
  register: Joi.object({
    name: Joi.string().trim().min(2).max(100).required(),
    email: Joi.string().trim().email().required(),
    password: Joi.string().min(8).max(128).required()
  }).unknown(false),
  login: Joi.object({
    email: Joi.string().trim().email().required(),
    password: Joi.string().required()
  }).unknown(false),
  refreshToken: Joi.object({
    refreshToken: Joi.string().trim().min(1).required()
  }).unknown(false),
  logout: Joi.object({
    refreshToken: Joi.string().trim().min(1).optional()
  }).unknown(false),
  forgotPassword: Joi.object({
    email: Joi.string().trim().email().required()
  }).unknown(false),
  resetPassword: Joi.object({
    token: Joi.string().trim().min(16).max(512).required(),
    newPassword: Joi.string().min(8).max(128).required()
  }).unknown(false),
  requestVerification: Joi.object({
    email: Joi.string().trim().email().optional()
  }).unknown(false),
  verifyEmail: Joi.object({
    token: Joi.string().trim().min(16).max(512).required()
  }).unknown(false),
};

// User schemas
export const userSchemas = {
  updateProfile: Joi.object({
    name: Joi.string().trim().min(2).max(100),
    email: Joi.string().trim().email()
  }).min(1).unknown(false),
  changePassword: Joi.object({
    currentPassword: Joi.string().required(),
    newPassword: Joi.string().min(8).max(128).required()
  }).unknown(false)
};

// Shared ObjectId param schema
export const objectIdParamSchema = Joi.object({
  id: Joi.string().regex(/^[0-9a-fA-F]{24}$/).required()
});

// Document schemas
export const documentListQuerySchema = Joi.object({
  status: Joi.string().trim().valid(...ALLOWED_DOCUMENT_STATUSES),
  category: Joi.string().trim().valid(...ALLOWED_DOCUMENT_CATEGORIES),
  fileType: Joi.string()
    .trim()
    .allow('')
    .max(100)
    .custom((value, helpers) => {
      if (!value) return value;
      const tokens = value
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      if (tokens.length === 0 || tokens.some((t) => !ALLOWED_DOCUMENT_FILE_TYPE_TOKENS.has(t))) {
        return helpers.error('any.invalid');
      }
      return tokens.join(',');
    }, 'Allowed document fileType filter')
    .messages({ 'any.invalid': 'Invalid fileType filter' }),
  search: Joi.string().allow('').max(200),
  dateFrom: Joi.date(),
  dateTo: Joi.date(),
  page: Joi.number().integer().min(1).max(10000).default(1),
  limit: Joi.number().integer().min(1).max(100).default(10),
  sort: Joi.string().trim().valid(...ALLOWED_DOCUMENT_SORT_VALUES),
  sortBy: Joi.string().trim().valid(...ALLOWED_DOCUMENT_SORT_BY),
  sortOrder: Joi.string().valid('asc', 'desc'),
}).unknown(false);

export const updateDocumentSchema = Joi.object({
  title: Joi.string().trim().min(1).max(255),
  description: Joi.string().allow('', null).max(1000),
  category: Joi.string().allow('', null).valid(...ALLOWED_DOCUMENT_CATEGORIES, '', null).max(100)
}).min(1).unknown(false);

export const summarizeDocumentSchema = Joi.object({
  max_length: Joi.number().integer().min(50).max(2000)
}).unknown(false);

export const searchQuerySchema = Joi.object({
  q: Joi.string().trim().min(1).max(500).required(),
  type: Joi.string().valid('keyword', 'semantic', 'hybrid').default('hybrid'),
  fileType: Joi.string().allow('').max(100),
  category: Joi.string().allow('').max(100),
  dateFrom: Joi.date(),
  dateTo: Joi.date(),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(10)
}).unknown(false);

export const createChatSessionSchema = Joi.object({
  title: Joi.string().trim().min(1).max(200).default('New Chat'),
  documentId: Joi.string().regex(/^[0-9a-fA-F]{24}$/).allow(null, '')
}).unknown(false);

export const chatMessageSchema = Joi.object({
  question: Joi.string().trim().min(1).max(4000).required(),
  documentIds: Joi.array().items(Joi.string().regex(/^[0-9a-fA-F]{24}$/)),
  timeContext: Joi.object({
    timeZone: Joi.string()
      .trim()
      .max(100)
      .allow('', null)
      .custom((value, helpers) => {
        if (!value) return value;
        if (!isValidTimeZone(value)) {
          return helpers.error('any.invalid');
        }
        return value;
      }, 'IANA timeZone validation')
      .messages({
        'any.invalid': 'Invalid timeZone value'
      }),
    locale: Joi.string()
      .trim()
      .max(35)
      .allow('', null)
      .custom((value, helpers) => {
        if (!value) return value;
        if (!isValidLocale(value)) {
          return helpers.error('any.invalid');
        }
        return value;
      }, 'BCP 47 locale validation')
      .messages({
        'any.invalid': 'Invalid locale value'
      })
  }).unknown(false)
}).unknown(false);

export const updateUserSchema = Joi.object({
  role: Joi.string().valid('user', 'admin'),
  isActive: Joi.boolean()
}).min(1).unknown(false);

export const bulkDeleteUsersSchema = Joi.object({
  userIds: Joi.array()
    .items(Joi.string().trim().regex(/^[0-9a-fA-F]{24}$/))
    .min(1)
    .max(100)
    .required()
}).unknown(false);

export const createFeedbackSchema = Joi.object({
  type: Joi.string().valid('bug', 'ocr_issue', 'feature_request', 'general').required(),
  title: Joi.string().min(3).max(200).required(),
  description: Joi.string().min(5).max(2000).required(),
  documentId: Joi.string().regex(/^[0-9a-fA-F]{24}$/).allow(null, ''),
  metadata: Joi.object({
    clientContext: Joi.alternatives().try(Joi.string().max(500), Joi.object().max(10)),
    pageUrl: Joi.string().max(500),
    customNote: Joi.string().max(500)
  }).unknown(false)
}).unknown(false);

export const updateFeedbackAdminSchema = Joi.object({
  status: Joi.string().valid('open', 'under_review', 'resolved', 'closed'),
  adminNotes: Joi.string().allow('').max(2000),
  duplicateOf: Joi.string().regex(/^[0-9a-fA-F]{24}$/).allow(null, '')
}).min(1).unknown(false);


