// Real end-to-end SSO integration suite backed by a Docker-hosted Keycloak.
// Requires a usable Docker daemon and the test PostgreSQL database provisioned by
// the shared Vitest global setup (TEST_DB_AUTO_PROVISION=true).
//
// Run with: pnpm run test:integration:keycloak
import crypto from 'node:crypto';

import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import prisma from '../../utils/prisma.js';
import {
  apiLogs,
  startApiProcess,
  stopApiProcess,
  type ApiProcessState,
  type ApiProfile,
} from '../helpers/apiProcess.js';
import {
  BrowserAgent,
  fetchCsrf,
  findSetCookie,
  hasLoginForm,
  jsonOf,
  locationOf,
  loginAtKeycloak,
  logoutAtKeycloak,
  startSsoLogin,
  type AgentResponse,
  type KeycloakLoginResult,
  type ParsedSetCookie,
} from '../helpers/browserAgent.js';
import { KeycloakAdminClient } from '../helpers/keycloakAdmin.js';
import {
  allocatePort,
  checkDockerAvailability,
  getKeycloakLogsTail,
  isKeycloakContainerRunning,
  KEYCLOAK_CLIENT_ID,
  KEYCLOAK_REALM,
  startKeycloakContainer,
  stopKeycloakContainer,
  sweepStaleKeycloakContainers,
  type KeycloakContainer,
} from '../helpers/keycloakContainer.js';

const REQUIRE_KEYCLOAK = process.env.SSO_KEYCLOAK_REQUIRED === 'true';
const dockerAvailability = await checkDockerAvailability();

if (!dockerAvailability.ok && !REQUIRE_KEYCLOAK) {
  console.warn(
    `[sso-keycloak] Skipping real Keycloak integration suite: ${dockerAvailability.reason}. ` +
      'Set SSO_KEYCLOAK_REQUIRED=true to fail instead.',
  );
}

const describeKeycloak = dockerAvailability.ok || REQUIRE_KEYCLOAK ? describe : describe.skip;

const ADMIN_PASSWORD = `Admin-${crypto.randomBytes(24).toString('hex')}`;
const CLIENT_SECRET = crypto.randomBytes(24).toString('hex');
const USER_PASSWORD = `User-${crypto.randomBytes(18).toString('hex')}!`;
const JWT_SECRET = crypto.randomBytes(48).toString('hex');
const TEST_DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/scrumooth_test';

const ALL_PROFILES: ApiProfile[] = [
  'primary',
  'strict',
  'noLink',
  'badSecret',
  'linkClear',
  'ssoDisabled',
];

const FIXTURE_EMAILS = {
  alice: 'alice@example.com',
  dana: 'dana@example.com',
  newcomer: 'newcomer@example.com',
  bob: 'bob@example.com',
  unverified: 'unverified@example.com',
  carol: 'carol@example.org',
  disabled: 'disabled@example.com',
} as const;
const ALL_FIXTURE_EMAILS = Object.values(FIXTURE_EMAILS);

const INVALID_PASSWORD = `Wrong-${crypto.randomBytes(12).toString('hex')}`;
const LOCAL_PASSWORD = `Local-${crypto.randomBytes(12).toString('hex')}!`;
const LOGIN_TIMEOUT_MS = 10_000;

let kc: KeycloakContainer;
let admin: KeycloakAdminClient;
let primary: ApiProcessState;
const profilePorts = new Map<ApiProfile, number>();
const allProcesses: ApiProcessState[] = [];
const kcUserIds = new Map<string, string>();
const createdTeamIds = new Set<string>();
const sensitiveValues = new Set<string>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function recordSensitive(...values: Array<string | null | undefined>): void {
  for (const value of values) {
    if (value && value.length >= 8) {
      sensitiveValues.add(value);
    }
  }
}

function fixtureUserId(email: string): string {
  const id = kcUserIds.get(email);
  if (!id) {
    throw new Error(`Keycloak fixture user id missing for ${email}`);
  }
  return id;
}

function primaryPort(): number {
  const port = profilePorts.get('primary');
  if (port === undefined) {
    throw new Error('Primary API port has not been allocated');
  }
  return port;
}

function callbackRedirectUri(api: ApiProcessState): string {
  return `${api.baseUrl}/api/v1/auth/sso/keycloak/callback`;
}

async function startProfile(profile: ApiProfile): Promise<ApiProcessState> {
  const port = profilePorts.get(profile);
  if (port === undefined) {
    throw new Error(`No port allocated for profile ${profile}`);
  }
  const state = await startApiProcess({
    profile,
    port,
    databaseUrl: TEST_DATABASE_URL,
    kcPort: kc.port,
    clientId: KEYCLOAK_CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    jwtSecret: JWT_SECRET,
  });
  allProcesses.push(state);
  return state;
}

async function cleanupTestData(): Promise<void> {
  if (createdTeamIds.size > 0) {
    await prisma.team.deleteMany({ where: { id: { in: [...createdTeamIds] } } });
    createdTeamIds.clear();
  }
  await prisma.user.deleteMany({ where: { email: { in: ALL_FIXTURE_EMAILS } } });
  await prisma.ssoLoginState.deleteMany({});
}

async function seedLocalUser(
  email: string,
  password: string,
): Promise<{ id: string; passwordHash: string }> {
  const passwordHash = await bcrypt.hash(password, 4);
  const id = crypto.randomUUID();
  await prisma.user.create({
    data: {
      id,
      email,
      password: passwordHash,
      firstName: 'Local',
      lastName: 'User',
      termsAcceptedAt: new Date(),
    },
  });
  return { id, passwordHash };
}

async function seedTeamMembership(
  userId: string,
  role: 'PRODUCT_OWNER' | 'SCRUM_MASTER' | 'DEVELOPERS',
): Promise<string> {
  const teamId = crypto.randomUUID();
  await prisma.team.create({
    data: {
      id: teamId,
      name: `sso-kc-team-${crypto.randomBytes(6).toString('hex')}`,
    },
  });
  await prisma.teamMember.create({
    data: {
      id: crypto.randomUUID(),
      teamId,
      userId,
      role,
    },
  });
  createdTeamIds.add(teamId);
  return teamId;
}

