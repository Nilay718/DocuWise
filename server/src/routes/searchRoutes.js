import express from 'express';
import searchController from '../controllers/searchController.js';
import { validate } from '../middleware/validationMiddleware.js';
import { aiLimiter } from '../middleware/rateLimitMiddleware.js';
import { searchQuerySchema } from '../utils/validators.js';

const router = express.Router();

router.get('/', validate(searchQuerySchema, 'query'), aiLimiter, searchController.search);

export default router;
