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
const ALLOWED_DOCUMENT_FILE_TYPE_TOKENS = new Set([
  'pdf', 'docx', 'xlsx', 'pptx', 'txt', 'md', 'csv', 'jpg', 'jpeg', 'png', 'image', 'images',
]);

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
  folder: Joi.string()
    .trim()
    .allow('')
    .max(64)
    .custom((value, helpers) => {
      if (!value) return value;
      const lower = value.toLowerCase();
      if (lower === 'all' || lower === 'unfiled' || /^[0-9a-fA-F]{24}$/.test(value)) {
        return lower === 'all' || lower === 'unfiled' ? lower : value;
      }
      return helpers.error('any.invalid');
    }, 'Allowed document folder filter')
    .messages({ 'any.invalid': 'Invalid folder filter' }),
  tags: Joi.string()
    .trim()
    .allow('')
    .max(600)
    .custom((value, helpers) => {
      if (!value) return value;
      const tokens = value.split(',').map((t) => t.trim()).filter(Boolean);
      if (tokens.length > 20 || tokens.some((t) => !/^[0-9a-fA-F]{24}$/.test(t))) {
        return helpers.error('any.invalid');
      }
      return [...new Set(tokens)].join(',');
    }, 'Allowed document tag filter')
    .messages({ 'any.invalid': 'Invalid tags filter' }),
  tagMode: Joi.string().valid('any', 'all').default('any'),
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
  category: Joi.string().allow('', null).valid(...ALLOWED_DOCUMENT_CATEGORIES, '', null).max(100),
  folderId: Joi.string().regex(/^[0-9a-fA-F]{24}$/).allow(null, ''),
  tagIds: Joi.array().items(Joi.string().regex(/^[0-9a-fA-F]{24}$/)).max(50)
}).min(1).unknown(false);

export const bulkMoveDocumentsSchema = Joi.object({
  documentIds: Joi.array().items(Joi.string().regex(/^[0-9a-fA-F]{24}$/)).min(1).max(100).required(),
  folderId: Joi.string().regex(/^[0-9a-fA-F]{24}$/).allow(null, '').required()
}).unknown(false);

export const bulkTagDocumentsSchema = Joi.object({
  documentIds: Joi.array().items(Joi.string().regex(/^[0-9a-fA-F]{24}$/)).min(1).max(100).required(),
  addTagIds: Joi.array().items(Joi.string().regex(/^[0-9a-fA-F]{24}$/)).max(50).default([]),
  removeTagIds: Joi.array().items(Joi.string().regex(/^[0-9a-fA-F]{24}$/)).max(50).default([])
})
  .custom((value, helpers) => {
    const addCount = Array.isArray(value.addTagIds) ? value.addTagIds.length : 0;
    const remCount = Array.isArray(value.removeTagIds) ? value.removeTagIds.length : 0;
    if (addCount === 0 && remCount === 0) {
      return helpers.error('any.custom');
    }
    return value;
  }, 'At least one tag operation required')
  .messages({ 'any.custom': 'Provide at least one tag to add or remove' })
  .unknown(false);

export const summarizeDocumentSchema = Joi.object({
  max_length: Joi.number().integer().min(50).max(2000),
  force: Joi.boolean().default(false)
}).unknown(false);

export const searchQuerySchema = Joi.object({
  q: Joi.string().trim().min(1).max(500).required(),
  type: Joi.string().valid('keyword', 'semantic', 'hybrid').default('hybrid'),
  fileType: Joi.string().allow('').max(100),
  category: Joi.string().allow('').max(100),
  folder: Joi.string()
    .trim()
    .allow('')
    .max(64)
    .custom((value, helpers) => {
      if (!value) return value;
      const lower = value.toLowerCase();
      if (lower === 'all' || lower === 'unfiled' || /^[0-9a-fA-F]{24}$/.test(value)) {
        return lower === 'all' || lower === 'unfiled' ? lower : value;
      }
      return helpers.error('any.invalid');
    }, 'Allowed search folder filter')
    .messages({ 'any.invalid': 'Invalid folder filter' }),
  tags: Joi.string()
    .trim()
    .allow('')
    .max(600)
    .custom((value, helpers) => {
      if (!value) return value;
      const tokens = value.split(',').map((t) => t.trim()).filter(Boolean);
      if (tokens.length > 20 || tokens.some((t) => !/^[0-9a-fA-F]{24}$/.test(t))) {
        return helpers.error('any.invalid');
      }
      return [...new Set(tokens)].join(',');
    }, 'Allowed search tag filter')
    .messages({ 'any.invalid': 'Invalid tags filter' }),
  dateFrom: Joi.date(),
  dateTo: Joi.date(),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(10)
}).unknown(false);

