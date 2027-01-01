// Spawns the real Scrumooth API entry point (src/index.ts) as a child process for
// the Keycloak integration suite. Each profile boots with real environment
// variables so validateConfig() and middleware ordering are exercised for real.
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { allocatePort } from './keycloakContainer.js';

const API_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const TSX_BIN = path.join(API_DIR, 'node_modules', '.bin', 'tsx');
const READY_TIMEOUT_MS = 30_000;
const READY_POLL_INTERVAL_MS = 300;
const MAX_LOG_CHARS = 200_000;
const STOP_GRACE_MS = 10_000;

export type ApiProfile =
  'primary' | 'strict' | 'noLink' | 'badSecret' | 'linkClear' | 'ssoDisabled';

export interface ApiProcessOptions {
  profile: ApiProfile;
  /** Pre-allocated port; the Keycloak realm registers redirect URIs per API port. */
  port?: number;
  /**
   * Public application origin used for APP_PUBLIC_URL and SSO_REDIRECT_URI.
   * Defaults to the API process origin; set it when a web dev server proxies
   * `/api` to this process so the browser only sees the web origin.
   */
  publicUrl?: string;
  databaseUrl: string;
  kcPort: number;
  clientId: string;
  clientSecret: string;
  jwtSecret: string;
  displayName?: string;
}

export interface ApiProcessState {
  profile: ApiProfile;
  port: number;
  baseUrl: string;
  child: ChildProcess;
  logs: string[];
  exited: boolean;
  exitCode: number | null;
  exitSignal: NodeJS.Signals | null;
  clientSecret: string;
}

export function apiLogs(state: ApiProcessState): string {
  return state.logs.join('');
}

function appendLog(state: { logs: string[] }, chunk: Buffer): void {
  state.logs.push(chunk.toString());
  let total = 0;
  for (const entry of state.logs) total += entry.length;
  while (total > MAX_LOG_CHARS && state.logs.length > 1) {
    const removed = state.logs.shift();
    total -= removed?.length ?? 0;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function buildApiEnv(options: ApiProcessOptions, port: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('SSO_')) delete env[key];
  }

  const baseUrl = `http://127.0.0.1:${port}`;
  const publicUrl = (options.publicUrl ?? baseUrl).replace(/\/+$/, '');
  const ssoEnabled = options.profile !== 'ssoDisabled';
  const clientSecret =
    options.profile === 'badSecret' ? `${options.clientSecret}-mismatch` : options.clientSecret;

  const overrides: Record<string, string> = {
    NODE_ENV: 'test',
    PORT: String(port),
    DATABASE_URL: options.databaseUrl,
    JWT_SECRET: options.jwtSecret,
    JWT_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    SESSION_IDLE_TIMEOUT_MS: '1800000',
    SESSION_ABSOLUTE_TIMEOUT_MS: '86400000',
    SESSION_WARNING_THRESHOLD_MS: '120000',
    SESSION_CLEANUP_INTERVAL_MS: '3600000',
    MAX_CONCURRENT_SESSIONS: '5',
    BCRYPT_SALT_ROUNDS: '4',
    RATE_LIMIT_WINDOW_MS: '900000',
    RATE_LIMIT_MAX_REQUESTS: '100000',
    CORS_ORIGIN: publicUrl === baseUrl ? 'http://localhost:5173' : publicUrl,
    LOG_LEVEL: 'info',
    NOTIFICATION_POLLING_INTERVAL_SECONDS: '5',
    NOTIFICATION_RETENTION_DAYS: '30',
    NOTIFICATION_MAX_PAGE_SIZE: '50',
    APP_PUBLIC_URL: publicUrl,
    APP_BASE_PATH: '/',
    SSO_ENABLED: ssoEnabled ? 'true' : 'false',
    SSO_PROVIDER_ID: 'keycloak',
    SSO_DISPLAY_NAME: options.displayName ?? 'Scrumooth Test SSO',
    SSO_ISSUER_URL: `http://127.0.0.1:${options.kcPort}/realms/scrumooth-test`,
    SSO_CLIENT_ID: options.clientId,
    SSO_CLIENT_SECRET: clientSecret,
    SSO_REDIRECT_URI: `${publicUrl}/api/v1/auth/sso/keycloak/callback`,
    SSO_SCOPES: 'openid,profile,email',
    SSO_ALLOWED_EMAIL_DOMAINS: 'example.com',
    SSO_AUTO_PROVISION: 'true',
    SSO_REQUIRE_VERIFIED_EMAIL: 'true',
    SSO_LINK_EXISTING_ACCOUNTS: 'true',
    SSO_DISABLE_LOCAL_PASSWORD_ON_LINK: 'false',
    SSO_ALLOW_INSECURE_HTTP: 'true',
    SSO_ALLOW_PRIVATE_NETWORK: 'true',
    SSO_STATE_TTL_SECONDS: '120',
    SSO_SESSION_TTL_SECONDS: '3600',
    SSO_HTTP_TIMEOUT_MS: '3000',
    SSO_JWKS_CACHE_SECONDS: '60',
    SSO_CLOCK_SKEW_SECONDS: '60',
    SSO_RP_INITIATED_LOGOUT: 'true',
    SSO_BACKCHANNEL_LOGOUT_ENABLED: 'true',
    SSO_GROUPS_CLAIM: 'groups',
    SSO_TEAM_ROLE_MAPPING_ENABLED: 'false',
    SSO_TEAM_ROLE_MAPPING: '{}',
    SSO_JIT_TERMS_MODE: 'implicit',
    SSO_START_RATE_LIMIT_MAX: '1000',
    SSO_CALLBACK_RATE_LIMIT_MAX: '1000',
    SSO_BACKCHANNEL_RATE_LIMIT_MAX: '1000',
  };

  if (options.profile === 'strict') {
    overrides['SSO_AUTO_PROVISION'] = 'false';
    overrides['SSO_LINK_EXISTING_ACCOUNTS'] = 'false';
  }
  if (options.profile === 'noLink') {
    overrides['SSO_LINK_EXISTING_ACCOUNTS'] = 'false';
  }
  if (options.profile === 'linkClear') {
    overrides['SSO_DISABLE_LOCAL_PASSWORD_ON_LINK'] = 'true';
  }

  return { ...env, ...overrides };
}

