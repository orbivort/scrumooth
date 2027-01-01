import http from 'node:http';

import { SignJWT, exportJWK, generateKeyPair, type CryptoKey } from 'jose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import config from '../../../config/index.js';
import {
  buildEndSessionUrl,
  exchangeAuthorizationCode,
  getJwks,
  getOidcDiscovery,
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
  endSessionEndpointEnabled?: boolean;
}

interface MockOverride {
  status?: number;
  contentType?: string | null;
  body?: string;
  destroy?: boolean;
  delayMs?: number;
  headers?: Record<string, string>;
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
let discoveryOverride: MockOverride | null = null;
let jwksOverride: MockOverride | null = null;
let tokenOverride: MockOverride | null = null;

const applyOverride = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  override: MockOverride,
) => {
  if (override.destroy) {
    req.socket.destroy();
    return;
  }
  const send = () => {
    if (res.destroyed) return;
    res.statusCode = override.status ?? 200;
    if (override.contentType !== null) {
      res.setHeader('Content-Type', override.contentType ?? 'application/json');
    }
    for (const [name, value] of Object.entries(override.headers ?? {})) {
      res.setHeader(name, value);
    }
    if (override.body !== undefined) {
      res.end(override.body);
    } else {
      res.end();
    }
  };
  if (override.delayMs) {
    setTimeout(send, override.delayMs);
  } else {
    send();
  }
};