const ALLOWED_LABEL_COLORS = ['slate', 'blue', 'emerald', 'amber', 'rose', 'violet'];

export const createCollectionSchema = Joi.object({
  name: Joi.string().trim().min(1).max(80).required(),
  description: Joi.string().trim().allow('', null).max(300).default(''),
  color: Joi.string().valid(...ALLOWED_LABEL_COLORS).default('blue')
}).unknown(false);

export const updateCollectionSchema = Joi.object({
  name: Joi.string().trim().min(1).max(80),
  description: Joi.string().trim().allow('', null).max(300),
  color: Joi.string().valid(...ALLOWED_LABEL_COLORS)
}).min(1).unknown(false);

export const createTagSchema = Joi.object({
  name: Joi.string().trim().min(1).max(50).required(),
  color: Joi.string().valid(...ALLOWED_LABEL_COLORS).default('slate')
}).unknown(false);

export const updateTagSchema = Joi.object({
  name: Joi.string().trim().min(1).max(50),
  color: Joi.string().valid(...ALLOWED_LABEL_COLORS)
}).min(1).unknown(false);

const savedSearchFiltersBodySchema = Joi.object({
  fileType: Joi.string().trim().allow('', null).max(100).default(''),
  category: Joi.string().trim().allow('', null).max(100).default(''),
  dateFrom: Joi.date().allow(null, ''),
  dateTo: Joi.date().allow(null, ''),
  folderId: Joi.string().regex(/^[0-9a-fA-F]{24}$/).allow(null, ''),
  unfiledOnly: Joi.boolean().default(false),
  tagIds: Joi.array().items(Joi.string().regex(/^[0-9a-fA-F]{24}$/)).max(20).default([])
}).unknown(false);

export const createSavedSearchSchema = Joi.object({
  name: Joi.string().trim().min(1).max(120).required(),
  query: Joi.string().trim().min(1).max(500).required(),
  searchType: Joi.string().valid('keyword', 'semantic', 'hybrid').default('hybrid'),
  filters: savedSearchFiltersBodySchema.default({})
}).unknown(false);

export const updateSavedSearchSchema = Joi.object({
  name: Joi.string().trim().min(1).max(120),
  query: Joi.string().trim().min(1).max(500),
  searchType: Joi.string().valid('keyword', 'semantic', 'hybrid'),
  filters: savedSearchFiltersBodySchema
}).min(1).unknown(false);

export const createChatSessionSchema = Joi.object({
  title: Joi.string().trim().min(1).max(200).default('New Chat'),
  documentId: Joi.string().regex(/^[0-9a-fA-F]{24}$/).allow(null, ''),
  documentIds: Joi.array().items(Joi.string().regex(/^[0-9a-fA-F]{24}$/)).max(100)
}).unknown(false);

export const updateChatSessionSchema = Joi.object({
  title: Joi.string().trim().min(1).max(200),
  documentIds: Joi.array().items(Joi.string().regex(/^[0-9a-fA-F]{24}$/)).max(100)
}).min(1).unknown(false);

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

export const createStudioDocumentSchema = Joi.object({
  title: Joi.string().trim().min(1).max(200).required(),
  fileType: Joi.string().valid('docx', 'md', 'txt', 'csv', 'xlsx').required(),
  description: Joi.string().trim().allow('').max(1000).default(''),
  folderId: Joi.string().regex(/^[0-9a-fA-F]{24}$/).allow(null, ''),
  htmlContent: Joi.string().allow('').max(2000000),
  markdownContent: Joi.string().allow('').max(2000000),
  textContent: Joi.string().allow('').max(2000000),
  csvData: Joi.object({
    rows: Joi.array().items(Joi.array().items(Joi.alternatives().try(Joi.string().allow(''), Joi.number(), Joi.boolean())).max(100)).max(2000),
    delimiter: Joi.string().valid(',', ';', '\t', '|').default(','),
  }).unknown(false),
  xlsxData: Joi.object({
    sheets: Joi.array().items(
      Joi.object({
        name: Joi.string().trim().min(1).max(31).required(),
        rows: Joi.array().items(Joi.array().items(Joi.alternatives().try(Joi.string().allow(''), Joi.number(), Joi.boolean())).max(100)).max(2000).required(),
      }).unknown(true)
    ).min(1).max(30),
  }).unknown(false),
}).unknown(false);

