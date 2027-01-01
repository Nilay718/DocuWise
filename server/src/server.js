import 'dotenv/config';
import mongoose from 'mongoose';
import app from './app.js';
import { connectDB } from './config/database.js';
import config from './config/index.js';
import { closeRedisConnections } from './config/redis.js';
import { closeIngestionQueue } from './queues/documentIngestionQueue.js';
import { closeEmailQueue } from './queues/emailQueue.js';
import logger from './utils/logger.js';

const startServer = async () => {
  try {
    await connectDB();

    // Ensure uploads directory exists
    const fs = await import('fs');
    const uploadDir = config.upload?.dir || './uploads';
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
      logger.info(`Created uploads directory: ${uploadDir}`);
    }
    const server = app.listen(config.port, () => {
      logger.info(`Server running on port ${config.port} in ${config.env} mode`);
    });

    let shutdownPromise = null;
    const shutdown = (signal) => {
      if (shutdownPromise) return shutdownPromise;
      shutdownPromise = (async () => {
        logger.info(`${signal} received. Shutting down API server gracefully...`);
        await new Promise((resolve) => server.close(() => resolve()));
        try {
          await closeIngestionQueue();
        } catch (err) {
          logger.error(`Error closing ingestion queue: ${err?.message || 'Unknown error'}`);
        }
        try {
          await closeEmailQueue();
        } catch (err) {
          logger.error(`Error closing email queue: ${err?.message || 'Unknown error'}`);
        }
        try {
          await closeRedisConnections();
        } catch (err) {
          logger.error(`Error closing Redis connections: ${err?.message || 'Unknown error'}`);
        }
        if (mongoose.connection.readyState !== 0) {
          try {
            await mongoose.disconnect();
          } catch (err) {
            logger.error(`Error disconnecting MongoDB: ${err?.message || 'Unknown error'}`);
          }
        }
        logger.info('Process terminated.');
        process.exit(0);
      })();
      return shutdownPromise;
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
    
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();