const defaultDiscovery = (): Record<string, unknown> => ({
  issuer: issuerUrl,
  authorization_endpoint: `${issuerUrl}/authorize`,
  token_endpoint: `${issuerUrl}/token`,
  jwks_uri: `${issuerUrl}/jwks`,
  end_session_endpoint: `${issuerUrl}/logout`,
  response_types_supported: ['code'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['client_secret_basic'],
});

const setDiscovery = (overrides: Record<string, unknown> = {}): void => {
  discoveryOverride = {
    body: JSON.stringify({ ...defaultDiscovery(), ...overrides }),
  };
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
        if (discoveryOverride) {
          applyOverride(req, res, discoveryOverride);
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(defaultDiscovery()));
        return;
      }
      if (url.pathname === '/jwks') {
        if (jwksOverride) {
          applyOverride(req, res, jwksOverride);
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ keys: jwksKeys }));
        return;
      }
      if (url.pathname === '/token') {
        if (tokenOverride) {
          applyOverride(req, res, tokenOverride);
          return;
        }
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
    discoveryOverride = null;
    jwksOverride = null;
    tokenOverride = null;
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

    it('uses client_secret_post when the IdP only advertises post auth', async () => {
      setDiscovery({ token_endpoint_auth_methods_supported: ['client_secret_post'] });
      await expect(exchange()).resolves.toBe('id-token');
    });

    it('defaults to basic auth when auth methods are omitted', async () => {
      setDiscovery({ token_endpoint_auth_methods_supported: undefined });
      await expect(exchange()).resolves.toBe('id-token');
    });

    it.each([
      ['redirect', { status: 302, headers: { Location: '/token' }, body: '' }],
      ['server error', { status: 500, body: 'upstream failed' }],
      ['missing content type', { contentType: null, body: '{}' }],
      ['non-json content type', { contentType: 'text/plain', body: 'ok' }],
      ['invalid json', { body: '{not-json' }],
      ['null json body', { body: 'null' }],
      ['no response body', { status: 204 }],
      ['destroyed connection', { destroy: true }],
    ] as const)('rejects a token response with %s', async (_name, override) => {
      tokenOverride = override as MockOverride;
      await expectSsoErrorCode(exchange(), 'SSO_EXCHANGE_FAILED');
    });

    it('rejects non-numeric expires_in and incomplete token responses', async () => {
      tokenOverride = {
        body: JSON.stringify({ token_type: 'Bearer', id_token: 'id', expires_in: '300' }),
      };
      await expectSsoErrorCode(exchange(), 'SSO_EXCHANGE_FAILED');

      tokenOverride = { body: JSON.stringify({ token_type: 'Bearer', id_token: '' }) };
      await expectSsoErrorCode(exchange(), 'SSO_EXCHANGE_FAILED');

      tokenOverride = { body: JSON.stringify({ id_token: 'id' }) };
      await expectSsoErrorCode(exchange(), 'SSO_EXCHANGE_FAILED');
    });
  });

  describe('discovery and JWKS fetching', () => {
    it('caches discovery metadata and coalesces concurrent requests', async () => {
      discoveryOverride = { body: JSON.stringify(defaultDiscovery()), delayMs: 30 };

      const [first, second] = await Promise.all([getOidcDiscovery(), getOidcDiscovery()]);
      expect(first.authorization_endpoint).toBe(`${issuerUrl}/authorize`);
      expect(second).toBe(first);
      await expect(getOidcDiscovery()).resolves.toBe(first);
    });

    it('accepts optional discovery fields and filters non-string capabilities', async () => {
      setDiscovery({
        authorization_endpoint: issuerUrl,
        end_session_endpoint: 123,
        response_types_supported: ['code', 42],
        code_challenge_methods_supported: ['S256', null],
        token_endpoint_auth_methods_supported: undefined,
      });

      const metadata = await getOidcDiscovery();
      expect(metadata.authorization_endpoint).toBe(`${issuerUrl}/`);
      expect(metadata.end_session_endpoint).toBeUndefined();
      expect(metadata.response_types_supported).toEqual(['code']);
      expect(metadata.code_challenge_methods_supported).toEqual(['S256']);
      expect(metadata.token_endpoint_auth_methods_supported).toBeUndefined();
    });

    it('rejects invalid discovery metadata and endpoints', async () => {
      const cases: Array<[string, MockOverride]> = [
        ['null body', { body: 'null' }],
        [
          'issuer mismatch',
          { body: JSON.stringify({ ...defaultDiscovery(), issuer: 'https://evil.example' }) },
        ],
        [
          'missing response types',
          {
            body: JSON.stringify({
              ...defaultDiscovery(),
              response_types_supported: [],
            }),
          },
        ],
        [
          'unsupported response types',
          {
            body: JSON.stringify({
              ...defaultDiscovery(),
              response_types_supported: 'code',
            }),
          },
        ],
        [
          'missing pkce',
          {
            body: JSON.stringify({
              ...defaultDiscovery(),
              code_challenge_methods_supported: ['plain'],
            }),
          },
        ],
        [
          'unsupported auth methods',
          {
            body: JSON.stringify({
              ...defaultDiscovery(),
              token_endpoint_auth_methods_supported: ['private_key_jwt'],
            }),
          },
        ],
        [
          'relative authorization endpoint',
          {
            body: JSON.stringify({
              ...defaultDiscovery(),
              authorization_endpoint: '/authorize',
            }),
          },
        ],
        [
          'bad endpoint protocol',
          {
            body: JSON.stringify({
              ...defaultDiscovery(),
              authorization_endpoint: 'ftp://127.0.0.1/authorize',
            }),
          },
        ],
        [
          'cross-origin endpoint',
          {
            body: JSON.stringify({
              ...defaultDiscovery(),
              token_endpoint: 'https://evil.example/token',
            }),
          },
        ],
        [
          'endpoint with query',
          {
            body: JSON.stringify({
              ...defaultDiscovery(),
              jwks_uri: `${issuerUrl}/jwks?x=1`,
            }),
          },
        ],
        [
          'endpoint with credentials',
          {
            body: JSON.stringify({
              ...defaultDiscovery(),
              jwks_uri: `http://user:pass@127.0.0.1:${new URL(issuerUrl).port}/jwks`,
            }),
          },
        ],
        ['redirect response', { status: 302, headers: { Location: '/discovery' }, body: '' }],
        ['server error', { status: 500, body: 'error' }],
        ['missing content type', { contentType: null, body: '{}' }],
        ['non-json content type', { contentType: 'text/plain', body: '{}' }],
        ['invalid json', { body: '{bad' }],
        ['no response body', { status: 204 }],
        ['destroyed connection', { destroy: true }],
      ];

      for (const [name, override] of cases) {
        resetOidcCachesForTests();
        discoveryOverride = override;
        await expectSsoErrorCode(getOidcDiscovery(), 'SSO_IDP_UNAVAILABLE').catch((error) => {
          throw new Error(`discovery case "${name}" failed: ${String(error)}`);
        });
      }
    });

    it('rejects oversized discovery responses and backs off after failure', async () => {
      discoveryOverride = {
        body: JSON.stringify({
          issuer: issuerUrl,
          padding: 'a'.repeat(1024 * 1024 + 1),
        }),
      };
      await expectSsoErrorCode(getOidcDiscovery(), 'SSO_IDP_UNAVAILABLE');
      await expectSsoErrorCode(getOidcDiscovery(), 'SSO_IDP_UNAVAILABLE');
    });

    it('rejects an issuer URL with credentials before fetching', async () => {
      const port = new URL(issuerUrl).port;
      try {
        runtimeConfig.sso.issuerUrl = `http://user:pass@127.0.0.1:${port}`;
        await expectSsoErrorCode(getOidcDiscovery(), 'SSO_IDP_UNAVAILABLE');
      } finally {
        runtimeConfig.sso.issuerUrl = issuerUrl;
      }
    });

    it('filters malformed JWKS entries and coalesces concurrent requests', async () => {
      jwksOverride = {
        delayMs: 30,
        body: JSON.stringify({ keys: [null, 'bad', { kid: 'no-kty' }, publicJwk] }),
      };
      const [first, second] = await Promise.all([getJwks(), getJwks()]);
      expect(first).toEqual([publicJwk]);
      expect(second).toBe(first);
    });

    it.each([
      ['null body', { body: 'null' }],
      ['missing keys array', { body: JSON.stringify({ keys: 'not-array' }) }],
      ['redirect response', { status: 302, headers: { Location: '/jwks' }, body: '' }],
      ['server error', { status: 500, body: 'error' }],
      ['missing content type', { contentType: null, body: '{}' }],
      ['non-json content type', { contentType: 'text/plain', body: '{}' }],
      ['invalid json', { body: '{bad' }],
      ['no response body', { status: 204 }],
      ['destroyed connection', { destroy: true }],
    ] as const)('rejects JWKS with %s', async (_name, override) => {
      jwksOverride = override as MockOverride;
      await expectSsoErrorCode(getJwks(), 'SSO_IDP_UNAVAILABLE');
    });

    it('honours the forced JWKS refresh cooldown', async () => {
      const first = await getJwks();
      jwksOverride = { status: 500, body: 'error' };
      const forced = await getJwks(true);
      expect(forced).toBe(first);
    });
  });

  describe('additional token validation branches', () => {
    it('rejects tokens missing exp or iat', async () => {
      const missingExp = await signIdToken({ exp: undefined });
      await expectSsoErrorCode(validateIdToken(missingExp, NONCE), 'SSO_TOKEN_INVALID');
      const missingIat = await signIdToken({ iat: undefined });
      await expectSsoErrorCode(validateIdToken(missingIat, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects a mismatched azp even for a single audience', async () => {
      const token = await signIdToken({ azp: 'another-client' });
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('rejects control characters in sub and invalid sid values', async () => {
      for (const override of [
        { sub: 'bad\u0001sub' },
        { sid: 123 },
        { sid: '' },
        { sid: 'bad\u0001sid' },
      ]) {
        const token = await signIdToken(override);
        await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
      }
    });

    it('rejects malformed and oversized email claims', async () => {
      for (const email of ['not-an-email', 'a@b', 'a b@c.co', `${'a'.repeat(250)}@example.com`]) {
        const token = await signIdToken({ email });
        await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_MISSING_EMAIL');
      }
    });

    it('accepts an unverified email when verification is not required', async () => {
      runtimeConfig.sso.requireVerifiedEmail = false;
      try {
        const token = await signIdToken({ email_verified: false });
        const claims = await validateIdToken(token, NONCE);
        expect(claims.emailVerified).toBe(false);
      } finally {
        runtimeConfig.sso.requireVerifiedEmail = true;
      }
    });

    it('reads groups from a nested configured claim path', async () => {
      runtimeConfig.sso.groupsClaim = 'realm.groups';
      try {
        const nested = await signIdToken({
          realm: { groups: ['team-a', 7] },
        });
        await expect(validateIdToken(nested, NONCE)).resolves.toMatchObject({
          groups: ['team-a'],
        });

        const missing = await signIdToken({});
        await expect(validateIdToken(missing, NONCE)).resolves.toMatchObject({ groups: [] });
      } finally {
        runtimeConfig.sso.groupsClaim = 'groups';
      }
    });

    it('validates ES256 tokens and rejects an ES256 token with only RSA keys', async () => {
      const ec = await generateKeyPair('ES256');
      const ecJwk = {
        ...(await exportJWK(ec.publicKey)),
        kid: 'ec-key-1',
        alg: 'ES256',
        use: 'sig',
      };
      jwksKeys = [ecJwk];

      const now = Math.floor(Date.now() / 1000);
      const ecToken = await new SignJWT({
        iss: issuerUrl,
        aud: CLIENT_ID,
        iat: now,
        exp: now + 300,
        nonce: NONCE,
        sub: 'ec-sub',
        email: 'ec@example.com',
        email_verified: true,
      })
        .setProtectedHeader({ alg: 'ES256', kid: 'ec-key-1', typ: 'JWT' })
        .sign(ec.privateKey);

      await expect(validateIdToken(ecToken, NONCE)).resolves.toMatchObject({ sub: 'ec-sub' });

      jwksKeys = [publicJwk];
      resetOidcCachesForTests();
      await expectSsoErrorCode(validateIdToken(ecToken, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('resolves a single key when the token has no kid and rejects ambiguous keys', async () => {
      const keyWithoutUse = { ...publicJwk } as Record<string, unknown>;
      delete keyWithoutUse.use;
      delete keyWithoutUse.alg;
      jwksKeys = [{ ...keyWithoutUse, key_ops: ['verify'] }];

      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({
        iss: issuerUrl,
        aud: CLIENT_ID,
        iat: now,
        exp: now + 300,
        nonce: NONCE,
        sub: 'user-sub-1',
        email: 'user@example.com',
        email_verified: true,
      })
        .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
        .sign(privateKey);

      await expect(validateIdToken(token, NONCE)).resolves.toMatchObject({ sub: 'user-sub-1' });

      const other = await generateKeyPair('RS256');
      const otherJwk = {
        ...(await exportJWK(other.publicKey)),
        kid: 'other-key-2',
        use: 'sig',
        alg: 'RS256',
      };
      jwksKeys = [
        { ...publicJwk, kid: 'key-a' },
        { ...otherJwk, kid: 'key-b' },
      ];
      resetOidcCachesForTests();
      await expectSsoErrorCode(validateIdToken(token, NONCE), 'SSO_TOKEN_INVALID');
    });

    it('validates additional logout token failure modes', async () => {
      const now = Math.floor(Date.now() / 1000);
      for (const override of [
        { jti: undefined },
        { jti: '' },
        { jti: 'a'.repeat(256) },
        { iat: undefined },
        { events: null },
        { events: 'not-an-object' },
        { events: [] },
        { sid: 42 },
        { sid: '' },
        { sid: 'bad\u0001sid' },
        { sub: 42 },
        { sub: '' },
        { sub: 'bad\u0001sub' },
      ]) {
        const token = await signLogoutToken({ sid: 'session-1', ...override });
        await expectSsoErrorCode(validateLogoutToken(token), 'SSO_LOGOUT_TOKEN_INVALID');
      }

      const bare = `${Buffer.from(JSON.stringify({ alg: 'RS256', kid: KEY_ID })).toString('base64url')}.${Buffer.from(JSON.stringify({ iss: issuerUrl, aud: CLIENT_ID, iat: now, jti: 'j', events: { [BACKCHANNEL_EVENT]: {} }, sid: 's' })).toString('base64url')}.c2ln`;
      await expectSsoErrorCode(validateLogoutToken(bare), 'SSO_LOGOUT_TOKEN_INVALID');

      const forbidden = `${Buffer.from(JSON.stringify({ alg: 'RS256', kid: KEY_ID, typ: 'logout+jwt', jku: 'https://evil.example/jwks' })).toString('base64url')}.${Buffer.from(JSON.stringify({ iss: issuerUrl, aud: CLIENT_ID, iat: now, jti: 'j', events: { [BACKCHANNEL_EVENT]: {} }, sid: 's' })).toString('base64url')}.c2ln`;
      await expectSsoErrorCode(validateLogoutToken(forbidden), 'SSO_LOGOUT_TOKEN_INVALID');

      const rogue = await generateKeyPair('RS256');
      const invalidSignature = await new SignJWT({
        iss: issuerUrl,
        aud: CLIENT_ID,
        iat: now,
        jti: 'j',
        events: { [BACKCHANNEL_EVENT]: {} },
        sid: 's',
      })
        .setProtectedHeader({ alg: 'RS256', kid: KEY_ID, typ: 'logout+jwt' })
        .sign(rogue.privateKey);
      await expectSsoErrorCode(validateLogoutToken(invalidSignature), 'SSO_LOGOUT_TOKEN_INVALID');
    });

    it('accepts the alternate logout token media type and sub-only tokens', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT({
        iss: issuerUrl,
        aud: CLIENT_ID,
        iat: now,
        jti: 'jti-2',
        events: { [BACKCHANNEL_EVENT]: {} },
        sub: 'sub-1',
      })
        .setProtectedHeader({
          alg: 'RS256',
          kid: KEY_ID,
          typ: 'application/logout+jwt',
        })
        .sign(privateKey);

      await expect(validateLogoutToken(token)).resolves.toEqual({ sub: 'sub-1', jti: 'jti-2' });
    });
  });

  describe('buildEndSessionUrl', () => {
    it('builds an end-session URL when configured', async () => {
      const url = new URL(await buildEndSessionUrl('http://localhost:5173/login'));
      expect(url.origin + url.pathname).toBe(`${issuerUrl}/logout`);
      expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
      expect(url.searchParams.get('post_logout_redirect_uri')).toBe('http://localhost:5173/login');
    });

    it('rejects when the IdP has no end_session_endpoint', async () => {
      setDiscovery({ end_session_endpoint: undefined });
      await expectSsoErrorCode(
        buildEndSessionUrl('http://localhost:5173/login'),
        'SSO_IDP_UNAVAILABLE',
      );
    });
  });
});
