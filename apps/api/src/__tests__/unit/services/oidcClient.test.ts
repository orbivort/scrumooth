import http from 'node:http';

import { SignJWT, exportJWK, generateKeyPair, type CryptoKey } from 'jose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import config from '../../../config/index.js';
import {
  exchangeAuthorizationCode,
  resetOidcCachesForTests,
  validateIdToken,
  validateLogoutToken,
} from '../../../services/sso/oidcClient.js';
import { SsoError } from '../../../services/sso/sso.errors.js';

interface MutableSsoConfig {
  enabled: boolean;
  providerId: string;
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  allowInsecureHttp: boolean;
  allowPrivateNetwork: boolean;
  requireVerifiedEmail: boolean;
  clockSkewSeconds: number;
  jwksCacheSeconds: number;
  httpTimeoutMs: number;
  groupsClaim: string;
}

const runtimeConfig = config as unknown as { sso: MutableSsoConfig };
const originalSso = { ...runtimeConfig.sso };

const CLIENT_ID = 'oidc-unit-client';
const CLIENT_SECRET = 'oidc-unit-secret-0123456789abcdef';
const KEY_ID = 'unit-key-1';
const NONCE = 'expected-nonce';
const BACKCHANNEL_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

let issuerUrl = '';
let server: http.Server;
let privateKey: CryptoKey;
let publicJwk: Record<string, unknown>;
let jwksKeys: Record<string, unknown>[] = [];
let tokenResponse: { status: number; contentType: string; body: string } = {
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({ token_type: 'Bearer', id_token: 'id-token' }),
};

const signIdToken = async (overrides: Record<string, unknown> = {}): Promise<string> => {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: issuerUrl,
    aud: CLIENT_ID,
    iat: now,
    exp: now + 300,
    nonce: NONCE,
    sub: 'user-sub-1',
    email: 'User@Example.com',
    email_verified: true,
    ...overrides,
  })
    .setProtectedHeader({ alg: 'RS256', kid: KEY_ID, typ: 'JWT' })
    .sign(privateKey);
};

const signLogoutToken = async (overrides: Record<string, unknown> = {}): Promise<string> => {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: issuerUrl,
    aud: CLIENT_ID,
    iat: now,
    jti: 'logout-jti-1',
    events: { [BACKCHANNEL_EVENT]: {} },
    ...overrides,
  })
    .setProtectedHeader({ alg: 'RS256', kid: KEY_ID, typ: 'logout+jwt' })
    .sign(privateKey);
};

const rawToken = (header: Record<string, unknown>, payload: Record<string, unknown>): string =>
  `${Buffer.from(JSON.stringify(header)).toString('base64url')}.${Buffer.from(
    JSON.stringify(payload),
  ).toString('base64url')}.c2ln`;

const expectSsoErrorCode = async (promise: Promise<unknown>, code: string): Promise<void> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SsoError);
    expect((error as SsoError).code).toBe(code);
    return;
  }
  throw new Error(`Expected SsoError with code ${code}`);
};

