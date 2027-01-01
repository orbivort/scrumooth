// Starts the real stack for the Keycloak Playwright E2E suite:
// PostgreSQL (via the API test database helper), a Keycloak container with the
// test realm, the real Express API, and the Vite dev server proxying /api to it.
// Runs as a detached child of global-setup.ts and stays up until Playwright's
// global-teardown sends SIGTERM (or until a component fails).
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  KEYCLOAK_CLIENT_ID,
  KEYCLOAK_REALM,
  allocatePort,
  checkDockerAvailability,
  startKeycloakContainer,
  stopKeycloakContainer,
  sweepStaleKeycloakContainers,
  type KeycloakContainer,
} from '../../../api/src/__tests__/helpers/keycloakContainer.js';
import {
  startApiProcess,
  stopApiProcess,
  type ApiProcessState,
} from '../../../api/src/__tests__/helpers/apiProcess.js';
import { ensureTestDatabase } from '../../../api/src/__tests__/setup/testDatabase.js';

import { KEYCLOAK_E2E_STATE_FILE, KEYCLOAK_E2E_TEMP_DIR, type KeycloakE2EState } from './state.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(HERE, '../..');
const API_DIR = path.resolve(WEB_DIR, '../api');
const VITE_BIN = path.join(WEB_DIR, 'node_modules', '.bin', 'vite');
const PRISMA_BIN = path.join(API_DIR, 'node_modules', '.bin', 'prisma');
const DEFAULT_TEST_DATABASE_URL = 'postgresql://test:test@localhost:5432/scrumooth_test';
const PROVIDER_ID = 'keycloak';
const PROVIDER_DISPLAY_NAME = 'Scrumooth Test SSO';
const READY_TIMEOUT_MS = 90_000;
const FIXTURE_EMAILS = [
  'alice@example.com',
  'dana@example.com',
  'newcomer@example.com',
  'bob@example.com',
  'unverified@example.com',
  'carol@example.org',
  'disabled@example.com',
] as const;

let keycloak: KeycloakContainer | null = null;
let api: ApiProcessState | null = null;
let vite: ChildProcess | null = null;
let shuttingDown = false;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function randomSecret(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

function log(message: string): void {
  console.log(`[keycloak-e2e] ${message}`);
}

function logError(message: string): void {
  console.error(`[keycloak-e2e] ${message}`);
}

async function removeStateFile(): Promise<void> {
  await fs.rm(KEYCLOAK_E2E_STATE_FILE, { force: true }).catch(() => undefined);
}

async function stopViteChild(): Promise<void> {
  const child = vite;
  vite = null;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;

  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
  });
  try {
    child.kill('SIGTERM');
  } catch {
    // Process already gone.
  }
  const outcome = await Promise.race([
    exited.then(() => 'exited' as const),
    sleep(5_000).then(() => 'timeout' as const),
  ]);
  if (outcome === 'timeout' && child.exitCode === null) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Process already gone.
    }
  }
}

