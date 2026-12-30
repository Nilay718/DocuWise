import fs from 'fs';
import path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

export const printMigrateMultilingualHelp = () => {
  console.log('Usage: npm run migrate:multilingual -- [--dry-run] [--no-resume] [--retry-failed] [--no-switch] [--drop-legacy] [--run-id ID] [--concurrency N] [--attempts N]');
};

export const parseReindexCliArgs = (argv = []) => {
  const opts = {
    help: false,
    dryRun: false,
    resume: true,
    retryFailed: false,
    switchAlias: true,
    dropLegacyCollection: false,
    runId: null,
    concurrency: undefined,
    attempts: undefined,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--no-resume') {
      opts.resume = false;
    } else if (arg === '--retry-failed') {
      opts.retryFailed = true;
    } else if (arg === '--no-switch') {
      opts.switchAlias = false;
    } else if (arg === '--drop-legacy') {
      opts.dropLegacyCollection = true;
    } else if (arg === '--run-id' && argv[i + 1]) {
      opts.runId = String(argv[i + 1]).trim();
      i += 1;
    } else if (arg === '--concurrency' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 20) {
        throw new Error('--concurrency must be between 1 and 20');
      }
      opts.concurrency = parsed;
      i += 1;
    } else if (arg === '--attempts' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 10) {
        throw new Error('--attempts must be between 1 and 10');
      }
      opts.attempts = parsed;
      i += 1;
    }
  }

  return opts;
};

export const runMigrateMultilingualCli = async (argv = []) => {
  const cliOpts = parseReindexCliArgs(argv);
  if (cliOpts.help) {
    printMigrateMultilingualHelp();
    return { help: true };
  }

  let closeRedis = null;
  try {
    const config = (await import('../config/index.js')).default;
    const { closeRedisConnections } = await import('../config/redis.js');
    const { runBlueGreenReindexMigration } = await import('../queues/reindexingQueue.js');
    closeRedis = closeRedisConnections;
    await mongoose.connect(config.mongoose.url);

    console.log(`Starting Blue/Green Multilingual Re-Indexing (dryRun=${cliOpts.dryRun}, resume=${cliOpts.resume})...`);
    const summary = await runBlueGreenReindexMigration({
      ...cliOpts,
      onProgress: (ev) => {
        console.log(JSON.stringify(ev));
      },
    });

    console.log('\nMigration Summary:');
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.status === 'failed' ? 1 : 0;
    return summary;
  } catch (err) {
    console.error(`Migration failed: ${err.message}`);
    process.exitCode = 1;
    return null;
  } finally {
    if (closeRedis) {
      await closeRedis().catch(() => {});
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect().catch(() => {});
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
  await runMigrateMultilingualCli(process.argv.slice(2));
}
