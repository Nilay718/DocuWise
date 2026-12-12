import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from '../server/node_modules/dotenv/lib/main.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../server/.env') });

const mongoose = (await import('../server/node_modules/mongoose/index.js')).default;
const User = (await import('../server/src/models/User.js')).default;
const config = (await import('../server/src/config/index.js')).default;

const seedAdmin = async () => {
  const adminEmail = (process.env.SEED_ADMIN_EMAIL || '').trim();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || '';

  if (!adminEmail || !adminPassword) {
    console.error('Error: SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD environment variables are required.');
    process.exitCode = 1;
    return;
  }

  let connected = false;
  try {
    await mongoose.connect(config.mongoose.url);
    connected = true;
    console.log('Connected to MongoDB');

    const existingAdmin = await User.findOne({ email: adminEmail });

    if (existingAdmin) {
      console.log('Admin user already exists; preserving existing account');
    } else {
      await User.create({
        name: 'Admin User',
        email: adminEmail,
        passwordHash: adminPassword,
        role: 'admin',
        isActive: true
      });
      console.log('Admin user created successfully');
    }
  } catch (error) {
    console.error('Error seeding admin user:', error.message);
    process.exitCode = 1;
  } finally {
    if (connected) {
      await mongoose.disconnect();
      console.log('Disconnected from MongoDB');
    }
  }
};

seedAdmin();
