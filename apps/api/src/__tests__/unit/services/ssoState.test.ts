import crypto from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import config from '../../../config/index.js';
import {
  consumeSsoLoginState,
  constantTimeEqual,
  createSsoLoginState,
  getClearSsoStateCookieOptions,
  getSsoStateCookieName,
  getSsoStateCookieOptions,
  hashSsoState,
  readSsoStateCookie,
} from '../../../services/sso/ssoState.js';
import { SsoError } from '../../../services/sso/sso.errors.js';
import { resolveSsoStateKey } from '../../../utils/ssoKey.js';
import { createMockRequest } from '../../setup/testSetup.js';

interface MutableSsoConfig {
  allowInsecureHttp: boolean;
  providerId: string;
  stateKey: string;
  stateTtlSeconds: number;
}

interface MutableJwtConfig {
  secret: string;
}

const prismaMock = vi.hoisted(() => ({
  ssoLoginState: {
    create: vi.fn(),
    findUnique: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../../../utils/prisma', () => ({
  default: prismaMock,
}));

const runtimeConfig = config as unknown as { sso: MutableSsoConfig; jwt: MutableJwtConfig };
const originalSso = { ...runtimeConfig.sso };

const encryptPayload = (
  payload: unknown,
  stateHash: string,
  provider: string,
): { payloadIv: string; payloadTag: string; payloadCipher: string } => {
  const key = resolveSsoStateKey(config.sso.stateKey, runtimeConfig.jwt.secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`${stateHash}:${provider}`, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return {
    payloadIv: iv.toString('base64url'),
    payloadTag: cipher.getAuthTag().toString('base64url'),
    payloadCipher: encrypted.toString('base64url'),
  };
};

const expectSsoErrorCode = async (promise: Promise<unknown>, code: string): Promise<void> => {
  await expect(promise).rejects.toBeInstanceOf(SsoError);
  await promise.catch((error: SsoError) => {
    expect(error.code).toBe(code);
  });
};

describe('ssoState', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runtimeConfig.sso.providerId = 'keycloak';
    runtimeConfig.sso.stateKey = '';
    runtimeConfig.sso.stateTtlSeconds = 600;
    runtimeConfig.sso.allowInsecureHttp = false;
  });

  afterEach(() => {
    Object.assign(runtimeConfig.sso, originalSso);
  });

  describe('createSsoLoginState', () => {
    it('creates an encrypted state row and returns PKCE values', async () => {
      prismaMock.ssoLoginState.create.mockResolvedValue({});
      const before = Date.now();

      const result = await createSsoLoginState('keycloak', '/backlog');

      expect(result.state).toBeTruthy();
      expect(result.nonce).toBeTruthy();
      expect(result.codeVerifier).toBeTruthy();
      expect(result.codeChallenge).toBe(
        crypto.createHash('sha256').update(result.codeVerifier).digest('base64url'),
      );

      const createArgs = prismaMock.ssoLoginState.create.mock.calls[0]?.[0];
      expect(createArgs.data.stateHash).toBe(hashSsoState(result.state));
      expect(createArgs.data.provider).toBe('keycloak');
      expect(createArgs.data.payloadCipher).toBeTruthy();
      expect(createArgs.data.payloadIv).toBeTruthy();
      expect(createArgs.data.payloadTag).toBeTruthy();
      expect(createArgs.data.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 600_000);
    });
  });

  describe('consumeSsoLoginState', () => {
    it('rejects empty and oversized states before querying', async () => {
      await expectSsoErrorCode(consumeSsoLoginState('', 'keycloak'), 'SSO_STATE_INVALID');
      await expectSsoErrorCode(
        consumeSsoLoginState('a'.repeat(2049), 'keycloak'),
        'SSO_STATE_INVALID',
      );
      expect(prismaMock.ssoLoginState.findUnique).not.toHaveBeenCalled();
    });

    it('rejects a missing, raced, mismatched-provider, or expired state', async () => {
      const state = 'state-1';

      prismaMock.ssoLoginState.findUnique.mockResolvedValueOnce(null);
      await expectSsoErrorCode(consumeSsoLoginState(state, 'keycloak'), 'SSO_STATE_MISSING');

      const row = {
        stateHash: hashSsoState(state),
        provider: 'keycloak',
        expiresAt: new Date(Date.now() + 60_000),
        ...encryptPayload(
          { nonce: 'n', codeVerifier: 'v', redirectPath: '/dashboard' },
          hashSsoState(state),
          'keycloak',
        ),
      };

      prismaMock.ssoLoginState.findUnique.mockResolvedValueOnce(row);
      prismaMock.ssoLoginState.deleteMany.mockResolvedValueOnce({ count: 0 });
      await expectSsoErrorCode(consumeSsoLoginState(state, 'keycloak'), 'SSO_STATE_INVALID');

      prismaMock.ssoLoginState.findUnique.mockResolvedValueOnce(row);
      prismaMock.ssoLoginState.deleteMany.mockResolvedValueOnce({ count: 1 });
      await expectSsoErrorCode(consumeSsoLoginState(state, 'other'), 'SSO_STATE_INVALID');

      prismaMock.ssoLoginState.findUnique.mockResolvedValueOnce({
        ...row,
        expiresAt: new Date(Date.now() - 1),
      });
      prismaMock.ssoLoginState.deleteMany.mockResolvedValueOnce({ count: 1 });
      await expectSsoErrorCode(consumeSsoLoginState(state, 'keycloak'), 'SSO_STATE_EXPIRED');
    });

    it('rejects malformed and undecryptable payloads', async () => {
      const state = 'state-2';
      const stateHash = hashSsoState(state);
      const baseRow = {
        stateHash,
        provider: 'keycloak',
        expiresAt: new Date(Date.now() + 60_000),
      };

      const malformedPayloads: unknown[] = [
        { codeVerifier: 'v', redirectPath: '/dashboard' },
        { nonce: 42, codeVerifier: 'v', redirectPath: '/dashboard' },
        { nonce: 'n', codeVerifier: 'v' },
      ];

      for (const payload of malformedPayloads) {
        prismaMock.ssoLoginState.findUnique.mockResolvedValueOnce({
          ...baseRow,
          ...encryptPayload(payload, stateHash, 'keycloak'),
        });
        prismaMock.ssoLoginState.deleteMany.mockResolvedValueOnce({ count: 1 });
        await expectSsoErrorCode(consumeSsoLoginState(state, 'keycloak'), 'SSO_STATE_INVALID');
      }

      prismaMock.ssoLoginState.findUnique.mockResolvedValueOnce({
        ...baseRow,
        payloadIv: 'bad-iv',
        payloadTag: 'bad-tag',
        payloadCipher: 'bad-cipher',
      });
      prismaMock.ssoLoginState.deleteMany.mockResolvedValueOnce({ count: 1 });
      await expectSsoErrorCode(consumeSsoLoginState(state, 'keycloak'), 'SSO_STATE_INVALID');
    });

    it('decrypts and returns a valid payload', async () => {
      const state = 'state-3';
      const stateHash = hashSsoState(state);
      const payload = { nonce: 'n-1', codeVerifier: 'v-1', redirectPath: '/backlog?x=1' };

      prismaMock.ssoLoginState.findUnique.mockResolvedValueOnce({
        stateHash,
        provider: 'keycloak',
        expiresAt: new Date(Date.now() + 60_000),
        ...encryptPayload(payload, stateHash, 'keycloak'),
      });
      prismaMock.ssoLoginState.deleteMany.mockResolvedValueOnce({ count: 1 });

      await expect(consumeSsoLoginState(state, 'keycloak')).resolves.toEqual(payload);
      expect(prismaMock.ssoLoginState.deleteMany).toHaveBeenCalledWith({
        where: { stateHash },
      });
    });
  });

  describe('constantTimeEqual', () => {
    it('compares equal strings and rejects unequal or different-length strings', () => {
      expect(constantTimeEqual('same', 'same')).toBe(true);
      expect(constantTimeEqual('same', 'diff')).toBe(false);
      expect(constantTimeEqual('short', 'longer')).toBe(false);
    });
  });

  describe('state cookie helpers', () => {
    it('selects secure and insecure cookie settings from config', () => {
      runtimeConfig.sso.allowInsecureHttp = false;
      expect(getSsoStateCookieName()).toBe('__Host-sso_state');
      expect(getSsoStateCookieOptions(60)).toEqual({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 60_000,
      });
      expect(getClearSsoStateCookieOptions()).toEqual({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 0,
      });

      runtimeConfig.sso.allowInsecureHttp = true;
      expect(getSsoStateCookieName()).toBe('sso_state');
      expect(getSsoStateCookieOptions(60).secure).toBe(false);
      expect(getClearSsoStateCookieOptions().secure).toBe(false);
    });

    it('parses a single valid state cookie', () => {
      runtimeConfig.sso.allowInsecureHttp = true;
      const req = createMockRequest({
        headers: { cookie: `other=1; sso_state=${encodeURIComponent('state value')}` },
      });
      expect(readSsoStateCookie(req as never)).toBe('state value');
    });

    it('handles malformed cookie segments and percent-encoding failures', () => {
      runtimeConfig.sso.allowInsecureHttp = true;
      expect(
        readSsoStateCookie(
          createMockRequest({
            headers: { cookie: 'novalue; =empty; sso_state=%E0%A4%A' },
          }) as never,
        ),
      ).toBe('%E0%A4%A');
    });

    it('rejects missing, empty, or duplicated state cookies', () => {
      runtimeConfig.sso.allowInsecureHttp = true;
      expect(readSsoStateCookie(createMockRequest({ headers: {} }) as never)).toBeNull();
      expect(
        readSsoStateCookie(createMockRequest({ headers: { cookie: 'sso_state=' } }) as never),
      ).toBeNull();
      expect(
        readSsoStateCookie(
          createMockRequest({ headers: { cookie: 'sso_state=a; sso_state=b' } }) as never,
        ),
      ).toBeNull();
    });
  });
});
