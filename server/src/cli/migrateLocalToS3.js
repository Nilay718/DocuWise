import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import Document from '../models/Document.js';
import DocumentRevision from '../models/DocumentRevision.js';

export const printMigrateS3Help = () => {
  console.log('Usage: npm run migrate:local-to-s3 -- [--dry-run] [--delete-local] [--limit N] [--batch-size N] [--owner ID]');
};

export const parseMigrationCliArgs = (argv = []) => {
  const opts = {
    help: false,
    dryRun: false,
    deleteLocal: false,
    limit: null,
    batchSize: 50,
    ownerId: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--delete-local') {
      opts.deleteLocal = true;
    } else if (arg === '--limit' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (!Number.isFinite(parsed) || parsed < 1) {
        throw new Error('--limit must be a positive integer');
      }
      opts.limit = parsed;
      i += 1;
    } else if (arg === '--batch-size' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 500) {
        throw new Error('--batch-size must be between 1 and 500');
      }
      opts.batchSize = parsed;
      i += 1;
    } else if (arg === '--owner' && argv[i + 1]) {
      opts.ownerId = String(argv[i + 1]).trim();
      i += 1;
    }
  }

  return opts;
};

const normalizeEtag = (etag) => String(etag || '').trim().replace(/^"+|"+$/g, '').toLowerCase();

const computeFileHashes = (filePath) => new Promise((resolve, reject) => {
  const md5 = crypto.createHash('md5');
  const sha256 = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  stream.on('data', (chunk) => {
    md5.update(chunk);
    sha256.update(chunk);
  });
  stream.on('error', reject);
  stream.on('end', () => {
    resolve({
      md5: md5.digest('hex').toLowerCase(),
      sha256: sha256.digest('hex').toLowerCase(),
    });
  });
});

export const verifyObjectIdentity = (head, { size, md5, sha256 }) => {
  if (!head?.exists) return { matches: false, reason: 'missing' };
  if (head.contentLength !== null && head.contentLength !== size) {
    return { matches: false, reason: `size mismatch (expected ${size}, got ${head.contentLength})` };
  }
  const remoteSha = head.metadata?.sha256 ? String(head.metadata.sha256).trim().toLowerCase() : null;
  if (remoteSha) {
    if (remoteSha !== sha256) {
      return { matches: false, reason: `sha256 mismatch (expected ${sha256}, got ${remoteSha})` };
    }
    return { matches: true, method: 'sha256' };
  }
  const remoteEtag = normalizeEtag(head.etag);
  if (remoteEtag && /^[0-9a-f]{32}$/.test(remoteEtag)) {
    if (remoteEtag !== md5) {
      return { matches: false, reason: `etag md5 mismatch (expected ${md5}, got ${remoteEtag})` };
    }
    return { matches: true, method: 'etag_md5' };
  }
  return { matches: true, method: 'content_length' };
};

/**
 * Idempotently migrate legacy/local Document records into configured S3-compatible storage.
 */
