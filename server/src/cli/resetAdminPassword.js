import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import User from '../models/User.js';
import RefreshToken from '../models/RefreshToken.js';

const DEFAULT_ADMIN_EMAIL = 'admin@docuwise.com';
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

export const printResetAdminHelp = () => {
  console.log('Usage: npm run reset-admin-password -- [--email=<admin@example.com>]');
  console.log('Prompts interactively (hidden input) before resetting an existing admin password.');
};

const createPromptReader = () => {
  if (process.stdin.isTTY) {
    return {
      readLine: (promptText, { hidden = false } = {}) =>
        new Promise((resolve, reject) => {
          process.stdout.write(promptText);
          let value = '';
          let done = false;

          const cleanup = () => {
            if (done) return;
            done = true;
            process.stdin.removeListener('data', onData);
            if (typeof process.stdin.setRawMode === 'function') {
              process.stdin.setRawMode(false);
            }
            process.stdin.pause();
          };

          const onData = (chunk) => {
            for (const ch of chunk) {
              if (ch === '\u0003') {
                cleanup();
                process.stdout.write('\n');
                reject(new Error('Operation cancelled by user.'));
                return;
              }
              if (ch === '\r' || ch === '\n') {
                cleanup();
                process.stdout.write('\n');
                resolve(value);
                return;
              }
              if (ch === '\u0008' || ch === '\u007f') {
                if (value.length > 0) {
                  const chars = [...value];
                  chars.pop();
                  value = chars.join('');
                  if (!hidden) {
                    process.stdout.write('\b \b');
                  }
                }
                continue;
              }
              if (ch < ' ') {
                continue;
              }
              value += ch;
              if (!hidden) {
                process.stdout.write(ch);
              }
            }
          };

          process.stdin.setEncoding('utf8');
          if (typeof process.stdin.setRawMode === 'function') {
            process.stdin.setRawMode(true);
          }
          process.stdin.resume();
          process.stdin.on('data', onData);
        }),
      close: () => {},
    };
  }

  const pendingLines = [];
  let buffer = '';
  let ended = false;
  let waiter = null;

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    const parts = buffer.split(/\r?\n/);
    buffer = parts.pop() ?? '';
    for (const line of parts) {
      pendingLines.push(line);
    }
    if (waiter && pendingLines.length > 0) {
      const resolveWaiter = waiter;
      waiter = null;
      resolveWaiter(pendingLines.shift());
    }
  });
  process.stdin.on('end', () => {
    ended = true;
    if (buffer.length > 0) {
      pendingLines.push(buffer);
      buffer = '';
    }
    if (waiter) {
      const resolveWaiter = waiter;
      waiter = null;
      resolveWaiter(pendingLines.shift() ?? null);
    }
  });
  process.stdin.resume();

  return {
    readLine: async (promptText) => {
      process.stdout.write(promptText);
      if (pendingLines.length > 0) {
        process.stdout.write('\n');
        return pendingLines.shift();
      }
      if (ended) {
        process.stdout.write('\n');
        return null;
      }
      const line = await new Promise((resolve) => {
        waiter = resolve;
      });
      process.stdout.write('\n');
      return line;
    },
    close: () => {
      process.stdin.pause();
    },
  };
};

export const parseTargetEmail = (argv = []) => {
  for (const arg of argv) {
    if (arg.startsWith('--email=')) {
      return arg.slice('--email='.length).trim().toLowerCase();
    }
  }
  return DEFAULT_ADMIN_EMAIL;
};

export const resetAdminPassword = async (argv = []) => {
  if (argv.includes('--help') || argv.includes('-h')) {
    printResetAdminHelp();
    return;
  }

  const targetEmail = parseTargetEmail(argv);
  if (!targetEmail) {
    console.error('Error: A valid target admin email is required.');
    process.exitCode = 1;
    return;
  }

  const prompt = createPromptReader();
  let connected = false;

  try {
    const config = (await import('../config/index.js')).default;
    await mongoose.connect(config.mongoose.url);
    connected = true;
    console.log(`Connected to MongoDB database: ${mongoose.connection.name}`);

    const adminUser = await User.findOne({ email: targetEmail });
    if (!adminUser) {
      console.error(`Error: Account "${targetEmail}" was not found. No changes were made.`);
      process.exitCode = 1;
      return;
    }

    if (adminUser.role !== 'admin') {
      console.error(`Error: Account "${targetEmail}" does not have role "admin" (found "${adminUser.role}"). No changes were made.`);
      process.exitCode = 1;
      return;
    }

    console.log(`Target account: ${adminUser.email} (role: ${adminUser.role}, isActive: ${adminUser.isActive})`);
    if (!adminUser.isActive) {
      console.warn('Warning: This admin account currently has isActive=false.');
    }

    const newPassword = await prompt.readLine('Enter new password (input hidden): ', { hidden: true });
    if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > MAX_PASSWORD_LENGTH) {
      console.error(`Error: Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters. No changes were made.`);
      process.exitCode = 1;
      return;
    }

    const confirmPassword = await prompt.readLine('Confirm new password (input hidden): ', { hidden: true });
    if (newPassword !== confirmPassword) {
      console.error('Error: Passwords do not match. No changes were made.');
      process.exitCode = 1;
      return;
    }

    const confirmation = await prompt.readLine(
      `Confirm password reset for ${adminUser.email} on database "${mongoose.connection.name}"? Type "yes" to proceed: `,
      { hidden: false }
    );

    if (typeof confirmation !== 'string' || confirmation.trim().toLowerCase() !== 'yes') {
      console.log('Password reset cancelled. No changes were made.');
      process.exitCode = 1;
      return;
    }

    adminUser.passwordHash = newPassword;
    adminUser.tokenVersion = (adminUser.tokenVersion ?? 0) + 1;
    await adminUser.save();
    await RefreshToken.deleteMany({ user: adminUser._id });

    console.log(`Password updated successfully for ${adminUser.email}. All existing sessions revoked.`);
  } catch (error) {
    console.error(`Error resetting admin password: ${error.message}`);
    process.exitCode = 1;
  } finally {
    prompt.close();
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
  await resetAdminPassword(process.argv.slice(2));
}