async function waitForApiReady(state: ApiProcessState): Promise<void> {
  const providersUrl = `${state.baseUrl}/api/v1/auth/providers`;
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let lastProblem = 'no response yet';

  while (Date.now() < deadline) {
    if (state.exited) {
      throw new Error(
        `API process (${state.profile}) exited before becoming ready (code ${String(state.exitCode)}).\n${apiLogs(state).slice(-4_000)}`,
      );
    }
    try {
      const response = await fetch(providersUrl, { signal: AbortSignal.timeout(2_000) });
      if (response.status === 200) return;
      lastProblem = `providers endpoint returned HTTP ${response.status}`;
    } catch (error) {
      lastProblem = error instanceof Error ? error.message : 'request failed';
    }
    await sleep(READY_POLL_INTERVAL_MS);
  }

  throw new Error(
    `Timed out waiting for API process (${state.profile}) at ${state.baseUrl}: ${lastProblem}\n${apiLogs(state).slice(-4_000)}`,
  );
}

export async function startApiProcess(options: ApiProcessOptions): Promise<ApiProcessState> {
  const port = options.port ?? (await allocatePort());
  const env = buildApiEnv(options, port);
  const child = spawn(TSX_BIN, ['src/index.ts'], {
    cwd: API_DIR,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const state: ApiProcessState = {
    profile: options.profile,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    child,
    logs: [],
    exited: false,
    exitCode: null,
    exitSignal: null,
    clientSecret: options.clientSecret,
  };

  child.stdout?.on('data', (chunk: Buffer) => appendLog(state, chunk));
  child.stderr?.on('data', (chunk: Buffer) => appendLog(state, chunk));
  child.on('exit', (code, signal) => {
    state.exited = true;
    state.exitCode = code;
    state.exitSignal = signal;
  });

  try {
    await waitForApiReady(state);
  } catch (error) {
    await stopApiProcess(state).catch(() => undefined);
    throw error;
  }

  return state;
}

function signalProcessGroup(state: ApiProcessState, signal: NodeJS.Signals): void {
  const pid = state.child.pid;
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      state.child.kill(signal);
    } catch {
      // Process already gone.
    }
  }
}

export async function stopApiProcess(state: ApiProcessState): Promise<void> {
  if (state.exited) return;

  const exitPromise = new Promise<void>((resolve) => {
    state.child.once('exit', () => resolve());
  });
  signalProcessGroup(state, 'SIGTERM');

  const outcome = await Promise.race([
    exitPromise.then(() => 'exited' as const),
    sleep(STOP_GRACE_MS).then(() => 'timeout' as const),
  ]);

  if (outcome === 'timeout' && !state.exited) {
    signalProcessGroup(state, 'SIGKILL');
    await Promise.race([exitPromise, sleep(5_000)]);
  }
}

export function apiDir(): string {
  return API_DIR;
}