export const migrateLocalDocumentsToS3 = async (options = {}) => {
  const dryRun = Boolean(options.dryRun);
  const deleteLocal = Boolean(options.deleteLocal);
  const limit = Number.isFinite(options.limit) ? options.limit : null;
  const batchSize = Number.isFinite(options.batchSize) ? options.batchSize : 50;
  const ownerId = options.ownerId ? String(options.ownerId).trim() : null;
  let fallbackConfig = null;
  const getFallbackConfig = async () => {
    if (!fallbackConfig) {
      fallbackConfig = (await import('../config/index.js')).default;
    }
    return fallbackConfig;
  };
  const uploadDir = options.uploadDir || (await getFallbackConfig()).upload?.dir || path.resolve('./uploads');
  const DocumentModel = options.DocumentModel || Document;
  const RevisionModel = options.DocumentRevisionModel || DocumentRevision;
  const { StorageService } = await import('../services/storageService.js');
  const { resolveSafeUploadFilePath } = await import('../utils/deletionHelpers.js');
  const storageService = options.storageService || new StorageService();
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  if (storageService.getDriver() !== 's3') {
    throw new Error('STORAGE_DRIVER must be "s3" with valid S3_BUCKET configuration to run local-to-S3 migration');
  }

  const bucket = options.bucket || storageService._getStorageConfig().s3?.bucket || (await getFallbackConfig()).storage?.s3?.bucket;
  if (!bucket) {
    throw new Error('S3_BUCKET must be configured before migrating local documents');
  }

  const query = {
    $or: [
      { storageProvider: 'local' },
      { storageProvider: { $exists: false } },
      { storageProvider: null },
    ],
  };
  if (ownerId) {
    query.owner = ownerId;
  }

  const summary = {
    dryRun,
    deleteLocal,
    bucket,
    scanned: 0,
    migrated: 0,
    adoptedExistingS3: 0,
    skippedDryRun: 0,
    localFilesDeleted: 0,
    skippedLocalDeleteReferenced: 0,
    failed: 0,
    errors: [],
  };

  let lastId = null;
  while (true) {
    const remaining = limit !== null ? Math.max(0, limit - summary.scanned) : batchSize;
    if (remaining === 0) break;

    const batchQuery = lastId
      ? { $and: [query, { _id: { $gt: lastId } }] }
      : query;

    const batchDocs = await DocumentModel.find(batchQuery)
      .sort({ _id: 1 })
      .limit(Math.min(batchSize, remaining))
      .lean();

    if (!batchDocs.length) break;

    for (const doc of batchDocs) {
      lastId = doc._id;
      summary.scanned += 1;
      const docIdStr = String(doc._id);
      const ownerStr = (doc.owner?._id || doc.owner || '').toString();

      try {
        const safePath = resolveSafeUploadFilePath(doc, uploadDir);
        const stat = await fs.promises.stat(safePath);
        const hashes = await computeFileHashes(safePath);
        const storageKey = storageService.buildObjectKey({
          ownerId: ownerStr,
          storedFilename: doc.storedFilename || path.basename(safePath),
        });

        const existingHead = await storageService.headObject({ storageKey, bucket });
        const existingIdentity = verifyObjectIdentity(existingHead, {
          size: stat.size,
          md5: hashes.md5,
          sha256: hashes.sha256,
        });
        const matchesExistingS3 = existingIdentity.matches;

        if (dryRun) {
          summary.skippedDryRun += 1;
          onProgress?.({
            documentId: docIdStr,
            status: matchesExistingS3 ? 'dry_run_adopt_existing' : 'dry_run_upload',
            storageKey,
            size: stat.size,
            checksumMethod: existingIdentity.method || null,
            scanned: summary.scanned,
          });
          continue;
        }

        if (matchesExistingS3) {
          summary.adoptedExistingS3 += 1;
        } else {
          await storageService.putObjectFromPath({
            localFilePath: safePath,
            storageKey,
            bucket,
            contentType: doc.mimeType || 'application/octet-stream',
            contentLength: stat.size,
            metadata: { sha256: hashes.sha256 },
          });
          const verifiedHead = await storageService.headObject({ storageKey, bucket });
          const verifiedIdentity = verifyObjectIdentity(verifiedHead, {
            size: stat.size,
            md5: hashes.md5,
            sha256: hashes.sha256,
          });
          if (!verifiedIdentity.matches) {
            throw new Error(`Post-upload S3 verification failed for key ${storageKey}: ${verifiedIdentity.reason}`);
          }
        }

        await DocumentModel.updateOne(
          { _id: doc._id },
          {
            $set: {
              storageProvider: 's3',
              storageKey,
              storageBucket: bucket,
              filePath: null,
            },
          }
        );
        summary.migrated += 1;

        if (deleteLocal) {
          let stillReferenced = false;
          const localOrigProvider = doc.originalFile?.storageProvider;
          const origReferencesThisLocal = Boolean(
            doc.originalFile &&
            (!localOrigProvider || localOrigProvider === 'local') &&
            (
              (doc.originalFile.filePath && path.resolve(doc.originalFile.filePath) === path.resolve(safePath)) ||
              (doc.originalFile.storedFilename && doc.originalFile.storedFilename === doc.storedFilename)
            )
          );
          if (origReferencesThisLocal) {
            stillReferenced = true;
          }

          if (!stillReferenced && RevisionModel && typeof RevisionModel.exists === 'function') {
            const revClauses = [];
            if (doc.storedFilename) {
              revClauses.push({ storedFilename: doc.storedFilename });
            }
            if (safePath) {
              revClauses.push({ filePath: safePath }, { filePath: doc.filePath });
            }
            if (revClauses.length > 0) {
              const revRef = await RevisionModel.exists({
                documentId: doc._id,
                storageProvider: { $ne: 's3' },
                $or: revClauses,
              });
              if (revRef) {
                stillReferenced = true;
              }
            }
          }

          if (stillReferenced) {
            summary.skippedLocalDeleteReferenced += 1;
          } else {
            try {
              await fs.promises.unlink(safePath);
              summary.localFilesDeleted += 1;
            } catch (unlinkErr) {
              if (unlinkErr?.code !== 'ENOENT') {
                summary.errors.push({
                  documentId: docIdStr,
                  stage: 'delete_local',
                  error: unlinkErr.message,
                });
              }
            }
          }
        }

        onProgress?.({
          documentId: docIdStr,
          status: matchesExistingS3 ? 'adopted_existing_s3' : 'migrated',
          storageKey,
          size: stat.size,
          scanned: summary.scanned,
        });
      } catch (err) {
        summary.failed += 1;
        summary.errors.push({
          documentId: docIdStr,
          stage: 'migrate',
          error: err.message,
        });
        onProgress?.({
          documentId: docIdStr,
          status: 'failed',
          error: err.message,
          scanned: summary.scanned,
        });
      }
    }
  }

  return summary;
};

export const runMigrateLocalToS3Cli = async (argv = []) => {
  const cliOpts = parseMigrationCliArgs(argv);
  if (cliOpts.help) {
    printMigrateS3Help();
    return { help: true };
  }

  try {
    const { buildServerConfig } = await import('../config/index.js');
    const { StorageService } = await import('../services/storageService.js');
    const runtimeConfig = buildServerConfig(process.env);
    const storageService = new StorageService({ storageConfig: runtimeConfig.storage });

    await mongoose.connect(runtimeConfig.mongoose.url);
    console.log(`Starting local-to-S3 migration (dryRun=${cliOpts.dryRun}, deleteLocal=${cliOpts.deleteLocal})...`);

    const summary = await migrateLocalDocumentsToS3({
      ...cliOpts,
      uploadDir: runtimeConfig.upload.dir,
      storageService,
      onProgress: (ev) => {
        console.log(`[${ev.scanned}] doc=${ev.documentId} status=${ev.status}${ev.storageKey ? ` key=${ev.storageKey}` : ''}${ev.error ? ` error=${ev.error}` : ''}`);
      },
    });

    console.log('\nMigration Summary:');
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.failed > 0 ? 1 : 0;
    return summary;
  } catch (err) {
    console.error(`Migration failed: ${err.message}`);
    process.exitCode = 1;
    return null;
  } finally {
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
  await runMigrateLocalToS3Cli(process.argv.slice(2));
}
