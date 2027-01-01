import crypto from 'node:crypto';
import http from 'node:http';

import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import app from '../../app.js';
import config from '../../config/index.js';
import prisma from '../../utils/prisma.js';
import { resetOidcCachesForTests } from '../../services/sso/oidcClient.js';
import {
  buildSsoLogoutRedirect,
  completeSsoCallback,
  getPostLogoutRedirectUri,
  getSsoCallbackErrorRedirect,
  handleBackchannelLogout,
  validateSsoTeamRoleMappingTeams,
} from '../../services/sso/sso.service.js';
import { getCsrfToken } from '../helpers/test-helpers.js';

interface MutableSsoConfig {
  enabled: boolean;
  providerId: string;
  displayName: string;
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string[];
  allowedEmailDomains: string[];
  autoProvision: boolean;
  requireVerifiedEmail: boolean;
  linkExistingAccounts: boolean;
  disableLocalPasswordOnLink: boolean;
  allowInsecureHttp: boolean;
  allowPrivateNetwork: boolean;
  stateKey: string;
  stateTtlSeconds: number;
  sessionTtlSeconds: number;
  httpTimeoutMs: number;
  jwksCacheSeconds: number;
  clockSkewSeconds: number;
  rpInitiatedLogout: boolean;
  backchannelLogoutEnabled: boolean;
  groupsClaim: string;
  teamRoleMappingEnabled: boolean;
  teamRoleMappingRaw: string;
  jitTermsMode: string;
  rateLimits: { startMax: number; callbackMax: number; backchannelMax: number };
}

const runtimeConfig = config as unknown as {
  app: { publicUrl: string; basePath: string };
  sso: MutableSsoConfig;
};

const originalConfig = {
  publicUrl: runtimeConfig.app.publicUrl,
  basePath: runtimeConfig.app.basePath,
  sso: { ...runtimeConfig.sso, rateLimits: { ...runtimeConfig.sso.rateLimits } },
};

const PROVIDER_ID = 'keycloak';
const CLIENT_ID = 'scrumooth-test-client';
const CLIENT_SECRET = 'test-client-secret-0123456789abcdef';
const KEY_ID = 'test-signing-key';
const BACKCHANNEL_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

let issuerUrl = '';
let idpServer: http.Server;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let publicJwk: Record<string, unknown>;
let currentIdToken = '';
let lastTokenRequest: { headers: http.IncomingHttpHeaders; body: string } | null = null;
let createdTeamIds: string[] = [];

