import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { corsOptions } from './config/cors.js';
import { generalLimiter } from './middleware/rateLimitMiddleware.js';
import { errorMiddleware } from './middleware/errorMiddleware.js';
import routes from './routes/index.js';
import { success } from './utils/responseHelper.js';

const app = express();

// Security middleware
app.use(helmet());
app.use(cors(corsOptions));
app.use(generalLimiter);

// Parsing middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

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

// Global Error Handler
app.use(errorMiddleware);

export default app;
