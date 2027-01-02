import crypto from 'node:crypto';

import { TOKEN_PATTERN, TOKEN_PREFIX } from './constants.js';

export interface GeneratedToken {
  token: string;
  keyId: string;
  secretHash: string;
}

export const createIntegrationToken = (): GeneratedToken => {
  const keyId = crypto.randomBytes(16).toString('base64url');
  const secret = crypto.randomBytes(32).toString('base64url');
  return {
    token: `${TOKEN_PREFIX}${keyId}_${secret}`,
    keyId,
    secretHash: crypto.createHash('sha256').update(secret).digest('hex'),
  };
};

export const parseIntegrationToken = (value: string): { keyId: string; secret: string } | null => {
  const match = TOKEN_PATTERN.exec(value);
  if (!match) return null;
  const [, keyId, secret] = match;
  if (!keyId || !secret) return null;
  return { keyId, secret };
};

export const hashIntegrationSecret = (secret: string): string =>
  crypto.createHash('sha256').update(secret).digest('hex');

export const verifyIntegrationSecret = (secret: string, expectedHash: string): boolean => {
  const actual = Buffer.from(hashIntegrationSecret(secret), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
};

export const decodeEncryptionKey = (value: string): Buffer | null => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  let key: Buffer;
  if (/^[0-9a-fA-F]+$/.test(trimmed)) {
    if (trimmed.length % 2 !== 0) return null;
    key = Buffer.from(trimmed, 'hex');
  } else if (/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    key = Buffer.from(trimmed, 'base64url');
  } else if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    key = Buffer.from(trimmed, 'base64');
  } else {
    return null;
  }
  return key.length === 32 ? key : null;
};

export const encryptSecret = (plaintext: string, key: Buffer, aad: string): string => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    'v1',
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join(':');
};

export const decryptSecret = (envelope: string, key: Buffer, aad: string): string => {
  const [version, ivText, tagText, ciphertextText] = envelope.split(':');
  if (version !== 'v1' || !ivText || !tagText || !ciphertextText) {
    throw new Error('Unsupported integration secret envelope');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivText, 'base64url'));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextText, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
};

export const hmacSignature = (secret: string, timestamp: number, rawBody: string): string =>
  `v1=${crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;

export const verifyHmacSignature = (
  secret: string,
  timestamp: number,
  rawBody: string,
  signature: string,
): boolean => {
  const expected = Buffer.from(hmacSignature(secret, timestamp, rawBody));
  const actual = Buffer.from(signature);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
};

export const newWebhookSecret = (): string => crypto.randomBytes(32).toString('base64url');
