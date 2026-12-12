import 'dotenv/config';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from './app.js';
import { connectDB } from './config/database.js';
import config from './config/index.js';
import logger from './utils/logger.js';

const startServer = async () => {
  try {
    let mongoUri = config.mongoose.url;

    // If MongoDB isn't reachable, use in-memory server
    try {
      const mongoose = await import('mongoose');
      await mongoose.default.connect(mongoUri, { serverSelectionTimeoutMS: 3000 });
      await mongoose.default.disconnect();
      logger.info('Using existing MongoDB instance');
    } catch {
      logger.info('Local MongoDB not found. Starting in-memory MongoDB...');
      const mongod = await MongoMemoryServer.create();
      mongoUri = mongod.getUri();
      logger.info(`In-memory MongoDB started at: ${mongoUri}`);

      // Update env for this session
      process.env.MONGODB_URI = mongoUri;
    }

    await connectDB(mongoUri);

    // Ensure uploads directory exists
    const fs = await import('fs');
    const uploadDir = config.upload?.dir || './uploads';
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
      logger.info(`Created uploads directory: ${uploadDir}`);
    }

    // Seed admin user if none exists and env credentials are explicitly configured
    const seedEmail = (process.env.SEED_ADMIN_EMAIL || '').trim();
    const seedPassword = process.env.SEED_ADMIN_PASSWORD || '';
    if (seedEmail && seedPassword) {
      try {
        const User = (await import('./models/User.js')).default;
        const adminCount = await User.countDocuments({ role: 'admin' });
        if (adminCount === 0) {
          await User.create({
            name: 'Admin User',
            email: seedEmail,
            passwordHash: seedPassword,
            role: 'admin',
            isActive: true
          });
          logger.info(`Seeded initial admin account for ${seedEmail}`);
        }
      } catch (e) {
        logger.warn('Could not seed admin user:', e.message);
      }
    }

    const server = app.listen(config.port, () => {
      logger.info(`Server running on http://localhost:${config.port} in ${config.env} mode`);
      logger.info(`Health check: http://localhost:${config.port}/api/health`);
    });

    process.on('SIGTERM', () => {
      logger.info('SIGTERM received. Shutting down...');
      server.close(() => process.exit(0));
    });

  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();
