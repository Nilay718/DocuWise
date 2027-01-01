import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import User from '../models/User.js';
import workspaceService from '../services/workspaceService.js';

export const printSeedAdminHelp = () => {
  console.log('Usage: npm run seed-admin');
  console.log('Required env vars: SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD, MONGODB_URI');
};

export const seedAdmin = async (argv = []) => {
  if (argv.includes('--help') || argv.includes('-h')) {
    printSeedAdminHelp();
    return { help: true };
  }

  const adminEmail = (process.env.SEED_ADMIN_EMAIL || '').trim();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || '';

  if (!adminEmail || !adminPassword) {
    console.error('Error: SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD environment variables are required.');
    process.exitCode = 1;
    return { seeded: false, reason: 'missing_env' };
  }

  let connected = false;
  try {
    const config = (await import('../config/index.js')).default;
    await mongoose.connect(config.mongoose.url);
    connected = true;
    console.log('Connected to MongoDB');

    const existingAdmin = await User.findOne({ email: adminEmail });

    if (existingAdmin) {
      console.log('Admin user already exists; preserving existing account');
      return { seeded: false, reason: 'exists' };
    }

    const createdAdmin = await User.create({
      name: 'Admin User',
      email: adminEmail,
      passwordHash: adminPassword,
      role: 'admin',
      isActive: true,
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
    });
    await workspaceService.ensurePersonalWorkspace(createdAdmin._id);
    console.log('Admin user created successfully');
    return { seeded: true };
  } catch (error) {
    console.error('Error seeding admin user:', error.message);
    process.exitCode = 1;
    return { seeded: false, error: error.message };
  } finally {
    if (connected) {
      await mongoose.disconnect();
      console.log('Disconnected from MongoDB');
    }
  }
};

const isDirectExecution =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const localEnvPath = path.resolve(__dirname, '../../.env');
  if (fs.existsSync(localEnvPath)) {
    dotenv.config({ path: localEnvPath });
  }
  await seedAdmin(process.argv.slice(2));
}
