import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import config from './config/index.js';
import { corsOptions } from './config/cors.js';
import { generalLimiter } from './middleware/rateLimitMiddleware.js';
import { errorMiddleware } from './middleware/errorMiddleware.js';
import routes from './routes/index.js';
import ApiError from './utils/ApiError.js';
import { success } from './utils/responseHelper.js';

const app = express();

// Trust proxy strictly from deployment configuration (false by default)
app.set('trust proxy', config.trustProxy);

// Security middleware
app.use(helmet());
app.use(cors(corsOptions));
app.use(generalLimiter);

// Parsing middleware (preserve exact raw body bytes on webhook routes for HMAC verification)
app.use(express.json({
  limit: '2mb',
  verify: (req, _res, buf) => {
    if (req.originalUrl && req.originalUrl.startsWith('/api/webhooks/')) {
      req.rawBody = buf;
    }
  },
}));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Health Check
app.get('/api/health', async (req, res) => {
  let aiServiceStatus = { status: 'unknown' };
  try {
    const { default: aiServiceClient } = await import('./services/aiServiceClient.js');
    aiServiceStatus = await aiServiceClient.health();
  } catch { aiServiceStatus = { status: 'unavailable' }; }
  res.status(200).json(success('Server is healthy', { timestamp: new Date(), aiService: aiServiceStatus }));
});

// API Routes
app.use('/api', routes);

// Unmatched route JSON 404 fallback
app.use((req, res, next) => {
  next(new ApiError(404, 'Route not found', 'ROUTE_NOT_FOUND'));
});

// Global Error Handler
app.use(errorMiddleware);

export default app;
