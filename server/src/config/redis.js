import IORedis from 'ioredis';
import config, { validateRedisUrl } from './index.js';
import logger from '../utils/logger.js';

const managedClients = new Set();
let sharedClient = null;
let rateLimitClient = null;

/**
 * Parses a validated redis:// or rediss:// URL into explicit IORedis/BullMQ options.
 * Always enforces `maxRetriesPerRequest: null` as required by BullMQ.
 */
export const parseRedisConnectionOptions = (redisUrl = config.redis.url, overrides = {}) => {
  const safeUrl = validateRedisUrl(redisUrl);
  const parsed = new URL(safeUrl);

  const dbSegment = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.slice(1) : '';
  const options = {
    host: parsed.hostname,
    port: parsed.port ? Number.parseInt(parsed.port, 10) : 6379,
    enableReadyCheck: false,
    ...overrides,
    maxRetriesPerRequest: null,
  };

  if (parsed.username) {
    options.username = decodeURIComponent(parsed.username);
  }
  if (parsed.password) {
    options.password = decodeURIComponent(parsed.password);
  }
  if (dbSegment) {
    options.db = Number.parseInt(dbSegment, 10);
  }
  if (parsed.protocol === 'rediss:' && !options.tls) {
    options.tls = {};
  }

  return options;
};

/**
 * Creates a tracked IORedis client lazily without auto-connecting at module import time.
 */
export const createRedisClient = ({
  name = 'default',
  redisUrl = config.redis.url,
  ClientClass = IORedis,
  ...overrides
} = {}) => {
  const safeOverrides = { ...overrides };
  delete safeOverrides.forceMaxRetries;
  const connectionOptions = parseRedisConnectionOptions(redisUrl, safeOverrides);
  if (overrides.forceMaxRetries !== undefined) {
    connectionOptions.maxRetriesPerRequest = overrides.forceMaxRetries;
  }
  const client = new ClientClass(connectionOptions);

  client.on('error', (err) => {
    logger.error(`Redis client (${name}) error: ${err?.message || 'Unknown error'}`);
  });
  client.on('end', () => {
    managedClients.delete(client);
    if (sharedClient === client) {
      sharedClient = null;
    }
    if (rateLimitClient === client) {
      rateLimitClient = null;
    }
  });

  managedClients.add(client);
  return client;
};

/**
 * Returns a shared non-blocking client for short metadata/tombstone commands.
 * BullMQ Workers and blocking consumers should call `createRedisClient` separately.
 */
export const getSharedRedisClient = (options = {}) => {
  if (!sharedClient || sharedClient.status === 'end') {
    sharedClient = createRedisClient({ name: 'shared', ...options });
  }
  return sharedClient;
};

/**
 * Returns a shared fail-fast non-blocking Redis client for rate limiting.
 * Disables offline queueing and caps command/connect waits so Redis outages
 * never stall HTTP handlers waiting on rate-limit checks.
 */
export const getRateLimitRedisClient = (options = {}) => {
  const { reuseSingleton = true, ...clientOptions } = options;
  if (reuseSingleton && rateLimitClient && rateLimitClient.status !== 'end') {
    return rateLimitClient;
  }

  const client = createRedisClient({
    name: clientOptions.name || 'rate-limit',
    enableOfflineQueue: false,
    connectTimeout: 2000,
    commandTimeout: 2000,
    forceMaxRetries: 1,
    ...clientOptions,
  });

  if (reuseSingleton) {
    rateLimitClient = client;
  }
  return client;
};

/**
 * Gracefully shuts down all managed Redis clients with a bounded timeout,
 * falling back to `disconnect()` so stalled sockets do not block shutdown.
 */
export const closeRedisConnections = async ({ timeoutMs = 5000 } = {}) => {
  const clients = [...managedClients];
  sharedClient = null;
  rateLimitClient = null;
  managedClients.clear();

  await Promise.all(
    clients.map(async (client) => {
      if (!client || client.status === 'end') return;
      let timer = null;
      try {
        await Promise.race([
          (async () => {
            if (typeof client.quit === 'function') {
              await client.quit();
            }
            if (client.status !== 'end' && typeof client.once === 'function') {
              await new Promise((resolve) => client.once('end', resolve));
            }
          })(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Redis quit timeout')), timeoutMs);
          }),
        ]);
      } catch {
        try {
          if (typeof client.disconnect === 'function') {
            client.disconnect();
          }
        } catch {
          // Ignore secondary disconnect failures during shutdown
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    })
  );
};