const unique = (): string => `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

const createTestTeam = async (): Promise<string> => {
  const id = crypto.randomUUID();
  await prisma.team.create({ data: { id, name: `sso-test-team-${unique()}` } });
  createdTeamIds.push(id);
  return id;
};

const getSetCookies = (response: request.Response): string[] => {
  const raw = response.headers['set-cookie'];
  if (Array.isArray(raw)) return raw;
  return typeof raw === 'string' ? [raw] : [];
};

const cookiePair = (response: request.Response, name: string): string | undefined => {
  const header = getSetCookies(response).find((cookie) => cookie.startsWith(`${name}=`));
  return header?.split(';')[0];
};

const json = (res: http.ServerResponse, body: unknown): void => {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
};

const signIdToken = async (overrides: Record<string, unknown>): Promise<string> => {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: issuerUrl,
    aud: CLIENT_ID,
    iat: now,
    exp: now + 300,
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
    jti: crypto.randomUUID(),
    events: { [BACKCHANNEL_EVENT]: {} },
    ...overrides,
  })
    .setProtectedHeader({ alg: 'RS256', kid: KEY_ID, typ: 'logout+jwt' })
    .sign(privateKey);
};

const startLogin = async (
  redirect = '/dashboard',
): Promise<{
  response: request.Response;
  location: URL;
  state: string;
  nonce: string;
  stateCookie: string | undefined;
}> => {
  const response = await request(app)
    .get(`/api/v1/auth/sso/${PROVIDER_ID}/start`)
    .query({ redirect })
    .expect(302);
  const location = new URL(String(response.headers['location']));
  const state = location.searchParams.get('state') ?? '';
  const nonce = location.searchParams.get('nonce') ?? '';
  return { response, location, state, nonce, stateCookie: cookiePair(response, 'sso_state') };
};

const completeCallback = async (params: {
  state: string;
  stateCookie?: string;
  code?: string;
  iss?: string;
  error?: string;
  token: string;
}): Promise<request.Response> => {
  currentIdToken = params.token;
  const query: Record<string, string> = { state: params.state };
  if (params.code !== undefined) query['code'] = params.code;
  if (params.iss !== undefined) query['iss'] = params.iss;
  if (params.error !== undefined) query['error'] = params.error;

  let req = request(app).get(`/api/v1/auth/sso/${PROVIDER_ID}/callback`).query(query);
  if (params.stateCookie) {
    req = req.set('Cookie', params.stateCookie);
  }
  return req;
};

const errorCodeFromRedirect = (response: request.Response): string | null => {
  const location = new URL(String(response.headers['location']), 'http://localhost');
  return location.searchParams.get('sso_error');
};

const createCsrf = async (): Promise<{ cookie: string; token: string }> => {
  const { csrfCookie, csrfToken } = await getCsrfToken();
  return { cookie: csrfCookie.split(';')[0] ?? '', token: csrfToken };
};

describe('SSO integration', () => {
  beforeAll(async () => {
    const keyPair = await generateKeyPair('RS256');
    privateKey = keyPair.privateKey;
    publicJwk = { ...(await exportJWK(keyPair.publicKey)), kid: KEY_ID, alg: 'RS256', use: 'sig' };

    idpServer = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', issuerUrl);
      if (req.method === 'GET' && url.pathname === '/.well-known/openid-configuration') {
        json(res, {
          issuer: issuerUrl,
          authorization_endpoint: `${issuerUrl}/authorize`,
          token_endpoint: `${issuerUrl}/token`,
          jwks_uri: `${issuerUrl}/jwks`,
          end_session_endpoint: `${issuerUrl}/logout`,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_basic'],
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/jwks') {
        json(res, { keys: [publicJwk] });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/token') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          lastTokenRequest = {
            headers: req.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          };
          if (!currentIdToken) {
            res.statusCode = 500;
            res.end();
            return;
          }
          json(res, {
            access_token: 'mock-idp-access-token',
            token_type: 'Bearer',
            expires_in: 300,
            id_token: currentIdToken,
          });
        });
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => {
      idpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const address = idpServer.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to start mock IdP');
    }
    issuerUrl = `http://127.0.0.1:${address.port}`;

    runtimeConfig.app.publicUrl = 'http://localhost:5173';
    runtimeConfig.app.basePath = '/';
    Object.assign(runtimeConfig.sso, {
      enabled: true,
      providerId: PROVIDER_ID,
      displayName: 'Test Identity Provider',
      issuerUrl,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      redirectUri: `http://localhost:5173/api/v1/auth/sso/${PROVIDER_ID}/callback`,
      scopes: ['openid', 'profile', 'email'],
      allowedEmailDomains: [],
      autoProvision: true,
      requireVerifiedEmail: true,
      linkExistingAccounts: true,
      disableLocalPasswordOnLink: false,
      allowInsecureHttp: true,
      allowPrivateNetwork: true,
      stateKey: '',
      stateTtlSeconds: 600,
      sessionTtlSeconds: 86400,
      httpTimeoutMs: 5000,
      jwksCacheSeconds: 3600,
      clockSkewSeconds: 60,
      rpInitiatedLogout: true,
      backchannelLogoutEnabled: true,
      groupsClaim: 'groups',
      teamRoleMappingEnabled: false,
      teamRoleMappingRaw: '{}',
      jitTermsMode: 'implicit',
      rateLimits: { startMax: 1000, callbackMax: 1000, backchannelMax: 1000 },
    });
    resetOidcCachesForTests();
  });

  beforeEach(() => {
    currentIdToken = '';
    lastTokenRequest = null;
    runtimeConfig.sso.enabled = true;
    runtimeConfig.sso.allowedEmailDomains = [];
    runtimeConfig.sso.autoProvision = true;
    runtimeConfig.sso.linkExistingAccounts = true;
    runtimeConfig.sso.disableLocalPasswordOnLink = false;
    runtimeConfig.sso.requireVerifiedEmail = true;
    runtimeConfig.sso.teamRoleMappingEnabled = false;
    runtimeConfig.sso.teamRoleMappingRaw = '{}';
    runtimeConfig.sso.backchannelLogoutEnabled = true;
  });

  afterEach(async () => {
    if (createdTeamIds.length > 0) {
      await prisma.team.deleteMany({ where: { id: { in: createdTeamIds } } });
      createdTeamIds = [];
    }
    await prisma.user.deleteMany({ where: { email: { startsWith: 'sso-test-' } } });
    await prisma.ssoLoginState.deleteMany({});
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      idpServer.close((error) => (error ? reject(error) : resolve()));
    });
    runtimeConfig.app.publicUrl = originalConfig.publicUrl;
    runtimeConfig.app.basePath = originalConfig.basePath;
    Object.assign(runtimeConfig.sso, originalConfig.sso);
    resetOidcCachesForTests();
  });

  describe('disabled by default behavior', () => {
    it('returns no providers and 404 on SSO routes when disabled', async () => {
      runtimeConfig.sso.enabled = false;

      const providers = await request(app).get('/api/v1/auth/providers').expect(200);
      expect(providers.body.data).toEqual({ providers: [] });

      await request(app).get(`/api/v1/auth/sso/${PROVIDER_ID}/start`).expect(404);
      await request(app).get(`/api/v1/auth/sso/${PROVIDER_ID}/callback`).expect(404);
      await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .type('form')
        .send({ logout_token: 'x' })
        .expect(404);
      await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .type('form')
        .send({})
        .expect(404);
      await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .send({ logout_token: 'x' })
        .expect(404);
    });
  });

  describe('GET /auth/providers', () => {
    it('returns the configured provider without disclosing issuer or secret', async () => {
      const response = await request(app).get('/api/v1/auth/providers').expect(200);
      expect(response.body.data.providers).toEqual([
        {
          id: PROVIDER_ID,
          displayName: 'Test Identity Provider',
          loginUrl: `/api/v1/auth/sso/${PROVIDER_ID}/start`,
        },
      ]);
      expect(JSON.stringify(response.body)).not.toContain(CLIENT_SECRET);
      expect(JSON.stringify(response.body)).not.toContain(issuerUrl);
    });
  });

  describe('optional team role mapping', () => {
    it('adds a missing membership for a mapped group and never modifies existing roles', async () => {
      const teamId = await createTestTeam();
      const email = `sso-test-${unique()}@example.com`;
      const sub = `sub-${unique()}`;
      runtimeConfig.sso.teamRoleMappingEnabled = true;
      runtimeConfig.sso.teamRoleMappingRaw = JSON.stringify([
        { groupId: 'scrum-team', teamId, role: 'DEVELOPERS' },
      ]);

      const first = await startLogin();
      const firstResponse = await completeCallback({
        state: first.state,
        stateCookie: first.stateCookie,
        code: 'auth-code',
        token: await signIdToken({
          sub,
          email,
          nonce: first.nonce,
          groups: ['scrum-team'],
        }),
      });
      expect(firstResponse.status).toBe(302);

      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      const member = await prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId, userId: user.id } },
      });
      expect(member?.role).toBe('DEVELOPERS');

      runtimeConfig.sso.teamRoleMappingRaw = JSON.stringify([
        { groupId: 'scrum-team', teamId, role: 'PRODUCT_OWNER' },
      ]);
      const second = await startLogin();
      const secondResponse = await completeCallback({
        state: second.state,
        stateCookie: second.stateCookie,
        code: 'auth-code',
        token: await signIdToken({
          sub,
          email,
          nonce: second.nonce,
          groups: ['scrum-team'],
        }),
      });
      expect(secondResponse.status).toBe(302);

      const unchanged = await prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId, userId: user.id } },
      });
      expect(unchanged?.role).toBe('DEVELOPERS');
    });

    it('skips an occupied leadership role without blocking login', async () => {
      const teamId = await createTestTeam();
      const ownerEmail = `sso-test-owner-${unique()}@example.com`;
      const owner = await prisma.user.create({
        data: {
          id: crypto.randomUUID(),
          email: ownerEmail,
          firstName: 'Owner',
          lastName: 'User',
          password: null,
        },
      });
      await prisma.teamMember.create({
        data: { id: crypto.randomUUID(), teamId, userId: owner.id, role: 'PRODUCT_OWNER' },
      });

      runtimeConfig.sso.teamRoleMappingEnabled = true;
      runtimeConfig.sso.teamRoleMappingRaw = JSON.stringify([
        { groupId: 'scrum-team', teamId, role: 'PRODUCT_OWNER' },
      ]);

      const email = `sso-test-${unique()}@example.com`;
      const login = await startLogin();
      const response = await completeCallback({
        state: login.state,
        stateCookie: login.stateCookie,
        code: 'auth-code',
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email,
          nonce: login.nonce,
          groups: ['scrum-team'],
        }),
      });
      expect(response.status).toBe(302);

      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      const membership = await prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId, userId: user.id } },
      });
      expect(membership).toBeNull();
    });
  });

  describe('start endpoint', () => {
    it('builds an authorization code + PKCE request and binds state to a cookie', async () => {
      const { response, location, state, nonce, stateCookie } = await startLogin('/backlog');

      expect(location.origin + location.pathname).toBe(`${issuerUrl}/authorize`);
      expect(location.searchParams.get('response_type')).toBe('code');
      expect(location.searchParams.get('client_id')).toBe(CLIENT_ID);
      expect(location.searchParams.get('redirect_uri')).toBe(runtimeConfig.sso.redirectUri);
      expect(location.searchParams.get('scope')).toBe('openid profile email');
      expect(location.searchParams.get('state')).toBe(state);
      expect(location.searchParams.get('nonce')).toBe(nonce);
      expect(location.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(location.searchParams.get('code_challenge_method')).toBe('S256');

      const cookieHeader = getSetCookies(response).find((cookie) =>
        cookie.startsWith('sso_state='),
      );
      expect(cookieHeader).toBeDefined();
      expect(cookieHeader).toContain('HttpOnly');
      expect(cookieHeader).toContain('SameSite=Lax');
      expect(cookieHeader).toContain('Path=/');
      expect(stateCookie).toBe(`sso_state=${encodeURIComponent(state)}`);
    });

    it('falls back to /dashboard for unsafe redirect values', async () => {
      const { state, nonce, stateCookie } = await startLogin('https://evil.example/steal');
      const email = `sso-test-${unique()}@example.com`;
      const sub = `sub-${unique()}`;
      const token = await signIdToken({
        sub,
        email,
        nonce,
        sid: `sid-${unique()}`,
      });

      const callback = await completeCallback({
        state,
        stateCookie,
        code: 'auth-code',
        token,
      }).then((res) => res);

      expect(callback.status).toBe(302);
      expect(callback.headers['location']).toBe('/dashboard');
    });
  });

  describe('callback success flow', () => {
    it('provisions a passwordless user, sets Scrumooth cookies, and returns a safe redirect', async () => {
      const { state, nonce, stateCookie } = await startLogin('/backlog');
      const email = `sso-test-${unique()}@example.com`;
      const sub = `sub-${unique()}`;
      const sid = `sid-${unique()}`;
      const token = await signIdToken({
        sub,
        email,
        nonce,
        sid,
        given_name: 'Ada',
        family_name: 'Lovelace',
      });

      const callback = await completeCallback({
        state,
        stateCookie,
        code: 'auth-code-123',
        token,
      });

      expect(callback.status).toBe(302);
      expect(callback.headers['location']).toBe('/backlog');

      // Token exchange used PKCE, exact redirect URI, and Basic client auth.
      expect(lastTokenRequest).not.toBeNull();
      expect(lastTokenRequest?.headers['authorization']).toMatch(/^Basic /);
      const tokenBody = new URLSearchParams(lastTokenRequest?.body ?? '');
      expect(tokenBody.get('grant_type')).toBe('authorization_code');
      expect(tokenBody.get('code')).toBe('auth-code-123');
      expect(tokenBody.get('redirect_uri')).toBe(runtimeConfig.sso.redirectUri);
      expect(tokenBody.get('code_verifier')).toBeTruthy();
      expect(tokenBody.get('client_secret')).toBeNull();

      const accessCookie = cookiePair(callback, 'accessToken');
      const refreshCookie = cookiePair(callback, 'refreshToken');
      expect(accessCookie).toBeTruthy();
      expect(refreshCookie).toBeTruthy();
      expect(
        getSetCookies(callback).some(
          (cookie) =>
            cookie.startsWith('sso_state=;') && /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(cookie),
        ),
      ).toBe(true);

      const user = await prisma.user.findUnique({
        where: { email },
        include: {
          ssoIdentities: true,
          ssoSessions: true,
          consentRecords: true,
          refreshTokens: true,
        },
      });
      expect(user).not.toBeNull();
      expect(user?.password).toBeNull();
      expect(user?.firstName).toBe('Ada');
      expect(user?.termsAcceptedAt).not.toBeNull();
      expect(user?.ssoIdentities).toHaveLength(1);
      expect(user?.ssoIdentities[0]?.provider).toBe(PROVIDER_ID);
      expect(user?.ssoIdentities[0]?.subject).toBe(sub);
      expect(user?.ssoSessions).toHaveLength(1);
      expect(user?.ssoSessions[0]?.sid).toBe(sid);
      expect(user?.ssoSessions[0]?.revokedAt).toBeNull();
      expect(user?.consentRecords.length).toBeGreaterThan(0);
      expect(user?.refreshTokens).toHaveLength(1);
      expect(user?.refreshTokens[0]?.authMethod).toBe('SSO');
      expect(user?.refreshTokens[0]?.ssoSessionId).toBe(user?.ssoSessions[0]?.id);

      const me = await request(app)
        .get('/api/v1/auth/me')
        .set('Cookie', accessCookie ?? '')
        .expect(200);
      expect(me.body.data.email).toBe(email);
      expect(me.body.data.hasPassword).toBe(false);
      expect(me.body.data.authMethods).toEqual(['SSO']);
      expect(me.body.data).not.toHaveProperty('password');

      // Local login for a passwordless account is indistinguishable from wrong credentials.
      const csrf = await createCsrf();
      const localLogin = await request(app)
        .post('/api/v1/auth/login')
        .set('Cookie', csrf.cookie)
        .set('X-CSRF-Token', csrf.token)
        .send({ email, password: 'AnyPassword123!' });
      expect(localLogin.status).toBe(401);
      expect(localLogin.body.error.message).toBe('Invalid email or password');

      // Changing a password for an SSO-only account is refused with a localized code.
      const passwordChange = await request(app)
        .put('/api/v1/auth/me/password')
        .set('Cookie', `${accessCookie ?? ''}; ${csrf.cookie}`)
        .set('X-CSRF-Token', csrf.token)
        .send({ currentPassword: 'CurrentPassword123!', newPassword: 'NewPassword123!' });
      expect(passwordChange.status).toBe(400);
      expect(passwordChange.body.error.code).toBe('SSO_PASSWORD_NOT_SET');
      expect(passwordChange.body.error.message).not.toBe('errors:sso.passwordNotSet');

      // Forgot-password answers generically and creates no reset token.
      const forgot = await request(app)
        .post('/api/v1/auth/forgot-password')
        .set('Cookie', csrf.cookie)
        .set('X-CSRF-Token', csrf.token)
        .send({ email });
      expect(forgot.status).toBe(200);
      expect(forgot.body.success).toBe(true);
      expect(await prisma.passwordResetToken.count({ where: { userId: user?.id } })).toBe(0);

      // RP-initiated logout returns the IdP end-session URL and revokes local + SSO state.
      const logoutCsrf = await createCsrf();
      const logout = await request(app)
        .post('/api/v1/auth/logout')
        .set('Cookie', `${refreshCookie ?? ''}; ${logoutCsrf.cookie}`)
        .set('X-CSRF-Token', logoutCsrf.token);
      expect(logout.status).toBe(200);
      const redirectUrl = new URL(logout.body.data.redirectUrl);
      expect(redirectUrl.origin + redirectUrl.pathname).toBe(`${issuerUrl}/logout`);
      expect(redirectUrl.searchParams.get('client_id')).toBe(CLIENT_ID);
      expect(redirectUrl.searchParams.get('post_logout_redirect_uri')).toBe(
        'http://localhost:5173/login',
      );

      const revokedSession = await prisma.ssoSession.findUnique({
        where: { id: user?.ssoSessions[0]?.id },
      });
      expect(revokedSession?.revokedAt).not.toBeNull();
      const revokedToken = await prisma.refreshToken.findFirst({ where: { userId: user?.id } });
      expect(revokedToken?.revokedAt).not.toBeNull();
    });
  });

  describe('callback error handling', () => {
    it('redirects with a fixed code for IdP errors and consumes state', async () => {
      const { state, stateCookie } = await startLogin();
      const response = await completeCallback({
        state,
        stateCookie,
        error: 'access_denied',
        token: '',
      });

      expect(response.status).toBe(302);
      expect(errorCodeFromRedirect(response)).toBe('SSO_IDP_ERROR');
      expect(await prisma.ssoLoginState.count({ where: { provider: PROVIDER_ID } })).toBe(0);
    });

    it('rejects a missing state cookie and a replayed state', async () => {
      const { state, nonce } = await startLogin();

      const missingCookie = await completeCallback({
        state,
        code: 'code',
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email: `sso-test-${unique()}@example.com`,
          nonce,
        }),
      });
      expect(errorCodeFromRedirect(missingCookie)).toBe('SSO_STATE_INVALID');

      const secondStart = await startLogin();
      const first = await completeCallback({
        state: secondStart.state,
        stateCookie: secondStart.stateCookie,
        code: 'code',
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email: `sso-test-${unique()}@example.com`,
          nonce: secondStart.nonce,
        }),
      });
      expect(first.status).toBe(302);
      expect(first.headers['location']).toBe('/dashboard');

      const replay = await completeCallback({
        state: secondStart.state,
        stateCookie: secondStart.stateCookie,
        code: 'code',
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email: `sso-test-${unique()}@example.com`,
          nonce: secondStart.nonce,
        }),
      });
      expect(errorCodeFromRedirect(replay)).toBe('SSO_STATE_MISSING');
    });

    it('rejects a callback without an authorization code before consuming state', async () => {
      const { state, stateCookie, nonce } = await startLogin();
      const response = await completeCallback({
        state,
        stateCookie,
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email: `sso-test-${unique()}@example.com`,
          nonce,
        }),
      });
      expect(errorCodeFromRedirect(response)).toBe('SSO_STATE_INVALID');
      expect(await prisma.ssoLoginState.count({ where: { provider: PROVIDER_ID } })).toBe(1);
    });

    it('rejects a mismatched RFC 9207 issuer', async () => {
      const { state, stateCookie, nonce } = await startLogin();
      const response = await completeCallback({
        state,
        stateCookie,
        code: 'code',
        iss: 'https://other-issuer.example',
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email: `sso-test-${unique()}@example.com`,
          nonce,
        }),
      });
      expect(errorCodeFromRedirect(response)).toBe('SSO_IDP_ERROR');
    });

    it('rejects a token with an invalid nonce', async () => {
      const { state, stateCookie } = await startLogin();
      const response = await completeCallback({
        state,
        stateCookie,
        code: 'code',
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email: `sso-test-${unique()}@example.com`,
          nonce: 'wrong-nonce',
        }),
      });
      expect(errorCodeFromRedirect(response)).toBe('SSO_TOKEN_INVALID');
    });

    it('rejects an unverified email', async () => {
      const { state, stateCookie, nonce } = await startLogin();
      const response = await completeCallback({
        state,
        stateCookie,
        code: 'code',
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email: `sso-test-${unique()}@example.com`,
          email_verified: false,
          nonce,
        }),
      });
      expect(errorCodeFromRedirect(response)).toBe('SSO_EMAIL_UNVERIFIED');
    });

    it('enforces the email-domain allowlist before provisioning', async () => {
      runtimeConfig.sso.allowedEmailDomains = ['acme.com'];
      const { state, stateCookie, nonce } = await startLogin();
      const response = await completeCallback({
        state,
        stateCookie,
        code: 'code',
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email: `sso-test-${unique()}@example.org`,
          nonce,
        }),
      });
      expect(errorCodeFromRedirect(response)).toBe('SSO_DOMAIN_NOT_ALLOWED');
    });

    it('rejects provisioning when auto-provision and linking are disabled', async () => {
      runtimeConfig.sso.autoProvision = false;
      runtimeConfig.sso.linkExistingAccounts = false;
      const { state, stateCookie, nonce } = await startLogin();
      const response = await completeCallback({
        state,
        stateCookie,
        code: 'code',
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email: `sso-test-${unique()}@example.com`,
          nonce,
        }),
      });
      expect(errorCodeFromRedirect(response)).toBe('SSO_ACCOUNT_NOT_PROVISIONED');
    });
  });

  describe('linking an existing local account', () => {
    it('links the identity and keeps the local password by default', async () => {
      const email = `sso-test-${unique()}@example.com`;
      const localUser = await prisma.user.create({
        data: {
          id: crypto.randomUUID(),
          email,
          password: 'existing-local-hash',
          firstName: 'Local',
          lastName: 'User',
        },
      });

      const { state, stateCookie, nonce } = await startLogin();
      const response = await completeCallback({
        state,
        stateCookie,
        code: 'code',
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email,
          nonce,
        }),
      });

      expect(response.status).toBe(302);
      expect(response.headers['location']).toBe('/dashboard');
      const linked = await prisma.user.findUnique({
        where: { id: localUser.id },
        include: { ssoIdentities: true },
      });
      expect(linked?.password).toBe('existing-local-hash');
      expect(linked?.ssoIdentities).toHaveLength(1);
    });

    it('clears the local password and revokes local sessions when configured', async () => {
      runtimeConfig.sso.disableLocalPasswordOnLink = true;
      const email = `sso-test-${unique()}@example.com`;
      const localUser = await prisma.user.create({
        data: {
          id: crypto.randomUUID(),
          email,
          password: 'existing-local-hash',
          firstName: 'Local',
          lastName: 'User',
        },
      });
      const resetToken = await prisma.passwordResetToken.create({
        data: {
          id: crypto.randomUUID(),
          userId: localUser.id,
          tokenHash: crypto.createHash('sha256').update(unique()).digest('hex'),
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });

      const { state, stateCookie, nonce } = await startLogin();
      const response = await completeCallback({
        state,
        stateCookie,
        code: 'code',
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email,
          nonce,
        }),
      });

      expect(response.status).toBe(302);
      const linked = await prisma.user.findUnique({ where: { id: localUser.id } });
      expect(linked?.password).toBeNull();
      const token = await prisma.passwordResetToken.findUnique({ where: { id: resetToken.id } });
      expect(token?.usedAt).not.toBeNull();
    });
  });

  describe('back-channel logout', () => {
    it('revokes the linked SSO session and refresh tokens without CSRF', async () => {
      const { state, nonce, stateCookie } = await startLogin();
      const email = `sso-test-${unique()}@example.com`;
      const sub = `sub-${unique()}`;
      const sid = `sid-${unique()}`;
      const callback = await completeCallback({
        state,
        stateCookie,
        code: 'code',
        token: await signIdToken({ sub, email, nonce, sid }),
      });
      expect(callback.status).toBe(302);
      const refreshCookie = cookiePair(callback, 'refreshToken') ?? '';
      const user = await prisma.user.findUniqueOrThrow({
        where: { email },
        include: { ssoSessions: true, refreshTokens: true },
      });

      const logoutToken = await signLogoutToken({ sid, sub });
      const response = await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .type('form')
        .send({ logout_token: logoutToken });
      expect(response.status).toBe(200);
      expect(response.text).toBe('');

      const session = await prisma.ssoSession.findUniqueOrThrow({
        where: { id: user.ssoSessions[0]?.id },
      });
      expect(session.revokedAt).not.toBeNull();
      const tokens = await prisma.refreshToken.findMany({ where: { userId: user.id } });
      expect(tokens.every((token) => token.revokedAt !== null)).toBe(true);

      const csrf = await createCsrf();
      const refresh = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Cookie', `${refreshCookie}; ${csrf.cookie}`)
        .set('X-CSRF-Token', csrf.token);
      expect(refresh.status).toBe(401);
    });

    it('rejects invalid, missing, and oversized logout requests', async () => {
      await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .type('form')
        .send({ logout_token: 'not-a-jwt' })
        .expect(400);

      await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .type('form')
        .send({})
        .expect(400);

      await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .type('form')
        .send({ logout_token: 'a'.repeat(70_000) })
        .expect(413);
    });

    it('does not exempt the CSRF check for query-string or trailing-slash variants', async () => {
      const queryResponse = await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout?x=1`)
        .type('form')
        .send({ logout_token: 'x' });
      expect(queryResponse.status).toBe(403);

      const trailingSlash = await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout/`)
        .type('form')
        .send({ logout_token: 'x' });
      expect(trailingSlash.status).toBe(403);
    });

    it('rejects a logout token whose sid and sub disagree', async () => {
      const { state, nonce, stateCookie } = await startLogin();
      const email = `sso-test-${unique()}@example.com`;
      const sub = `sub-${unique()}`;
      const sid = `sid-${unique()}`;
      await completeCallback({
        state,
        stateCookie,
        code: 'code',
        token: await signIdToken({ sub, email, nonce, sid }),
      });

      const logoutToken = await signLogoutToken({ sid, sub: `different-${sub}` });
      const response = await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .type('form')
        .send({ logout_token: logoutToken });
      expect(response.status).toBe(400);
    });

    it('revokes by sid only and by sub only', async () => {
      const setupSession = async (): Promise<{
        email: string;
        sub: string;
        sid: string;
      }> => {
        const email = `sso-test-${unique()}@example.com`;
        const sub = `sub-${unique()}`;
        const sid = `sid-${unique()}`;
        const { state, nonce, stateCookie } = await startLogin();
        const callback = await completeCallback({
          state,
          stateCookie,
          code: 'code',
          token: await signIdToken({ sub, email, nonce, sid }),
        });
        expect(callback.status).toBe(302);
        return { email, sub, sid };
      };

      const sidOnly = await setupSession();
      const sidOnlyResponse = await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .type('form')
        .send({ logout_token: await signLogoutToken({ sid: sidOnly.sid }) });
      expect(sidOnlyResponse.status).toBe(200);
      const sidOnlyUser = await prisma.user.findUniqueOrThrow({
        where: { email: sidOnly.email },
        include: { ssoSessions: true, refreshTokens: true },
      });
      expect(sidOnlyUser.ssoSessions[0]?.revokedAt).not.toBeNull();
      expect(sidOnlyUser.refreshTokens.every((token) => token.revokedAt !== null)).toBe(true);

      const subOnly = await setupSession();
      const subOnlyResponse = await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .type('form')
        .send({ logout_token: await signLogoutToken({ sub: subOnly.sub }) });
      expect(subOnlyResponse.status).toBe(200);
      const subOnlyUser = await prisma.user.findUniqueOrThrow({
        where: { email: subOnly.email },
        include: { ssoSessions: true, refreshTokens: true },
      });
      expect(subOnlyUser.ssoSessions[0]?.revokedAt).not.toBeNull();
      expect(subOnlyUser.refreshTokens.every((token) => token.revokedAt !== null)).toBe(true);
    });

    it('rejects a logout token with neither sid nor sub and revokes nothing', async () => {
      const { state, nonce, stateCookie } = await startLogin();
      const email = `sso-test-${unique()}@example.com`;
      const sid = `sid-${unique()}`;
      const callback = await completeCallback({
        state,
        stateCookie,
        code: 'code',
        token: await signIdToken({ sub: `sub-${unique()}`, email, nonce, sid }),
      });
      expect(callback.status).toBe(302);

      const response = await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .type('form')
        .send({ logout_token: await signLogoutToken({}) });
      expect(response.status).toBe(400);
      const user = await prisma.user.findUniqueOrThrow({
        where: { email },
        include: { ssoSessions: true, refreshTokens: true },
      });
      expect(user.ssoSessions[0]?.revokedAt).toBeNull();
      expect(user.refreshTokens.every((token) => token.revokedAt === null)).toBe(true);
    });

    it('returns 404 when back-channel logout is disabled', async () => {
      runtimeConfig.sso.backchannelLogoutEnabled = false;
      const response = await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .type('form')
        .send({ logout_token: await signLogoutToken({ sub: `sub-${unique()}` }) });
      expect(response.status).toBe(404);
    });
  });

  describe('account profile synchronization', () => {
    it('provisions names and locale and updates them on existing identity logins', async () => {
      const email = `sso-test-${unique()}@example.com`;
      const sub = `sub-${unique()}`;

      const first = await startLogin();
      const firstResponse = await completeCallback({
        state: first.state,
        stateCookie: first.stateCookie,
        code: 'code',
        token: await signIdToken({
          sub,
          email,
          nonce: first.nonce,
          given_name: 'Ada',
          family_name: 'Lovelace',
          preferred_username: 'ada',
          locale: 'de',
        }),
      });
      expect(firstResponse.status).toBe(302);

      let user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.firstName).toBe('Ada');
      expect(user.lastName).toBe('Lovelace');
      expect(user.locale).toBe('de');

      const second = await startLogin();
      await completeCallback({
        state: second.state,
        stateCookie: second.stateCookie,
        code: 'code',
        token: await signIdToken({
          sub,
          email,
          nonce: second.nonce,
          given_name: 'Grace',
          family_name: 'Hopper',
          locale: 'fr',
        }),
      });
      user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.firstName).toBe('Grace');
      expect(user.lastName).toBe('Hopper');
      expect(user.locale).toBe('fr');

      const third = await startLogin();
      await completeCallback({
        state: third.state,
        stateCookie: third.stateCookie,
        code: 'code',
        token: await signIdToken({
          sub,
          email,
          nonce: third.nonce,
          preferred_username: 'g.hopper',
          locale: 'zz',
        }),
      });
      user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.firstName).toBe('g.hopper');
      expect(user.lastName).toBe('g.hopper');
      expect(user.locale).toBe('fr');

      const fourth = await startLogin();
      await completeCallback({
        state: fourth.state,
        stateCookie: fourth.stateCookie,
        code: 'code',
        token: await signIdToken({ sub, email, nonce: fourth.nonce }),
      });
      const unchanged = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(unchanged.firstName).toBe('g.hopper');
      expect(unchanged.lastName).toBe('g.hopper');
      expect(unchanged.locale).toBe('fr');
    });

    it('falls back to English and the email local part when optional claims are unusable', async () => {
      const email = `sso-test-${unique()}@example.com`;
      const { state, stateCookie, nonce } = await startLogin();
      const response = await completeCallback({
        state,
        stateCookie,
        code: 'code',
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email,
          nonce,
          locale: 'zz',
          preferred_username: '',
        }),
      });
      expect(response.status).toBe(302);

      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.locale).toBe('en');
      expect(user.firstName).toBe(email.split('@')[0]);
      expect(user.lastName).toBe('-');
    });

    it('uses null request metadata when provisioning directly without session info', async () => {
      const email = `sso-test-${unique()}@example.com`;
      const { state, nonce } = await startLogin();
      currentIdToken = await signIdToken({
        sub: `sub-${unique()}`,
        email,
        nonce,
      });

      const result = await completeSsoCallback({
        providerId: PROVIDER_ID,
        code: 'code',
        state,
        iss: undefined,
        error: undefined,
        cookieState: state,
      });

      expect(result.redirectPath).toBe('/dashboard');
      const consent = await prisma.consentRecord.findFirstOrThrow({
        where: { userId: result.userId, consentType: 'terms_of_service' },
      });
      expect(consent.ipAddress).toBeNull();
      expect(consent.userAgent).toBeNull();
    });
  });

  describe('additional account resolution paths', () => {
    it('redirects with SSO_STATE_MISSING when the callback state is absent', async () => {
      const response = await request(app)
        .get(`/api/v1/auth/sso/${PROVIDER_ID}/callback`)
        .query({ code: 'code' });
      expect(errorCodeFromRedirect(response)).toBe('SSO_STATE_MISSING');
    });

    it('rejects provisioning when a local account with the email already exists', async () => {
      const email = `sso-test-${unique()}@example.com`;
      await prisma.user.create({
        data: {
          id: crypto.randomUUID(),
          email,
          password: 'existing-local-hash',
          firstName: 'Local',
          lastName: 'User',
        },
      });
      runtimeConfig.sso.linkExistingAccounts = false;
      runtimeConfig.sso.autoProvision = true;

      const { state, stateCookie, nonce } = await startLogin();
      const response = await completeCallback({
        state,
        stateCookie,
        code: 'code',
        token: await signIdToken({
          sub: `sub-${unique()}`,
          email,
          nonce,
        }),
      });
      expect(errorCodeFromRedirect(response)).toBe('SSO_ACCOUNT_CONFLICT');
    });

    it('rejects linking when the user already has a different SSO subject for the provider', async () => {
      const email = `sso-test-${unique()}@example.com`;
      const localUser = await prisma.user.create({
        data: {
          id: crypto.randomUUID(),
          email,
          password: 'existing-local-hash',
          firstName: 'Local',
          lastName: 'User',
        },
      });
      await prisma.ssoIdentity.create({
        data: {
          id: crypto.randomUUID(),
          provider: PROVIDER_ID,
          subject: `existing-sub-${unique()}`,
          userId: localUser.id,
          emailAtLink: email,
        },
      });

      const { state, stateCookie, nonce } = await startLogin();
      const response = await completeCallback({
        state,
        stateCookie,
        code: 'code',
        token: await signIdToken({
          sub: `new-sub-${unique()}`,
          email,
          nonce,
        }),
      });
      expect(errorCodeFromRedirect(response)).toBe('SSO_ACCOUNT_CONFLICT');
    });
  });

  describe('back-channel logout edge cases', () => {
    it('accepts valid tokens for unknown sessions and subjects without revoking anything', async () => {
      const unknownSid = await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .type('form')
        .send({ logout_token: await signLogoutToken({ sid: `missing-sid-${unique()}` }) });
      expect(unknownSid.status).toBe(200);

      const unknownSub = await request(app)
        .post(`/api/v1/auth/sso/${PROVIDER_ID}/backchannel-logout`)
        .type('form')
        .send({ logout_token: await signLogoutToken({ sub: `missing-sub-${unique()}` }) });
      expect(unknownSub.status).toBe(200);
    });

    it('rejects when the service is invoked while back-channel logout is disabled', async () => {
      runtimeConfig.sso.backchannelLogoutEnabled = false;
      await expect(
        handleBackchannelLogout({ providerId: PROVIDER_ID, logoutToken: 'token' }),
      ).rejects.toMatchObject({ code: 'SSO_PROVIDER_UNKNOWN' });
    });
  });

  describe('team role mapping edge cases', () => {
    it('ignores mappings for unknown teams and full teams', async () => {
      const email = `sso-test-${unique()}@example.com`;
      const sub = `sub-${unique()}`;
      runtimeConfig.sso.teamRoleMappingEnabled = true;
      runtimeConfig.sso.teamRoleMappingRaw = JSON.stringify([
        { groupId: 'scrum-team', teamId: crypto.randomUUID(), role: 'DEVELOPERS' },
      ]);

      const missingTeam = await startLogin();
      const missingResponse = await completeCallback({
        state: missingTeam.state,
        stateCookie: missingTeam.stateCookie,
        code: 'code',
        token: await signIdToken({
          sub,
          email,
          nonce: missingTeam.nonce,
          groups: ['scrum-team'],
        }),
      });
      expect(missingResponse.status).toBe(302);

      const teamId = await createTestTeam();
      const maxSizeConfig = config as unknown as { team: { maxSize: number } };
      const originalMaxSize = maxSizeConfig.team.maxSize;
      try {
        maxSizeConfig.team.maxSize = 0;
        runtimeConfig.sso.teamRoleMappingRaw = JSON.stringify([
          { groupId: 'scrum-team', teamId, role: 'DEVELOPERS' },
        ]);
        const fullTeam = await startLogin();
        const fullResponse = await completeCallback({
          state: fullTeam.state,
          stateCookie: fullTeam.stateCookie,
          code: 'code',
          token: await signIdToken({
            sub,
            email,
            nonce: fullTeam.nonce,
            groups: ['scrum-team'],
          }),
        });
        expect(fullResponse.status).toBe(302);
        const user = await prisma.user.findUniqueOrThrow({ where: { email } });
        expect(await prisma.teamMember.count({ where: { teamId, userId: user.id } })).toBe(0);
      } finally {
        maxSizeConfig.team.maxSize = originalMaxSize;
      }
    });

    it('validates configured mappings against existing teams', async () => {
      runtimeConfig.sso.teamRoleMappingEnabled = true;
      runtimeConfig.sso.teamRoleMappingRaw = JSON.stringify([
        { groupId: 'scrum-team', teamId: crypto.randomUUID(), role: 'DEVELOPERS' },
      ]);
      await expect(validateSsoTeamRoleMappingTeams()).rejects.toThrow(/unknown team IDs/);

      const teamId = await createTestTeam();
      runtimeConfig.sso.teamRoleMappingRaw = JSON.stringify([
        { groupId: 'scrum-team', teamId, role: 'DEVELOPERS' },
      ]);
      await expect(validateSsoTeamRoleMappingTeams()).resolves.toBeUndefined();

      runtimeConfig.sso.teamRoleMappingEnabled = false;
      await expect(validateSsoTeamRoleMappingTeams()).resolves.toBeUndefined();
    });
  });

  describe('logout redirect helpers', () => {
    it('builds or omits the post-logout redirect based on configuration', async () => {
      const originalPublicUrl = runtimeConfig.app.publicUrl;
      const originalBasePath = runtimeConfig.app.basePath;
      try {
        runtimeConfig.app.publicUrl = 'http://localhost:5173';
        runtimeConfig.app.basePath = '/scrumooth';
        expect(getPostLogoutRedirectUri()).toBe('http://localhost:5173/scrumooth/login');

        runtimeConfig.app.publicUrl = 'http://localhost:5173';
        runtimeConfig.app.basePath = '/';
        expect(getPostLogoutRedirectUri()).toBe('http://localhost:5173/login');

        runtimeConfig.app.publicUrl = '';
        expect(getPostLogoutRedirectUri()).toBeNull();
        await expect(buildSsoLogoutRedirect('SSO')).resolves.toBeNull();
      } finally {
        runtimeConfig.app.publicUrl = originalPublicUrl;
        runtimeConfig.app.basePath = originalBasePath;
      }
    });

    it('returns null for non-SSO logouts and disabled configurations', async () => {
      await expect(buildSsoLogoutRedirect('LOCAL')).resolves.toBeNull();
      await expect(buildSsoLogoutRedirect(null)).resolves.toBeNull();

      runtimeConfig.sso.rpInitiatedLogout = false;
      try {
        await expect(buildSsoLogoutRedirect('SSO')).resolves.toBeNull();
      } finally {
        runtimeConfig.sso.rpInitiatedLogout = true;
      }

      runtimeConfig.sso.enabled = false;
      try {
        await expect(buildSsoLogoutRedirect('SSO')).resolves.toBeNull();
      } finally {
        runtimeConfig.sso.enabled = true;
      }
    });

    it('swallows end-session discovery failures and maps non-SSO errors', async () => {
      const originalIssuerUrl = runtimeConfig.sso.issuerUrl;
      try {
        runtimeConfig.sso.issuerUrl = 'not a url';
        resetOidcCachesForTests();
        await expect(buildSsoLogoutRedirect('SSO')).resolves.toBeNull();
      } finally {
        runtimeConfig.sso.issuerUrl = originalIssuerUrl;
        resetOidcCachesForTests();
      }

      expect(getSsoCallbackErrorRedirect(new Error('boom'))).toContain('sso_error=SSO_IDP_ERROR');
    });
  });
});
