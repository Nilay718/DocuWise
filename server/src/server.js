import 'dotenv/config';
import app from './app.js';
import { connectDB } from './config/database.js';
import config from './config/index.js';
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

    // Graceful shutdown
    process.on('SIGTERM', () => {
      logger.info('SIGTERM received. Shutting down gracefully...');
      server.close(() => {
        logger.info('Process terminated.');
        process.exit(0);
      });
    });
    
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();
