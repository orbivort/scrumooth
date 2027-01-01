import crypto from 'node:crypto';

import type { Request } from 'express';

import config from '../../config/index.js';
import prisma from '../../utils/prisma.js';
import { resolveSsoStateKey } from '../../utils/ssoKey.js';

import { createSsoError } from './sso.errors.js';

export interface SsoStatePayload {
  nonce: string;
  codeVerifier: string;
  redirectPath: string;
}

export interface SsoLoginStart {
  state: string;
  nonce: string;
  codeVerifier: string;
  codeChallenge: string;
}

const STATE_COOKIE_NAME_SECURE = '__Host-sso_state';
const STATE_COOKIE_NAME_INSECURE = 'sso_state';

export const hashSsoState = (state: string): string =>
  crypto.createHash('sha256').update(state).digest('hex');

const randomToken = (): string => crypto.randomBytes(32).toString('base64url');

const getStateKey = (): Buffer => resolveSsoStateKey(config.sso.stateKey, config.jwt.secret);

const buildAad = (stateHash: string, provider: string): Buffer =>
  Buffer.from(`${stateHash}:${provider}`, 'utf8');

const encryptPayload = (
  payload: SsoStatePayload,
  stateHash: string,
  provider: string,
): { iv: string; tag: string; cipher: string } => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getStateKey(), iv);
  cipher.setAAD(buildAad(stateHash, provider));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return {
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    cipher: encrypted.toString('base64url'),
  };
};

const decryptPayload = (
  row: {
    stateHash: string;
    provider: string;
    payloadIv: string;
    payloadTag: string;
    payloadCipher: string;
  },
  provider: string,
): SsoStatePayload => {
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getStateKey(),
      Buffer.from(row.payloadIv, 'base64url'),
    );
    decipher.setAAD(buildAad(row.stateHash, provider));
    decipher.setAuthTag(Buffer.from(row.payloadTag, 'base64url'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(row.payloadCipher, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(plaintext) as Partial<SsoStatePayload>;
    if (
      typeof parsed.nonce !== 'string' ||
      typeof parsed.codeVerifier !== 'string' ||
      typeof parsed.redirectPath !== 'string'
    ) {
      throw new Error('Malformed state payload');
    }
    return {
      nonce: parsed.nonce,
      codeVerifier: parsed.codeVerifier,
      redirectPath: parsed.redirectPath,
    };
  } catch {
    throw createSsoError('SSO_STATE_INVALID', 400);
  }
};

export const createSsoLoginState = async (
  provider: string,
  redirectPath: string,
): Promise<SsoLoginStart> => {
  const state = randomToken();
  const nonce = randomToken();
  const codeVerifier = randomToken();
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const stateHash = hashSsoState(state);
  const encrypted = encryptPayload({ nonce, codeVerifier, redirectPath }, stateHash, provider);
  const expiresAt = new Date(Date.now() + config.sso.stateTtlSeconds * 1000);

  await prisma.ssoLoginState.create({
    data: {
      stateHash,
      provider,
      payloadIv: encrypted.iv,
      payloadTag: encrypted.tag,
      payloadCipher: encrypted.cipher,
      expiresAt,
    },
  });

  return { state, nonce, codeVerifier, codeChallenge };
};

export const consumeSsoLoginState = async (
  state: string,
  provider: string,
): Promise<SsoStatePayload> => {
  if (!state || state.length > 2048) {
    throw createSsoError('SSO_STATE_INVALID', 400);
  }

  const stateHash = hashSsoState(state);
  const row = await prisma.ssoLoginState.findUnique({ where: { stateHash } });
  if (!row) {
    throw createSsoError('SSO_STATE_MISSING', 400);
  }

  const deleted = await prisma.ssoLoginState.deleteMany({ where: { stateHash } });
  if (deleted.count !== 1) {
    throw createSsoError('SSO_STATE_INVALID', 400);
  }

  if (row.provider !== provider) {
    throw createSsoError('SSO_STATE_INVALID', 400);
  }

  if (row.expiresAt < new Date()) {
    throw createSsoError('SSO_STATE_EXPIRED', 400);
  }

  return decryptPayload(row, provider);
};

export const constantTimeEqual = (left: string, right: string): boolean => {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  if (leftBuffer.length !== rightBuffer.length) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
};

export const getSsoStateCookieName = (): string =>
  config.sso.allowInsecureHttp ? STATE_COOKIE_NAME_INSECURE : STATE_COOKIE_NAME_SECURE;

export const getSsoStateCookieOptions = (maxAgeSeconds: number) => ({
  httpOnly: true,
  secure: !config.sso.allowInsecureHttp,
  sameSite: 'lax' as const,
  path: '/',
  maxAge: maxAgeSeconds * 1000,
});

export const getClearSsoStateCookieOptions = () => ({
  httpOnly: true,
  secure: !config.sso.allowInsecureHttp,
  sameSite: 'lax' as const,
  path: '/',
  maxAge: 0,
});

const parseCookieHeader = (header: string | undefined): Array<{ name: string; value: string }> => {
  if (!header) return [];
  return header.split(';').flatMap((part) => {
    const separator = part.indexOf('=');
    if (separator === -1) return [];
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (!name) return [];
    try {
      return [{ name, value: decodeURIComponent(value) }];
    } catch {
      return [{ name, value }];
    }
  });
};

/**
 * Reads the browser-bound state cookie. A missing or duplicated cookie is
 * treated as invalid so a sibling subdomain cannot shadow the legitimate value.
 */
export const readSsoStateCookie = (req: Request): string | null => {
  const name = getSsoStateCookieName();
  const matches = parseCookieHeader(req.headers.cookie).filter((cookie) => cookie.name === name);
  if (matches.length !== 1) return null;
  const value = matches[0]?.value;
  return value && value.length > 0 ? value : null;
};