export const saveRevisionSchema = Joi.object({
  title: Joi.string().trim().min(1).max(200),
  expectedRevisionNumber: Joi.number().integer().min(1),
  changeSummary: Joi.string().trim().allow('').max(300),
  isAutosave: Joi.boolean().default(false),
  truncated: Joi.boolean().default(false),
  confirmTruncatedSave: Joi.boolean().default(false),
  htmlContent: Joi.string().allow('').max(2000000),
  markdownContent: Joi.string().allow('').max(2000000),
  textContent: Joi.string().allow('').max(2000000),
  csvData: Joi.object({
    rows: Joi.array().items(Joi.array().items(Joi.alternatives().try(Joi.string().allow(''), Joi.number(), Joi.boolean())).max(100)).max(2000).required(),
    delimiter: Joi.string().valid(',', ';', '\t', '|').default(','),
  }).unknown(false),
  xlsxData: Joi.object({
    activeSheetIndex: Joi.number().integer().min(0).max(50),
    sheets: Joi.array().items(
      Joi.object({
        name: Joi.string().trim().min(1).max(31).required(),
        rows: Joi.array().items(Joi.array().items(Joi.alternatives().try(Joi.string().allow(''), Joi.number(), Joi.boolean())).max(100)).max(2000).required(),
        truncated: Joi.boolean(),
      }).unknown(true)
    ).min(1).max(30).required(),
  }).unknown(false),
}).unknown(false);

export const restoreRevisionSchema = Joi.object({
  expectedRevisionNumber: Joi.number().integer().min(1),
  changeSummary: Joi.string().trim().allow('').max(300),
}).unknown(false);

export const revisionParamSchema = Joi.object({
  id: Joi.string().regex(/^[0-9a-fA-F]{24}$/).required().messages({
    'string.pattern.base': 'Invalid ID format',
  }),
  revisionNumber: Joi.number().integer().min(1).required(),
});

export const exportDocumentQuerySchema = Joi.object({
  format: Joi.string().valid('docx', 'md', 'txt', 'csv', 'xlsx', 'pdf'),
  includeAnnotations: Joi.string().valid('true', 'false').default('true'),
}).unknown(false);

export const writingAssistSchema = Joi.object({
  documentId: Joi.string().regex(/^[0-9a-fA-F]{24}$/).allow(null, ''),
  documentTitle: Joi.string().trim().allow('', null).max(300),
  action: Joi.string()
    .valid('improve', 'fix_grammar', 'rewrite', 'professional', 'simplify', 'expand', 'summarize', 'translate')
    .required(),
  text: Joi.string().trim().min(1).max(15000).required(),
  targetLanguage: Joi.string().trim().allow('', null).max(60),
  customInstruction: Joi.string().trim().allow('', null).max(300),
}).unknown(false);

const coordinateRectSchema = Joi.object({
  x: Joi.number().min(0).max(1).required(),
  y: Joi.number().min(0).max(1).required(),
  width: Joi.number().min(0.001).max(1).required(),
  height: Joi.number().min(0.001).max(1).required(),
}).unknown(false);

export const createPdfAnnotationSchema = Joi.object({
  pageNumber: Joi.number().integer().min(1).max(5000).required(),
  type: Joi.string().valid('highlight', 'text', 'area').required(),
  color: Joi.string().regex(/^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/).default('#FEF08A'),
  coordinates: Joi.object({
    x: Joi.number().min(0).max(1).required(),
    y: Joi.number().min(0).max(1).required(),
    width: Joi.number().min(0.001).max(1).required(),
    height: Joi.number().min(0.001).max(1).required(),
    rects: Joi.array().items(coordinateRectSchema).max(200),
  }).required().unknown(false),
  selectedText: Joi.string().allow('').max(4000).default(''),
  comment: Joi.string().allow('').max(2000).default(''),
}).unknown(false);

export const updatePdfAnnotationSchema = Joi.object({
  color: Joi.string().regex(/^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/),
  selectedText: Joi.string().allow('').max(4000),
  comment: Joi.string().allow('').max(2000),
  coordinates: Joi.object({
    x: Joi.number().min(0).max(1).required(),
    y: Joi.number().min(0).max(1).required(),
    width: Joi.number().min(0.001).max(1).required(),
    height: Joi.number().min(0.001).max(1).required(),
    rects: Joi.array().items(coordinateRectSchema).max(200),
  }).unknown(false),
}).min(1).unknown(false);

export const annotationParamSchema = Joi.object({
  id: Joi.string().regex(/^[0-9a-fA-F]{24}$/).required().messages({
    'string.pattern.base': 'Invalid ID format',
  }),
  annotationId: Joi.string().regex(/^[0-9a-fA-F]{24}$/).required().messages({
    'string.pattern.base': 'Invalid annotation ID format',
  }),
});


