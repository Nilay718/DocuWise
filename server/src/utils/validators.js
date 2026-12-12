import Joi from 'joi';
import { isValidLocale, isValidTimeZone } from './timeContext.js';

// Auth schemas
export const authSchemas = {
  register: Joi.object({
    name: Joi.string().min(2).max(100).required(),
    email: Joi.string().email().required(),
    password: Joi.string().min(6).max(128).required()
  }),
  login: Joi.object({
    email: Joi.string().email().required(),
    password: Joi.string().required()
  }),
  refreshToken: Joi.object({
    refreshToken: Joi.string().required()
  })
};

// User schemas
export const userSchemas = {
  updateProfile: Joi.object({
    name: Joi.string().min(2).max(100),
    email: Joi.string().email()
  }),
  changePassword: Joi.object({
    currentPassword: Joi.string().required(),
    newPassword: Joi.string().min(6).max(128).required()
  })
};

// Shared ObjectId param schema
export const objectIdParamSchema = Joi.object({
  id: Joi.string().regex(/^[0-9a-fA-F]{24}$/).required()
});

// Document schemas
export const updateDocumentSchema = Joi.object({
  title: Joi.string().trim().min(1).max(255),
  description: Joi.string().allow('', null).max(1000),
  category: Joi.string().allow('', null).max(100)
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