describe('oidcClient', () => {
  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    publicJwk = {
      ...(await exportJWK(pair.publicKey)),
      kid: KEY_ID,
      use: 'sig',
      alg: 'RS256',
    };
    jwksKeys = [publicJwk];

    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/.well-known/openid-configuration') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            issuer: issuerUrl,
            authorization_endpoint: `${issuerUrl}/authorize`,
            token_endpoint: `${issuerUrl}/token`,
            jwks_uri: `${issuerUrl}/jwks`,
            end_session_endpoint: `${issuerUrl}/logout`,
            response_types_supported: ['code'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['client_secret_basic'],
          }),
        );
        return;
      }
      if (url.pathname === '/jwks') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ keys: jwksKeys }));
        return;
      }
      if (url.pathname === '/token') {
        res.statusCode = tokenResponse.status;
        res.setHeader('Content-Type', tokenResponse.contentType);
        res.end(tokenResponse.body);
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind mock OIDC server');
    }
    issuerUrl = `http://127.0.0.1:${address.port}`;

    runtimeConfig.sso.enabled = true;
    runtimeConfig.sso.providerId = 'keycloak';
    runtimeConfig.sso.issuerUrl = issuerUrl;
    runtimeConfig.sso.clientId = CLIENT_ID;
    runtimeConfig.sso.clientSecret = CLIENT_SECRET;
    runtimeConfig.sso.redirectUri = 'http://localhost:3000/api/v1/auth/sso/keycloak/callback';
    runtimeConfig.sso.allowInsecureHttp = true;
    runtimeConfig.sso.allowPrivateNetwork = true;
    runtimeConfig.sso.requireVerifiedEmail = true;
    runtimeConfig.sso.clockSkewSeconds = 60;
    runtimeConfig.sso.jwksCacheSeconds = 3600;
    runtimeConfig.sso.httpTimeoutMs = 2000;
    runtimeConfig.sso.groupsClaim = 'groups';
  });

  afterAll(async () => {
    resetOidcCachesForTests();
    Object.assign(runtimeConfig.sso, originalSso);
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  beforeEach(() => {
    resetOidcCachesForTests();
    jwksKeys = [publicJwk];
    tokenResponse = {
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ token_type: 'Bearer', id_token: 'id-token' }),
    };
  });

  afterEach(() => {
    resetOidcCachesForTests();
  });

  describe('validateIdToken', () => {
    it('accepts a valid RS256 token and maps claims', async () => {
      const token = await signIdToken({
        sid: 'session-1',
        given_name: 'Ada',
        family_name: 'Lovelace',
        preferred_username: 'ada',
        locale: 'en',
        groups: ['admins', 'developers', 42],
      });

      const claims = await validateIdToken(token, NONCE);

      expect(claims).toEqual({
        sub: 'user-sub-1',
        sid: 'session-1',
        email: 'user@example.com',
        emailVerified: true,
        givenName: 'Ada',
        familyName: 'Lovelace',
        preferredUsername: 'ada',
        locale: 'en',
        groups: ['admins', 'developers'],
      });
    });

    it('rejects alg none tokens', async () => {
      const token = rawToken(
        { alg: 'none', kid: KEY_ID },
        { iss: issuerUrl, aud: CLIENT_ID, nonce: NONCE, sub: 's', email: 'a@b.co' },
      );
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects HS256 algorithm confusion tokens', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({
        iss: issuerUrl,
        aud: CLIENT_ID,
        iat: now,
        exp: now + 300,
        nonce: NONCE,
        sub: 's',
        email: 'a@b.co',
        email_verified: true,
      })
        .setProtectedHeader({ alg: 'HS256', kid: KEY_ID })
        .sign(new TextEncoder().encode(CLIENT_SECRET));

      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects a token signed by a different key with the same kid', async () => {
      const rogue = await generateKeyPair('RS256');
      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({
        iss: issuerUrl,
        aud: CLIENT_ID,
        iat: now,
        exp: now + 300,
        nonce: NONCE,
        sub: 's',
        email: 'a@b.co',
        email_verified: true,
      })
        .setProtectedHeader({ alg: 'RS256', kid: KEY_ID })
        .sign(rogue.privateKey);

      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it.each([
      ['jwk', { jwk: { kty: 'RSA' } }],
      ['jku', { jku: 'https://evil.example/jwks.json' }],
      ['x5u', { x5u: 'https://evil.example/cert.pem' }],
      ['x5c', { x5c: ['MIIB'] }],
      ['crit', { crit: ['exp'] }],
    ])('rejects tokens with a forbidden %s header', async (_name, extraHeader) => {
      const token = rawToken(
        { alg: 'RS256', kid: KEY_ID, ...extraHeader },
        { iss: issuerUrl, aud: CLIENT_ID, nonce: NONCE, sub: 's', email: 'a@b.co' },
      );
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it.each([
      ['use', { use: 'enc' }],
      ['key_ops', { key_ops: ['sign'] }],
      ['alg', { alg: 'ES256' }],
      ['kty', { kty: 'EC' }],
    ])('rejects a JWK with a mismatched %s', async (_name, override) => {
      jwksKeys = [{ ...publicJwk, ...override }];
      const token = await signIdToken();
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects an unknown kid', async () => {
      const token = await signIdToken();
      jwksKeys = [{ ...publicJwk, kid: 'other-key' }];
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects an invalid issuer', async () => {
      const token = await signIdToken({ iss: 'https://evil.example/issuer' });
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects a token for another audience', async () => {
      const token = await signIdToken({ aud: 'another-client' });
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects a multi-audience token whose azp is not the client', async () => {
      const token = await signIdToken({
        aud: [CLIENT_ID, 'another-client'],
        azp: 'another-client',
      });
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects an expired token', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await signIdToken({ iat: now - 600, exp: now - 300 });
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects a token with a future iat', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await signIdToken({ iat: now + 3600, exp: now + 7200 });
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects a token with an invalid nbf', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await signIdToken({ nbf: now + 3600 });
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects a mismatched nonce', async () => {
      const token = await signIdToken({ nonce: 'other-nonce' });
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects a missing or oversized sub', async () => {
      const missing = await signIdToken({ sub: undefined });
      await expectSsoErrorCode(validateIdToken(missing, NONCE), 'SSO_TOKEN_INVALID');

      const oversized = await signIdToken({ sub: 'a'.repeat(256) });
      await expectSsoErrorCode(validateIdToken(oversized, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects an oversized sid', async () => {
      const token = await signIdToken({ sid: 'a'.repeat(256) });
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects a token with a missing email', async () => {
      const token = await signIdToken({ email: undefined });
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_MISSING_EMAIL');
    });

    it('rejects an unverified email when verification is required', async () => {
      const token = await signIdToken({ email_verified: false });
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_EMAIL_UNVERIFIED');
    });
  });

  describe('validateLogoutToken', () => {
    it('accepts a valid back-channel logout token', async () => {
      const token = await signLogoutToken({ sid: 'session-1' });
      const claims = await validateLogoutToken(token);
      expect(claims).toEqual({ sid: 'session-1', jti: 'logout-jti-1' });
    });

    it('rejects a token with the wrong typ header', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({
        iss: issuerUrl,
        aud: CLIENT_ID,
        iat: now,
        jti: 'jti-1',
        events: { [BACKCHANNEL_EVENT]: {} },
        sid: 'session-1',
      })
        .setProtectedHeader({ alg: 'RS256', kid: KEY_ID, typ: 'JWT' })
        .sign(privateKey);
      await expectSsoErrorCode(validateLogoutToken(token), 'SSO_LOGOUT_TOKEN_INVALID');
    });

    it('rejects a logout token containing a nonce', async () => {
      const token = await signLogoutToken({ sid: 'session-1', nonce: 'n' });
      await expectSsoErrorCode(validateLogoutToken(token), 'SSO_LOGOUT_TOKEN_INVALID');
    });

    it('rejects a logout token without the back-channel event', async () => {
      const token = await signLogoutToken({ sid: 'session-1', events: {} });
      await expectSsoErrorCode(validateLogoutToken(token), 'SSO_LOGOUT_TOKEN_INVALID');
    });

    it('rejects a logout token without sid or sub', async () => {
      const token = await signLogoutToken();
      await expectSsoErrorCode(validateLogoutToken(token), 'SSO_LOGOUT_TOKEN_INVALID');
    });

    it('rejects a logout token with a stale iat', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await signLogoutToken({ sid: 'session-1', iat: now - 3600 });
      await expectSsoErrorCode(validateLogoutToken(token), 'SSO_LOGOUT_TOKEN_INVALID');
    });
  });

  describe('exchangeAuthorizationCode', () => {
    const exchange = () =>
      exchangeAuthorizationCode({
        code: 'auth-code',
        codeVerifier: 'verifier',
        redirectUri: 'http://localhost:3000/callback',
      });

    it('returns the id_token for a valid token response', async () => {
      tokenResponse = {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ token_type: 'Bearer', id_token: 'returned-id-token' }),
      };
      await expect(exchange()).resolves.toBe('returned-id-token');
    });

    it('rejects a non-Bearer token_type', async () => {
      tokenResponse = {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ token_type: 'MAC', id_token: 'returned-id-token' }),
      };
      await expectSsoErrorCode(exchange(), 'SSO_EXCHANGE_FAILED');
    });

    it('rejects a response without an id_token', async () => {
      tokenResponse = {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ token_type: 'Bearer' }),
      };
      await expectSsoErrorCode(exchange(), 'SSO_EXCHANGE_FAILED');
    });

    it('rejects a non-JSON content type', async () => {
      tokenResponse = {
        status: 200,
        contentType: 'text/plain',
        body: JSON.stringify({ token_type: 'Bearer', id_token: 'returned-id-token' }),
      };
      await expectSsoErrorCode(exchange(), 'SSO_EXCHANGE_FAILED');
    });

    it('rejects an oversized response body', async () => {
      tokenResponse = {
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          token_type: 'Bearer',
          id_token: 'x',
          padding: 'a'.repeat(1024 * 1024 + 1),
        }),
      };
      await expectSsoErrorCode(exchange(), 'SSO_EXCHANGE_FAILED');
    });
  });
});