async function seedPasswordResetToken(userId: string): Promise<string> {
  const id = crypto.randomUUID();
  await prisma.passwordResetToken.create({
    data: {
      id,
      userId,
      tokenHash: crypto.createHash('sha256').update(`reset-${crypto.randomUUID()}`).digest('hex'),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  return id;
}

function decodeAccessToken(token: string): {
  sub: string;
  email: string;
  iat: number;
  exp: number;
} {
  return jwt.verify(token, JWT_SECRET) as {
    sub: string;
    email: string;
    iat: number;
    exp: number;
  };
}

function isClearedCookie(cookie: ParsedSetCookie | undefined): boolean {
  if (!cookie) return false;
  return (
    cookie.maxAge === 0 ||
    cookie.value === '' ||
    (cookie.expires !== null && cookie.expires.getTime() <= 0)
  );
}

function expectStateCookieCleared(response: AgentResponse): void {
  const cookie = findSetCookie(response.setCookies, 'sso_state');
  expect(cookie).toBeDefined();
  expect(isClearedCookie(cookie)).toBe(true);
}

function expectSsoErrorRedirect(response: AgentResponse, api: ApiProcessState, code: string): void {
  expect(response.status).toBe(302);
  expect(locationOf(response)).toBe(`${api.baseUrl}/login?sso_error=${code}`);
  expectStateCookieCleared(response);
}

async function obtainAuthorizationCode(
  api: ApiProcessState,
  email: string,
  redirect = '/dashboard',
): Promise<{
  agent: BrowserAgent;
  started: Awaited<ReturnType<typeof startSsoLogin>>;
  login: Extract<KeycloakLoginResult, { kind: 'code' }>;
}> {
  const agent = new BrowserAgent();
  const started = await startSsoLogin(agent, api.baseUrl, redirect);
  const login = await loginAtKeycloak(agent, {
    authorizeUrl: started.authorizeUrl,
    username: email,
    password: USER_PASSWORD,
  });
  if (login.kind !== 'code') {
    throw new Error(
      `Keycloak login for ${email} did not produce an authorization code: ${JSON.stringify(login)}`,
    );
  }
  recordSensitive(started.state, started.nonce, login.code);
  return { agent, started, login };
}

async function completeSuccessfulLogin(
  api: ApiProcessState,
  email: string,
  redirect = '/dashboard',
): Promise<{
  agent: BrowserAgent;
  started: Awaited<ReturnType<typeof startSsoLogin>>;
  login: Extract<KeycloakLoginResult, { kind: 'code' }>;
  callback: AgentResponse;
}> {
  const artifacts = await obtainAuthorizationCode(api, email, redirect);
  const callback = await artifacts.agent.request(artifacts.login.callbackUrl);
  return { ...artifacts, callback };
}

async function requestCallback(
  agent: BrowserAgent,
  api: ApiProcessState,
  params: Record<string, string>,
): Promise<AgentResponse> {
  const url = new URL(callbackRedirectUri(api));
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return agent.request(url.toString());
}

async function authedRequest(
  api: ApiProcessState,
  agent: BrowserAgent,
  method: string,
  path: string,
  body?: unknown,
): Promise<AgentResponse> {
  const csrf = await fetchCsrf(agent, api.baseUrl);
  const headers: Record<string, string> = { 'x-csrf-token': csrf.token };
  let payload: string | undefined;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  return agent.request(`${api.baseUrl}${path}`, {
    method,
    headers,
    body: payload,
  });
}

async function localLogin(
  api: ApiProcessState,
  email: string,
  password: string,
): Promise<{ agent: BrowserAgent; response: AgentResponse }> {
  const agent = new BrowserAgent();
  const response = await authedRequest(api, agent, 'POST', '/api/v1/auth/login', {
    email,
    password,
  });
  return { agent, response };
}

async function replayRefreshCookie(
  api: ApiProcessState,
  refreshToken: string,
): Promise<AgentResponse> {
  const agent = new BrowserAgent();
  const csrf = await fetchCsrf(agent, api.baseUrl);
  agent.jar.set('refreshToken', refreshToken);
  return agent.request(`${api.baseUrl}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { 'x-csrf-token': csrf.token },
  });
}

interface UserWithSsoRelations {
  id: string;
  email: string;
  password: string | null;
  firstName: string;
  lastName: string;
  termsAcceptedAt: Date | null;
  ssoIdentities: Array<{ provider: string; subject: string }>;
  ssoSessions: Array<{ id: string; sid: string; revokedAt: Date | null }>;
  refreshTokens: Array<{
    id: string;
    tokenHash: string | null;
    authMethod: string;
    ssoSessionId: string | null;
    revokedAt: Date | null;
  }>;
  consentRecords: Array<{ consentType: string }>;
  passwordResetTokens: Array<{ id: string; usedAt: Date | null }>;
  teamMemberships: Array<{ teamId: string; role: string }>;
}

async function findUserWithSsoRelations(email: string): Promise<UserWithSsoRelations | null> {
  return prisma.user.findUnique({
    where: { email },
    include: {
      ssoIdentities: true,
      ssoSessions: { orderBy: { createdAt: 'asc' } },
      refreshTokens: true,
      consentRecords: true,
      passwordResetTokens: true,
      teamMemberships: true,
    },
  });
}

async function waitFor(
  label: string,
  timeoutMs: number,
  predicate: () => Promise<boolean>,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(250);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

describeKeycloak('SSO real Keycloak integration', () => {
  beforeAll(async () => {
    if (!dockerAvailability.ok) {
      throw new Error(
        `Docker is required for the real Keycloak integration suite but is not usable: ` +
          `${dockerAvailability.reason}. Start the Docker daemon or unset SSO_KEYCLOAK_REQUIRED to skip locally.`,
      );
    }

    await cleanupTestData();
    await sweepStaleKeycloakContainers();

    for (const profile of ALL_PROFILES) {
      profilePorts.set(profile, await allocatePort());
    }

    kc = await startKeycloakContainer({
      apiPorts: ALL_PROFILES.map((profile) => {
        const port = profilePorts.get(profile);
        if (port === undefined) throw new Error(`Missing port for ${profile}`);
        return port;
      }),
      adminPassword: ADMIN_PASSWORD,
      clientSecret: CLIENT_SECRET,
      userPassword: USER_PASSWORD,
    });
    recordSensitive(ADMIN_PASSWORD, CLIENT_SECRET, USER_PASSWORD, JWT_SECRET);

    admin = new KeycloakAdminClient({
      baseUrl: kc.baseUrl,
      realmName: KEYCLOAK_REALM,
      adminUsername: kc.adminUsername,
      adminPassword: kc.adminPassword,
    });

    // Preflight: admin API works, all fixture users exist and the registered client
    // matches the callback/back-channel/PKCE configuration this suite relies on.
    const adminToken = await admin.getAccessToken();
    expect(adminToken.length).toBeGreaterThan(0);

    for (const email of ALL_FIXTURE_EMAILS) {
      const user = await admin.findUserByUsername(email);
      if (!user?.id) {
        throw new Error(`Keycloak preflight failed: fixture user ${email} was not imported`);
      }
      kcUserIds.set(email, user.id);
    }

    primary = await startProfile('primary');
    const client = await admin.getClientByClientId(KEYCLOAK_CLIENT_ID);
    if (!client?.id) {
      throw new Error(`Keycloak preflight failed: client ${KEYCLOAK_CLIENT_ID} was not imported`);
    }
    const redirectUris = client.redirectUris ?? [];
    for (const profile of ALL_PROFILES) {
      const port = profilePorts.get(profile);
      if (port === undefined) continue;
      const expected = `http://127.0.0.1:${port}/api/v1/auth/sso/keycloak/callback`;
      if (!redirectUris.includes(expected)) {
        throw new Error(`Keycloak preflight failed: redirect URI ${expected} is not registered`);
      }
    }
    const attributes = client.attributes ?? {};
    if (attributes['pkce.code.challenge.method'] !== 'S256') {
      throw new Error('Keycloak preflight failed: client does not enforce PKCE S256');
    }
    if (
      attributes['backchannel.logout.url'] !==
      `http://host.docker.internal:${primaryPort()}/api/v1/auth/sso/keycloak/backchannel-logout`
    ) {
      throw new Error('Keycloak preflight failed: back-channel logout URL is not configured');
    }
    const defaultScopes = await admin.getClientDefaultScopeNames(client.id);
    expect(defaultScopes).toEqual(expect.arrayContaining(['profile', 'email']));
  });

  afterEach(async () => {
    await cleanupTestData();
  });

  afterAll(async () => {
    const problems: string[] = [];
    const runStep = async (label: string, step: () => Promise<void>): Promise<void> => {
      try {
        await step();
      } catch (error) {
        problems.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
      }
    };

    for (const process of allProcesses) {
      await runStep(`stop API process (${process.profile})`, () => stopApiProcess(process));
    }
    if (kc) {
      await runStep('stop Keycloak container', async () => {
        await stopKeycloakContainer(kc);
      });
    }
    await runStep('cleanup test data', cleanupTestData);

    // Log hygiene across every API process spawned during this suite.
    const logs = allProcesses.map((process) => apiLogs(process)).join('\n');
    const checkLogs = (): void => {
      for (const secret of [ADMIN_PASSWORD, CLIENT_SECRET, USER_PASSWORD, JWT_SECRET]) {
        expect(logs).not.toContain(secret);
      }
      for (const value of sensitiveValues) {
        expect(logs).not.toContain(value);
      }
      expect(logs).not.toMatch(/eyJhbGciOi/);
      expect(logs).not.toMatch(/[?&]code=/);
      expect(logs).not.toMatch(/[?&]state=/);
      expect(logs).not.toMatch(/logout_token=/);
      const ssoLines = logs
        .split('\n')
        .filter((line) => line.includes('sso.login') || line.includes('sso.account'))
        .join('\n');
      expect(ssoLines).not.toContain('@example.');
    };
    await runStep('log hygiene assertions', async () => {
      checkLogs();
    });

    await runStep('assert teardown completeness', async () => {
      if (kc) {
        expect(await isKeycloakContainerRunning(kc)).toBe(false);
      }
      for (const process of allProcesses) {
        expect(process.exited).toBe(true);
      }
      const remainingUsers = await prisma.user.count({
        where: { email: { in: ALL_FIXTURE_EMAILS } },
      });
      expect(remainingUsers).toBe(0);
    });

    if (problems.length > 0) {
      throw new Error(`Keycloak suite teardown failed:\n- ${problems.join('\n- ')}`);
    }
  });

  describe('provider discovery and authorization start', () => {
    it('S1: exposes the configured provider without disclosing issuer or secrets', async () => {
      const agent = new BrowserAgent();
      const response = await agent.request(`${primary.baseUrl}/api/v1/auth/providers`);
      expect(response.status).toBe(200);
      const payload = jsonOf<{
        success: boolean;
        data: { providers: Array<{ id: string; displayName: string; loginUrl: string }> };
      }>(response);
      expect(payload.success).toBe(true);
      expect(payload.data.providers).toEqual([
        {
          id: 'keycloak',
          displayName: 'Scrumooth Test SSO',
          loginUrl: '/api/v1/auth/sso/keycloak/start',
        },
      ]);
      expect(response.body).not.toContain(kc.baseUrl);
      expect(response.body).not.toContain(CLIENT_SECRET);
      expect(response.body).not.toContain(KEYCLOAK_CLIENT_ID);
    });

    it('S2: builds a real PKCE authorization request from Keycloak discovery', async () => {
      const agent = new BrowserAgent();
      const started = await startSsoLogin(agent, primary.baseUrl, '/backlog');
      recordSensitive(started.state, started.nonce);

      expect(started.authorizeUrl.origin).toBe(kc.baseUrl);
      expect(started.authorizeUrl.pathname).toBe(
        `/realms/${KEYCLOAK_REALM}/protocol/openid-connect/auth`,
      );
      const params = started.authorizeUrl.searchParams;
      expect(params.get('client_id')).toBe(KEYCLOAK_CLIENT_ID);
      expect(params.get('redirect_uri')).toBe(callbackRedirectUri(primary));
      expect(params.get('response_type')).toBe('code');
      const scopes = (params.get('scope') ?? '').split(' ');
      expect(scopes).toEqual(expect.arrayContaining(['openid', 'profile', 'email']));
      expect(params.get('state')).toBe(started.state);
      expect(params.get('state')?.length).toBeGreaterThanOrEqual(43);
      expect(params.get('nonce')).toBe(started.nonce);
      expect(params.get('nonce')?.length).toBeGreaterThanOrEqual(43);
      expect(params.get('code_challenge_method')).toBe('S256');
      expect(params.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(params.get('client_secret')).toBeNull();
      expect(started.authorizeUrl.toString()).not.toContain(CLIENT_SECRET);

      expect(started.stateCookieName).toBe('sso_state');
      expect(started.stateCookieValue).toBe(started.state);
      const stateCookie = findSetCookie(started.response.setCookies, 'sso_state');
      expect(stateCookie).toBeDefined();
      expect(stateCookie?.httpOnly).toBe(true);
      expect(stateCookie?.secure).toBe(false);
      expect(stateCookie?.sameSite?.toLowerCase()).toBe('lax');
      expect(stateCookie?.path).toBe('/');
      expect(stateCookie?.maxAge).toBe(120);
    });
  });

  describe('successful SSO flows', () => {
    it('S3: JIT provisions a passwordless user with real Keycloak tokens and claims', async () => {
      const email = FIXTURE_EMAILS.alice;
      const { agent, started, login, callback } = await completeSuccessfulLogin(
        primary,
        email,
        '/dashboard',
      );

      expect(callback.status).toBe(302);
      expect(locationOf(callback)).toBe('/dashboard');
      expect(callback.body).not.toContain('id_token');
      expect(locationOf(callback)).not.toContain('id_token');
      expectStateCookieCleared(callback);

      const accessCookie = findSetCookie(callback.setCookies, 'accessToken');
      const refreshCookie = findSetCookie(callback.setCookies, 'refreshToken');
      expect(accessCookie).toBeDefined();
      expect(refreshCookie).toBeDefined();
      expect(accessCookie?.httpOnly).toBe(true);
      expect(accessCookie?.sameSite?.toLowerCase()).toBe('strict');
      expect(accessCookie?.path).toBe('/');
      expect(refreshCookie?.httpOnly).toBe(true);
      expect(refreshCookie?.sameSite?.toLowerCase()).toBe('strict');
      const cookieNames = callback.setCookies.map((cookie) => cookie.name);
      for (const forbidden of ['id_token', 'access_token', 'refresh_token', 'session_state']) {
        expect(cookieNames).not.toContain(forbidden);
      }
      expect(agent.jar.get('accessToken')).toBe(accessCookie?.value);
      expect(agent.jar.get('refreshToken')).toBe(refreshCookie?.value);

      const tokenPayload = decodeAccessToken(accessCookie?.value ?? '');
      expect(tokenPayload.email).toBe(email);
      expect(tokenPayload.exp - tokenPayload.iat).toBe(900);

      const user = await findUserWithSsoRelations(email);
      expect(user).not.toBeNull();
      if (!user) throw new Error('expected provisioned user');
      expect(tokenPayload.sub).toBe(user.id);
      expect(user).toMatchObject({
        email,
        password: null,
        firstName: 'Ada',
        lastName: 'Lovelace',
      });
      expect(user.termsAcceptedAt).not.toBeNull();
      expect(user.ssoIdentities).toHaveLength(1);
      expect(user.ssoIdentities[0]).toMatchObject({
        provider: 'keycloak',
        subject: fixtureUserId(email),
      });
      expect(user.ssoSessions).toHaveLength(1);
      const ssoSession = user.ssoSessions[0];
      expect(ssoSession?.sid.length).toBeGreaterThan(0);
      const callbackUrl = new URL(login.callbackUrl);
      const keycloakSessionState = callbackUrl.searchParams.get('session_state');
      if (keycloakSessionState) {
        expect(ssoSession?.sid).toBe(keycloakSessionState);
      }
      expect(user.consentRecords.some((record) => record.consentType === 'terms_of_service')).toBe(
        true,
      );
      expect(user.refreshTokens).toHaveLength(1);
      const refreshRecord = user.refreshTokens[0];
      expect(refreshRecord?.authMethod).toBe('SSO');
      expect(refreshRecord?.ssoSessionId).toBe(ssoSession?.id);
      expect(refreshRecord?.revokedAt).toBeNull();
      expect(refreshRecord?.tokenHash).toBe(
        crypto
          .createHash('sha256')
          .update(refreshCookie?.value ?? '')
          .digest('hex'),
      );
      expect(refreshRecord?.tokenHash).not.toBe(refreshCookie?.value);

      const me = await agent.request(`${primary.baseUrl}/api/v1/auth/me`);
      expect(me.status).toBe(200);
      const mePayload = jsonOf<{
        data: { email: string; hasPassword: boolean; authMethods: string[]; password?: string };
      }>(me);
      expect(mePayload.data.email).toBe(email);
      expect(mePayload.data.hasPassword).toBe(false);
      expect(mePayload.data.authMethods).toEqual(['SSO']);
      expect(mePayload.data.password).toBeUndefined();

      const sessions = await agent.request(`${primary.baseUrl}/api/v1/auth/sessions`);
      expect(sessions.status).toBe(200);
      const sessionsPayload = jsonOf<{ data: Array<{ authMethod: string }> }>(sessions);
      expect(sessionsPayload.data).toHaveLength(1);
      expect(sessionsPayload.data[0]?.authMethod).toBe('SSO');

      expect(callbackUrl.searchParams.get('state')).toBe(started.state);
    });

    it('S4: repeat login reuses the identity and refreshes profile fields', async () => {
      const email = FIXTURE_EMAILS.alice;
      const first = await completeSuccessfulLogin(primary, email);
      expect(first.callback.status).toBe(302);
      const firstUser = await findUserWithSsoRelations(email);
      expect(firstUser).not.toBeNull();
      if (!firstUser) throw new Error('expected user');

      try {
        await admin.updateUser(fixtureUserId(email), {
          firstName: 'Augusta',
          lastName: 'King',
        });
        const second = await completeSuccessfulLogin(primary, email);
        expect(second.callback.status).toBe(302);
        expect(locationOf(second.callback)).toBe('/dashboard');

        const updated = await findUserWithSsoRelations(email);
        expect(updated).not.toBeNull();
        if (!updated) throw new Error('expected updated user');
        expect(updated.id).toBe(firstUser.id);
        expect(updated.ssoIdentities).toHaveLength(1);
        expect(updated.ssoIdentities[0]?.subject).toBe(fixtureUserId(email));
        expect(updated.firstName).toBe('Augusta');
        expect(updated.lastName).toBe('King');
        expect(updated.ssoSessions).toHaveLength(2);
        expect(updated.refreshTokens).toHaveLength(2);
      } finally {
        await admin.updateUser(fixtureUserId(email), { firstName: 'Ada', lastName: 'Lovelace' });
      }
    });

    it('S5: refresh rotation preserves the SSO session link and revokes the old token', async () => {
      const email = FIXTURE_EMAILS.alice;
      const { agent } = await completeSuccessfulLogin(primary, email);
      const firstRefresh = agent.jar.get('refreshToken');
      expect(firstRefresh).toBeTruthy();
      recordSensitive(firstRefresh);

      const refreshResponse = await authedRequest(primary, agent, 'POST', '/api/v1/auth/refresh');
      expect(refreshResponse.status).toBe(200);
      const secondRefresh = agent.jar.get('refreshToken');
      expect(secondRefresh).toBeTruthy();
      expect(secondRefresh).not.toBe(firstRefresh);
      recordSensitive(secondRefresh);

      const user = await findUserWithSsoRelations(email);
      if (!user) throw new Error('expected user');
      expect(user.refreshTokens).toHaveLength(2);
      const revoked = user.refreshTokens.find(
        (token) =>
          token.tokenHash ===
          crypto
            .createHash('sha256')
            .update(firstRefresh ?? '')
            .digest('hex'),
      );
      const active = user.refreshTokens.find(
        (token) =>
          token.tokenHash ===
          crypto
            .createHash('sha256')
            .update(secondRefresh ?? '')
            .digest('hex'),
      );
      expect(revoked?.revokedAt).not.toBeNull();
      expect(active?.revokedAt).toBeNull();
      expect(active?.authMethod).toBe('SSO');
      expect(active?.ssoSessionId).toBe(revoked?.ssoSessionId);
      expect(active?.ssoSessionId).not.toBeNull();

      const replay = await replayRefreshCookie(primary, firstRefresh ?? '');
      expect(replay.status).toBe(401);
    });

    it('S6: links an existing local account by verified email and keeps password and teams', async () => {
      const email = FIXTURE_EMAILS.dana;
      const { id: localUserId } = await seedLocalUser(email, LOCAL_PASSWORD);
      const teamId = await seedTeamMembership(localUserId, 'PRODUCT_OWNER');

      const beforeLink = await localLogin(primary, email, LOCAL_PASSWORD);
      expect(beforeLink.response.status).toBe(200);

      const { agent, callback } = await completeSuccessfulLogin(primary, email);
      expect(callback.status).toBe(302);
      expect(locationOf(callback)).toBe('/dashboard');

      const linked = await findUserWithSsoRelations(email);
      if (!linked) throw new Error('expected linked user');
      expect(linked.id).toBe(localUserId);
      expect(linked.password).not.toBeNull();
      expect(linked.ssoIdentities).toHaveLength(1);
      expect(linked.ssoIdentities[0]).toMatchObject({
        provider: 'keycloak',
        subject: fixtureUserId(email),
      });
      expect(linked.teamMemberships).toHaveLength(1);
      expect(linked.teamMemberships[0]).toMatchObject({ teamId, role: 'PRODUCT_OWNER' });
      expect(linked.ssoSessions).toHaveLength(1);
      expect(linked.refreshTokens).toHaveLength(2);
      expect(linked.refreshTokens.some((token) => token.authMethod === 'SSO')).toBe(true);

      const me = await agent.request(`${primary.baseUrl}/api/v1/auth/me`);
      const mePayload = jsonOf<{ data: { hasPassword: boolean; authMethods: string[] } }>(me);
      expect(mePayload.data.hasPassword).toBe(true);
      expect(mePayload.data.authMethods).toEqual(['LOCAL', 'SSO']);

      const afterLinkLocalLogin = await localLogin(primary, email, LOCAL_PASSWORD);
      expect(afterLinkLocalLogin.response.status).toBe(200);

      const second = await completeSuccessfulLogin(primary, email);
      expect(second.callback.status).toBe(302);
      const again = await findUserWithSsoRelations(email);
      if (!again) throw new Error('expected linked user after repeat login');
      expect(again.id).toBe(localUserId);
      expect(again.ssoIdentities).toHaveLength(1);
      expect(again.ssoSessions).toHaveLength(2);
    });

    it('S7: RP-initiated logout returns a real end-session URL and terminates the IdP session', async () => {
      const email = FIXTURE_EMAILS.alice;
      const { agent } = await completeSuccessfulLogin(primary, email);
      const refreshToken = agent.jar.get('refreshToken');
      expect(refreshToken).toBeTruthy();
      recordSensitive(refreshToken);

      const logout = await authedRequest(primary, agent, 'POST', '/api/v1/auth/logout');
      expect(logout.status).toBe(200);
      const payload = jsonOf<{
        success: boolean;
        data: { message: string; redirectUrl?: string };
      }>(logout);
      expect(payload.success).toBe(true);
      expect(payload.data.message).toBeTruthy();
      expect(payload.data.redirectUrl).toBeTruthy();

      const redirectUrl = new URL(payload.data.redirectUrl ?? '');
      expect(redirectUrl.origin).toBe(kc.baseUrl);
      expect(redirectUrl.pathname).toBe(`/realms/${KEYCLOAK_REALM}/protocol/openid-connect/logout`);
      expect(redirectUrl.searchParams.get('client_id')).toBe(KEYCLOAK_CLIENT_ID);
      expect(redirectUrl.searchParams.get('post_logout_redirect_uri')).toBe(
        `http://127.0.0.1:${primary.port}/login`,
      );
      expect(redirectUrl.searchParams.get('id_token_hint')).toBeNull();

      const cleared = logout.setCookies
        .filter((cookie) => cookie.name === 'accessToken' || cookie.name === 'refreshToken')
        .map((cookie) => ({ name: cookie.name, cleared: isClearedCookie(cookie) }));
      expect(cleared).toEqual([
        { name: 'accessToken', cleared: true },
        { name: 'refreshToken', cleared: true },
      ]);

      const user = await findUserWithSsoRelations(email);
      if (!user) throw new Error('expected user');
      expect(user.ssoSessions).toHaveLength(1);
      expect(user.ssoSessions[0]?.revokedAt).not.toBeNull();
      expect(user.refreshTokens.every((token) => token.revokedAt !== null)).toBe(true);

      const replay = await replayRefreshCookie(primary, refreshToken ?? '');
      expect(replay.status).toBe(401);

      const endSession = await logoutAtKeycloak(agent, redirectUrl.toString());
      expect(endSession.status).toBe(302);
      expect(endSession.location).toBe(`http://127.0.0.1:${primary.port}/login`);

      // The Keycloak session is gone: a new authorization request with the same
      // browser session must render the login form instead of issuing a code.
      const nextStart = await startSsoLogin(agent, primary.baseUrl);
      recordSensitive(nextStart.state, nextStart.nonce);
      const authorize = await agent.request(nextStart.authorizeUrl.toString());
      expect(authorize.status).toBe(200);
      expect(hasLoginForm(authorize.body)).toBe(true);
    });

    it('S7b: local session logout keeps the existing response shape without redirectUrl', async () => {
      const email = FIXTURE_EMAILS.bob;
      await seedLocalUser(email, LOCAL_PASSWORD);
      const { agent, response } = await localLogin(primary, email, LOCAL_PASSWORD);
      expect(response.status).toBe(200);

      const logout = await authedRequest(primary, agent, 'POST', '/api/v1/auth/logout');
      expect(logout.status).toBe(200);
      const payload = jsonOf<{ success: boolean; data: Record<string, unknown> }>(logout);
      expect(payload.success).toBe(true);
      expect(payload.data['message']).toBeTruthy();
      expect(payload.data).not.toHaveProperty('redirectUrl');
    });

    it('S8: Keycloak back-channel logout revokes the matching SSO session and refresh tokens', async () => {
      const aliceEmail = FIXTURE_EMAILS.alice;
      const bobEmail = FIXTURE_EMAILS.bob;
      const aliceLogin = await completeSuccessfulLogin(primary, aliceEmail);
      const bobLogin = await completeSuccessfulLogin(primary, bobEmail);
      const aliceRefresh = aliceLogin.agent.jar.get('refreshToken');
      const aliceAccess = aliceLogin.agent.jar.get('accessToken');
      expect(aliceRefresh).toBeTruthy();
      recordSensitive(aliceRefresh, bobLogin.agent.jar.get('refreshToken'));

      const before = await findUserWithSsoRelations(aliceEmail);
      const bobBefore = await findUserWithSsoRelations(bobEmail);
      if (!before || !bobBefore) throw new Error('expected provisioned users');
      expect(before.ssoSessions[0]?.revokedAt).toBeNull();

      await admin.logoutUserSessions(fixtureUserId(aliceEmail));

      await waitFor(
        'Keycloak back-channel logout to revoke the session',
        LOGIN_TIMEOUT_MS,
        async () => {
          const current = await prisma.ssoSession.findUnique({
            where: { id: before.ssoSessions[0]?.id ?? '' },
          });
          return current?.revokedAt !== null && current?.revokedAt !== undefined;
        },
      ).catch(async (error) => {
        const logs = await getKeycloakLogsTail(kc);
        throw new Error(`${error instanceof Error ? error.message : String(error)}\n${logs}`);
      });

      const after = await findUserWithSsoRelations(aliceEmail);
      const bobAfter = await findUserWithSsoRelations(bobEmail);
      if (!after || !bobAfter) throw new Error('expected users after back-channel logout');
      expect(after.ssoSessions[0]?.revokedAt).not.toBeNull();
      expect(after.refreshTokens.every((token) => token.revokedAt !== null)).toBe(true);
      expect(bobAfter.ssoSessions[0]?.revokedAt).toBeNull();
      expect(bobAfter.refreshTokens.every((token) => token.revokedAt === null)).toBe(true);

      const refresh = await replayRefreshCookie(primary, aliceRefresh ?? '');
      expect(refresh.status).toBe(401);

      // Documented residual window: the access token remains valid until its short
      // TTL expires; refresh is already blocked.
      const me = await aliceLogin.agent.request(`${primary.baseUrl}/api/v1/auth/me`);
      expect(me.status).toBe(200);
      expect(aliceAccess).toBeTruthy();
    });
  });

  describe('failure flows', () => {
    it('F1: wrong Keycloak password never reaches the callback or provisions a user', async () => {
      const agent = new BrowserAgent();
      const started = await startSsoLogin(agent, primary.baseUrl);
      recordSensitive(started.state, started.nonce);
      const login = await loginAtKeycloak(agent, {
        authorizeUrl: started.authorizeUrl,
        username: FIXTURE_EMAILS.alice,
        password: INVALID_PASSWORD,
      });
      expect(login.kind).toBe('login-error');
      if (login.kind === 'login-error') {
        expect(login.message.toLowerCase()).toContain('invalid');
      }
      expect(agent.jar.get('accessToken')).toBeUndefined();
      expect(await prisma.user.findUnique({ where: { email: FIXTURE_EMAILS.alice } })).toBeNull();
    });

    it('F2: a disabled Keycloak account is rejected at the IdP without creating a user', async () => {
      const agent = new BrowserAgent();
      const started = await startSsoLogin(agent, primary.baseUrl);
      recordSensitive(started.state, started.nonce);
      const login = await loginAtKeycloak(agent, {
        authorizeUrl: started.authorizeUrl,
        username: FIXTURE_EMAILS.disabled,
        password: USER_PASSWORD,
      });
      expect(login.kind).toBe('login-error');
      expect(
        await prisma.user.findUnique({ where: { email: FIXTURE_EMAILS.disabled } }),
      ).toBeNull();
    });

    it('F3: an unverified IdP email is rejected with SSO_EMAIL_UNVERIFIED', async () => {
      const email = FIXTURE_EMAILS.unverified;
      const agent = new BrowserAgent();
      const started = await startSsoLogin(agent, primary.baseUrl);
      const login = await loginAtKeycloak(agent, {
        authorizeUrl: started.authorizeUrl,
        username: email,
        password: USER_PASSWORD,
      });
      recordSensitive(started.state, started.nonce);
      expect(login.kind).toBe('code');
      if (login.kind !== 'code') throw new Error('expected authorization code');
      recordSensitive(login.code);

      const callback = await agent.request(login.callbackUrl);
      expectSsoErrorRedirect(callback, primary, 'SSO_EMAIL_UNVERIFIED');
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
      expect(await prisma.user.count({ where: { email } })).toBe(0);
    });

    it('F4: an email outside the domain allowlist is rejected with SSO_DOMAIN_NOT_ALLOWED', async () => {
      const email = FIXTURE_EMAILS.carol;
      const agent = new BrowserAgent();
      const started = await startSsoLogin(agent, primary.baseUrl);
      const login = await loginAtKeycloak(agent, {
        authorizeUrl: started.authorizeUrl,
        username: email,
        password: USER_PASSWORD,
      });
      recordSensitive(started.state, started.nonce, login.kind === 'code' ? login.code : undefined);
      if (login.kind !== 'code') throw new Error('expected authorization code');

      const callback = await agent.request(login.callbackUrl);
      expectSsoErrorRedirect(callback, primary, 'SSO_DOMAIN_NOT_ALLOWED');
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
    });

    it('F5: a replayed callback fails with SSO_STATE_MISSING and resolves no second session', async () => {
      const email = FIXTURE_EMAILS.alice;
      const { agent, started, login } = await obtainAuthorizationCode(primary, email);
      const replayAgent = new BrowserAgent();
      replayAgent.jar.set(started.stateCookieName, started.stateCookieValue);

      const firstCallback = await agent.request(login.callbackUrl);
      expect(firstCallback.status).toBe(302);
      expect(locationOf(firstCallback)).toBe('/dashboard');

      const replayCallback = await replayAgent.request(login.callbackUrl);
      // The first callback consumed the state row, so the replay sees no state.
      expectSsoErrorRedirect(replayCallback, primary, 'SSO_STATE_MISSING');

      const user = await findUserWithSsoRelations(email);
      if (!user) throw new Error('expected provisioned user');
      expect(user.ssoSessions).toHaveLength(1);
      expect(user.refreshTokens).toHaveLength(1);
    });

    it('F6: missing, tampered, or absent state cookies are rejected without a session', async () => {
      const email = FIXTURE_EMAILS.alice;

      const first = await obtainAuthorizationCode(primary, email);
      const noCookieAgent = new BrowserAgent();
      const missingCookie = await noCookieAgent.request(first.login.callbackUrl);
      expectSsoErrorRedirect(missingCookie, primary, 'SSO_STATE_INVALID');
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();

      const second = await obtainAuthorizationCode(primary, email);
      second.agent.jar.set(second.started.stateCookieName, `${second.started.stateCookieValue}x`);
      const tamperedCookie = await second.agent.request(second.login.callbackUrl);
      expectSsoErrorRedirect(tamperedCookie, primary, 'SSO_STATE_INVALID');
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();

      const third = await startSsoLogin(new BrowserAgent(), primary.baseUrl);
      recordSensitive(third.state, third.nonce);
      const stateRowCount = await prisma.ssoLoginState.count();
      expect(stateRowCount).toBeGreaterThan(0);
      const missingStateAgent = new BrowserAgent();
      const missingState = await requestCallback(missingStateAgent, primary, {
        code: 'irrelevant',
      });
      expectSsoErrorRedirect(missingState, primary, 'SSO_STATE_MISSING');
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
    });

    it('F7: an IdP error response maps to SSO_IDP_ERROR without reflecting the description', async () => {
      const agent = new BrowserAgent();
      const started = await startSsoLogin(agent, primary.baseUrl);
      recordSensitive(started.state, started.nonce);
      const marker = `IDP-ERROR-MARKER-${crypto.randomBytes(8).toString('hex')}`;
      recordSensitive(marker);

      const callback = await requestCallback(agent, primary, {
        error: 'access_denied',
        error_description: marker,
        state: started.state,
      });
      expectSsoErrorRedirect(callback, primary, 'SSO_IDP_ERROR');
      expect(locationOf(callback) ?? '').not.toContain(marker);
      expect(await prisma.ssoLoginState.count()).toBe(0);
    });

    it('F8: a mismatched RFC 9207 issuer is rejected with SSO_IDP_ERROR', async () => {
      const email = FIXTURE_EMAILS.alice;
      const { agent, login } = await obtainAuthorizationCode(primary, email);
      const callbackUrl = new URL(login.callbackUrl);
      callbackUrl.searchParams.set('iss', 'https://evil.example');
      const callback = await agent.request(callbackUrl.toString());
      expectSsoErrorRedirect(callback, primary, 'SSO_IDP_ERROR');
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
    });

    it('F9: a tampered authorization code fails token exchange with SSO_EXCHANGE_FAILED', async () => {
      const email = FIXTURE_EMAILS.alice;
      const { agent, login } = await obtainAuthorizationCode(primary, email);
      const callbackUrl = new URL(login.callbackUrl);
      callbackUrl.searchParams.set('code', `${login.code}x`);
      const callback = await agent.request(callbackUrl.toString());
      expectSsoErrorRedirect(callback, primary, 'SSO_EXCHANGE_FAILED');
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
    });

    it('F14: back-channel logout rejects malformed requests and keeps the CSRF exemption exact', async () => {
      const aliceLogin = await completeSuccessfulLogin(primary, FIXTURE_EMAILS.alice);
      expect(aliceLogin.callback.status).toBe(302);
      recordSensitive(aliceLogin.agent.jar.get('refreshToken'));
      const before = await findUserWithSsoRelations(FIXTURE_EMAILS.alice);
      if (!before) throw new Error('expected user');

      const endpoint = `${primary.baseUrl}/api/v1/auth/sso/keycloak/backchannel-logout`;
      const agent = new BrowserAgent();
      const postForm = (
        url: string,
        body: string,
        contentType = 'application/x-www-form-urlencoded',
      ) => agent.request(url, { method: 'POST', headers: { 'content-type': contentType }, body });

      const bogusToken = await postForm(endpoint, 'logout_token=not-a-jwt');
      expect(bogusToken.status).toBe(400);
      expect(bogusToken.body).toBe('');

      const missingToken = await postForm(endpoint, 'other=value');
      expect(missingToken.status).toBe(400);
      expect(missingToken.body).toBe('');

      const duplicateToken = await postForm(endpoint, 'logout_token=a&logout_token=b');
      expect(duplicateToken.status).toBe(400);

      const jsonBody = await postForm(endpoint, '{}', 'application/json');
      expect(jsonBody.status).toBe(400);

      const hugeToken = await postForm(endpoint, `logout_token=${'a'.repeat(17 * 1024)}`);
      expect(hugeToken.status).toBe(413);

      const hugeBody = await postForm(endpoint, `logout_token=${'a'.repeat(70 * 1024)}`);
      expect(hugeBody.status).toBe(413);

      const trailingSlash = await postForm(`${endpoint}/`, 'logout_token=not-a-jwt');
      expect(trailingSlash.status).toBe(403);
      const trailingSlashPayload = jsonOf<{ success: boolean; error: { code: string } }>(
        trailingSlash,
      );
      expect(trailingSlashPayload.success).toBe(false);

      const queryString = await postForm(`${endpoint}?x=1`, 'logout_token=not-a-jwt');
      expect(queryString.status).toBe(403);

      const after = await findUserWithSsoRelations(FIXTURE_EMAILS.alice);
      expect(after?.ssoSessions[0]?.revokedAt).toBeNull();
      expect(after?.refreshTokens.every((token) => token.revokedAt === null)).toBe(true);
    });

    it('F15: SSO-only users cannot use local login or password flows', async () => {
      const email = FIXTURE_EMAILS.alice;
      const { agent } = await completeSuccessfulLogin(primary, email);
      recordSensitive(agent.jar.get('refreshToken'));

      const local = await localLogin(
        primary,
        email,
        `Any-${crypto.randomBytes(8).toString('hex')}!`,
      );
      expect(local.response.status).toBe(401);
      const localPayload = jsonOf<{ success: boolean; error: { message: string } }>(local.response);
      expect(localPayload.success).toBe(false);
      expect(localPayload.error.message).toBe('Invalid email or password');

      const passwordChange = await authedRequest(
        primary,
        agent,
        'PUT',
        '/api/v1/auth/me/password',
        { currentPassword: 'CurrentPassword123!', newPassword: 'NewPassword123!' },
      );
      expect(passwordChange.status).toBe(400);
      const passwordPayload = jsonOf<{ error: { code: string; message: string } }>(passwordChange);
      expect(passwordPayload.error.code).toBe('SSO_PASSWORD_NOT_SET');
      expect(passwordPayload.error.message).not.toContain('errors:sso');

      const forgot = await authedRequest(primary, agent, 'POST', '/api/v1/auth/forgot-password', {
        email,
      });
      expect(forgot.status).toBe(200);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      const resetTokens = await prisma.passwordResetToken.count({ where: { userId: user.id } });
      expect(resetTokens).toBe(0);
    });
  });

  describe('strict profile (auto-provision and linking disabled)', () => {
    let strict: ApiProcessState;

    beforeAll(async () => {
      strict = await startProfile('strict');
    });

    afterAll(async () => {
      await stopApiProcess(strict);
    });

    it('F11: rejects an unknown verified identity with SSO_ACCOUNT_NOT_PROVISIONED', async () => {
      const email = FIXTURE_EMAILS.newcomer;
      const { agent, login } = await obtainAuthorizationCode(strict, email);
      const callback = await agent.request(login.callbackUrl);
      expectSsoErrorRedirect(callback, strict, 'SSO_ACCOUNT_NOT_PROVISIONED');
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
    });
  });

  describe('noLink profile (linking disabled, auto-provision enabled)', () => {
    let noLink: ApiProcessState;

    beforeAll(async () => {
      noLink = await startProfile('noLink');
    });

    afterAll(async () => {
      await stopApiProcess(noLink);
    });

    it('F12: rejects an existing local account with SSO_ACCOUNT_CONFLICT', async () => {
      const email = FIXTURE_EMAILS.bob;
      await seedLocalUser(email, LOCAL_PASSWORD);

      const agent = new BrowserAgent();
      const started = await startSsoLogin(agent, noLink.baseUrl);
      const login = await loginAtKeycloak(agent, {
        authorizeUrl: started.authorizeUrl,
        username: email,
        password: USER_PASSWORD,
      });
      recordSensitive(started.state, started.nonce, login.kind === 'code' ? login.code : undefined);
      if (login.kind !== 'code') throw new Error('expected authorization code');

      const callback = await agent.request(login.callbackUrl);
      expectSsoErrorRedirect(callback, noLink, 'SSO_ACCOUNT_CONFLICT');
      const user = await findUserWithSsoRelations(email);
      if (!user) throw new Error('expected seeded local user');
      expect(user.ssoIdentities).toHaveLength(0);
      expect(user.password).not.toBeNull();

      const local = await localLogin(noLink, email, LOCAL_PASSWORD);
      expect(local.response.status).toBe(200);
    });
  });

  describe('badSecret profile (wrong client secret)', () => {
    let badSecret: ApiProcessState;

    beforeAll(async () => {
      badSecret = await startProfile('badSecret');
    });

    afterAll(async () => {
      await stopApiProcess(badSecret);
    });

    it('F10: fails the token exchange with SSO_EXCHANGE_FAILED when the client secret is wrong', async () => {
      const email = FIXTURE_EMAILS.alice;
      const agent = new BrowserAgent();
      const started = await startSsoLogin(agent, badSecret.baseUrl);
      const login = await loginAtKeycloak(agent, {
        authorizeUrl: started.authorizeUrl,
        username: email,
        password: USER_PASSWORD,
      });
      recordSensitive(started.state, started.nonce, login.kind === 'code' ? login.code : undefined);
      if (login.kind !== 'code') throw new Error('expected authorization code');

      const callback = await agent.request(login.callbackUrl);
      expectSsoErrorRedirect(callback, badSecret, 'SSO_EXCHANGE_FAILED');
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
    });
  });

  describe('linkClear profile (disable local password on link)', () => {
    let linkClear: ApiProcessState;

    beforeAll(async () => {
      linkClear = await startProfile('linkClear');
    });

    afterAll(async () => {
      await stopApiProcess(linkClear);
    });

    it('S9: linking clears the local password, reset tokens, and local sessions atomically', async () => {
      const email = FIXTURE_EMAILS.dana;
      const seeded = await seedLocalUser(email, LOCAL_PASSWORD);
      await seedPasswordResetToken(seeded.id);

      const preLink = await localLogin(linkClear, email, LOCAL_PASSWORD);
      expect(preLink.response.status).toBe(200);
      recordSensitive(preLink.agent.jar.get('refreshToken'));

      const agent = new BrowserAgent();
      const started = await startSsoLogin(agent, linkClear.baseUrl);
      const login = await loginAtKeycloak(agent, {
        authorizeUrl: started.authorizeUrl,
        username: email,
        password: USER_PASSWORD,
      });
      recordSensitive(started.state, started.nonce, login.kind === 'code' ? login.code : undefined);
      if (login.kind !== 'code') throw new Error('expected authorization code');
      const callback = await agent.request(login.callbackUrl);
      expect(callback.status).toBe(302);
      expect(locationOf(callback)).toBe('/dashboard');

      const user = await findUserWithSsoRelations(email);
      if (!user) throw new Error('expected linked user');
      expect(user.id).toBe(seeded.id);
      expect(user.password).toBeNull();
      expect(user.passwordResetTokens.length).toBeGreaterThan(0);
      expect(user.passwordResetTokens.every((token) => token.usedAt !== null)).toBe(true);
      expect(user.ssoIdentities).toHaveLength(1);
      expect(user.ssoIdentities[0]?.subject).toBe(fixtureUserId(email));

      const localTokens = user.refreshTokens.filter((token) => token.authMethod === 'LOCAL');
      const ssoTokens = user.refreshTokens.filter((token) => token.authMethod === 'SSO');
      expect(localTokens.length).toBeGreaterThan(0);
      expect(localTokens.every((token) => token.revokedAt !== null)).toBe(true);
      expect(ssoTokens).toHaveLength(1);
      expect(ssoTokens[0]?.revokedAt).toBeNull();
      expect(ssoTokens[0]?.ssoSessionId).not.toBeNull();

      const postLinkLocal = await localLogin(linkClear, email, LOCAL_PASSWORD);
      expect(postLinkLocal.response.status).toBe(401);
    });
  });

  describe('ssoDisabled profile', () => {
    let ssoDisabled: ApiProcessState;

    beforeAll(async () => {
      ssoDisabled = await startProfile('ssoDisabled');
    });

    afterAll(async () => {
      await stopApiProcess(ssoDisabled);
    });

    it('S11: exposes no providers and returns 404 for SSO routes while local auth still works', async () => {
      const agent = new BrowserAgent();
      const providers = await agent.request(`${ssoDisabled.baseUrl}/api/v1/auth/providers`);
      expect(providers.status).toBe(200);
      const providersPayload = jsonOf<{ data: { providers: unknown[] } }>(providers);
      expect(providersPayload.data.providers).toEqual([]);

      const start = await agent.request(`${ssoDisabled.baseUrl}/api/v1/auth/sso/keycloak/start`);
      expect(start.status).toBe(404);
      const startPayload = jsonOf<{ success: boolean; error: { code: string } }>(start);
      expect(startPayload.success).toBe(false);
      expect(startPayload.error.code).toBe('SSO_PROVIDER_UNKNOWN');

      await seedLocalUser(FIXTURE_EMAILS.bob, LOCAL_PASSWORD);
      const local = await localLogin(ssoDisabled, FIXTURE_EMAILS.bob, LOCAL_PASSWORD);
      expect(local.response.status).toBe(200);
    });
  });

  describe('Keycloak outage (break-glass local login)', () => {
    beforeAll(async () => {
      // Fresh API process after the IdP is stopped so the discovery cache is cold.
      await stopApiProcess(primary);
      await stopKeycloakContainer(kc);
      primary = await startProfile('primary');
    });

    it('F13: reports SSO_IDP_UNAVAILABLE for start while local login and health stay available', async () => {
      const agent = new BrowserAgent();
      const providers = await agent.request(`${primary.baseUrl}/api/v1/auth/providers`);
      expect(providers.status).toBe(200);

      const start = await agent.request(
        `${primary.baseUrl}/api/v1/auth/sso/keycloak/start?redirect=/dashboard`,
      );
      expect(start.status).toBe(503);
      const startPayload = jsonOf<{ success: boolean; error: { code: string; message: string } }>(
        start,
      );
      expect(startPayload.success).toBe(false);
      expect(startPayload.error.code).toBe('SSO_IDP_UNAVAILABLE');
      expect(startPayload.error.message.length).toBeGreaterThan(0);

      const health = await agent.request(`${primary.baseUrl}/health`);
      expect(health.status).toBe(200);

      await seedLocalUser(FIXTURE_EMAILS.bob, LOCAL_PASSWORD);
      const local = await localLogin(primary, FIXTURE_EMAILS.bob, LOCAL_PASSWORD);
      expect(local.response.status).toBe(200);
    });
  });
});
