import crypto from 'node:crypto';
import config, { isPlaceholderSecret } from '../config/index.js';

const DEV_ONLY_FALLBACK_SEED = 'docuwise-dev-only-email-payload-fallback-key-v1';
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

const resolveEncryptionSecretBytes = (explicitKey = null) => {
  const envName = process.env.NODE_ENV || config.env || 'development';
  const rawKey = String(
    explicitKey ?? process.env.EMAIL_PAYLOAD_ENCRYPTION_KEY ?? config.email?.payloadEncryptionKey ?? ''
  ).trim();

  if (rawKey && !isPlaceholderSecret(rawKey) && rawKey.length >= 32) {
    return crypto.createHash('sha256').update(`docuwise-email-payload-v1:${rawKey}`, 'utf8').digest();
  }

  if (envName === 'production') {
    throw new Error(
      'EMAIL_PAYLOAD_ENCRYPTION_KEY (32+ chars, non-placeholder) is required in production when encrypting email payloads'
    );
  }

  return crypto.createHash('sha256').update(DEV_ONLY_FALLBACK_SEED, 'utf8').digest();
};

/**
 * Encrypts sensitive transient action payload data (e.g. verification or reset URLs)
 * before storing an email job inside Redis/BullMQ.
 */
export const encryptEmailPayload = (plainObj, options = {}) => {
  const key = resolveEncryptionSecretBytes(options.encryptionKey);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  const serialized = JSON.stringify(plainObj ?? {});
  const encrypted = Buffer.concat([cipher.update(serialized, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    v: 1,
    alg: ALGORITHM,
    iv: iv.toString('base64'),
    tag: authTag.toString('base64'),
    data: encrypted.toString('base64'),
  };
};

/**
 * Decrypts AES-256-GCM encrypted email job payloads inside the delivery processor.
 */
export const decryptEmailPayload = (envelope, options = {}) => {
  if (!envelope || typeof envelope !== 'object' || envelope.v !== 1 || envelope.alg !== ALGORITHM) {
    throw new Error('Invalid encrypted email payload envelope');
  }
  const key = resolveEncryptionSecretBytes(options.encryptionKey);
  const iv = Buffer.from(String(envelope.iv || ''), 'base64');
  const authTag = Buffer.from(String(envelope.tag || ''), 'base64');
  const ciphertext = Buffer.from(String(envelope.data || ''), 'base64');

  if (iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH || ciphertext.length === 0) {
    throw new Error('Malformed encrypted email payload parameters');
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8'));
};