async function shutdown(exitCode: number, reason?: string): Promise<never> {
  if (shuttingDown) {
    await sleep(100);
    process.exit(exitCode);
  }
  shuttingDown = true;
  if (reason) logError(reason);

  await stopViteChild();
  if (api) {
    await stopApiProcess(api).catch((error: unknown) => {
      logError(`Failed to stop API process: ${error instanceof Error ? error.message : 'unknown'}`);
    });
  }
  if (keycloak) {
    await stopKeycloakContainer(keycloak).catch((error: unknown) => {
      logError(
        `Failed to stop Keycloak container: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    });
  }
  await removeStateFile();
  process.exit(exitCode);
}

async function runPrismaSql(sql: string, databaseUrl: string): Promise<void> {
  // Static statements built only from fixture constants; values never come from user input.
  await new Promise<void>((resolve, reject) => {
    const child = spawn(PRISMA_BIN, ['db', 'execute', '--stdin'], {
      cwd: API_DIR,
      env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: databaseUrl },
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on('error', (error) => reject(error));
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`prisma db execute failed (exit ${String(code)}): ${output.slice(-1_000)}`));
    });
    child.stdin.end(sql);
  });
}

async function cleanupFixtureData(databaseUrl: string): Promise<void> {
  const quotedEmails = FIXTURE_EMAILS.map((email) => `'${email}'`).join(', ');
  const sql = `DO $$
BEGIN
  DELETE FROM sso_login_states;
  DELETE FROM users WHERE email IN (${quotedEmails});
END $$;`;
  await runPrismaSql(sql, databaseUrl);
}

async function waitForHttp(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastProblem = 'no response yet';
  while (Date.now() < deadline) {
    if (vite && (vite.exitCode !== null || vite.signalCode !== null)) {
      throw new Error(
        `Vite dev server exited before becoming ready (code ${String(vite.exitCode)})`,
      );
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.status === 200) return;
      lastProblem = `HTTP ${response.status}`;
    } catch (error) {
      lastProblem = error instanceof Error ? error.message : 'request failed';
    }
    await sleep(500);
  }
  throw new Error(`Timed out after ${timeoutMs / 1000}s waiting for ${url}: ${lastProblem}`);
}

async function writeStateFile(state: KeycloakE2EState): Promise<void> {
  const tempFile = `${KEYCLOAK_E2E_STATE_FILE}.tmp`;
  await fs.writeFile(tempFile, JSON.stringify(state, null, 2), 'utf8');
  await fs.rename(tempFile, KEYCLOAK_E2E_STATE_FILE);
}

async function main(): Promise<void> {
  await fs.mkdir(KEYCLOAK_E2E_TEMP_DIR, { recursive: true });
  await removeStateFile();

  const docker = await checkDockerAvailability();
  if (!docker.ok) {
    throw new Error(`Docker is required for the Keycloak E2E suite: ${docker.reason}`);
  }

  const databaseUrl = process.env.KEYCLOAK_E2E_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  log('ensuring test database and applying migrations');
  await ensureTestDatabase(databaseUrl);
  await cleanupFixtureData(databaseUrl);

  await sweepStaleKeycloakContainers();

  const webPort = await allocatePort();
  const apiPort = await allocatePort();
  const webUrl = `http://127.0.0.1:${webPort}`;
  const keycloakAdminPassword = randomSecret();
  const clientSecret = randomSecret();
  const userPassword = randomSecret(16);
  const jwtSecret = randomSecret();

  log(`starting Keycloak, API and Vite for ${webUrl}`);
  keycloak = await startKeycloakContainer({
    apiPorts: [apiPort],
    redirectUris: [`${webUrl}/api/v1/auth/sso/keycloak/callback`],
    postLogoutRedirectUris: [`${webUrl}/login`],
    backchannelLogoutUrl: `http://host.docker.internal:${apiPort}/api/v1/auth/sso/keycloak/backchannel-logout`,
    adminPassword: keycloakAdminPassword,
    clientSecret,
    userPassword,
  });

  api = await startApiProcess({
    profile: 'primary',
    port: apiPort,
    publicUrl: webUrl,
    databaseUrl,
    kcPort: keycloak.port,
    clientId: KEYCLOAK_CLIENT_ID,
    clientSecret,
    jwtSecret,
    displayName: PROVIDER_DISPLAY_NAME,
  });

  vite = spawn(VITE_BIN, ['--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], {
    cwd: WEB_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      VITE_USE_MOCK_API: 'false',
      VITE_API_URL: '/api/v1',
      VITE_BASE_PATH: '/',
      VITE_DEV_PORT: String(webPort),
      VITE_DEV_HOST: '127.0.0.1',
      API_PROXY_TARGET: api.baseUrl,
    },
    shell: false,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  vite.on('error', (error) => {
    logError(`Vite failed to start: ${error.message}`);
  });

  await waitForHttp(`${webUrl}/login`, READY_TIMEOUT_MS);

  const state: KeycloakE2EState = {
    ready: true,
    pid: process.pid,
    webUrl,
    keycloakUrl: keycloak.baseUrl,
    realm: KEYCLOAK_REALM,
    providerId: PROVIDER_ID,
    providerDisplayName: PROVIDER_DISPLAY_NAME,
    userPassword,
  };
  await writeStateFile(state);
  log(`stack ready: web=${webUrl} api=${api.baseUrl} keycloak=${keycloak.baseUrl}`);

  // Watch the child processes so an unexpected exit fails the run instead of
  // letting every spec time out against a dead stack.
  setInterval(() => {
    if (shuttingDown) return;
    if (api?.exited) {
      void shutdown(1, `API process exited unexpectedly (code ${String(api.exitCode)})`);
      return;
    }
    if (vite && (vite.exitCode !== null || vite.signalCode !== null)) {
      void shutdown(1, `Vite process exited unexpectedly (code ${String(vite.exitCode)})`);
    }
  }, 2_000);
}

async function onSignal(signal: NodeJS.Signals): Promise<void> {
  log(`received ${signal}, shutting down`);
  await shutdown(0);
}

process.on('SIGTERM', () => {
  void onSignal('SIGTERM');
});
process.on('SIGINT', () => {
  void onSignal('SIGINT');
});
process.on('uncaughtException', (error) => {
  void shutdown(1, `Uncaught exception: ${error.stack ?? error.message}`);
});
process.on('unhandledRejection', (reason) => {
  void shutdown(
    1,
    `Unhandled rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`,
  );
});

main().catch((error: unknown) => {
  void shutdown(
    1,
    `Failed to start Keycloak E2E stack: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
});
