// Docker-backed Keycloak lifecycle for the real OIDC integration suite.
// Follows the same conventions as ../setup/testDatabase.ts: argv-only spawn
// calls, explicit timeouts, readiness polling and actionable diagnostics.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const KEYCLOAK_LABEL = 'scrumooth.test=keycloak';
export const KEYCLOAK_REALM = 'scrumooth-test';
export const KEYCLOAK_CLIENT_ID = 'scrumooth-test-client';
export const KEYCLOAK_ADMIN_USERNAME = 'admin';
export const DEFAULT_KEYCLOAK_IMAGE = 'quay.io/keycloak/keycloak:26.8.2';

const KEYCLOAK_IMPORT_PATH = '/opt/keycloak/data/import';
const KEYCLOAK_CONTAINER_PORT = 8080;
const READY_TIMEOUT_MS = 180_000;
const READY_POLL_INTERVAL_MS = 1_000;
const COMMAND_TIMEOUT_MS = 120_000;
const LOG_TAIL_BYTES = 12_000;
const TEMPLATE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/keycloak/scrumooth-test-realm.template.json',
);

export class CommandError extends Error {
  constructor(
    public readonly command: string,
    public readonly stdout: string,
    public readonly stderr: string,
    public readonly exitCode: number | null,
    public readonly timedOut: boolean,
  ) {
    super(
      `${command} exited with code ${String(exitCode)}${timedOut ? ' (timed out)' : ''}: ${(stderr || stdout).trim().slice(-500)}`,
    );
    this.name = 'CommandError';
  }
}

export interface CommandResult {
  stdout: string;
  stderr: string;
}

export function getKeycloakImage(): string {
  return process.env.KEYCLOAK_TEST_IMAGE?.trim() || DEFAULT_KEYCLOAK_IMAGE;
}

export function runCommand(
  command: string,
  args: string[],
  timeoutMs: number = COMMAND_TIMEOUT_MS,
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new CommandError(command, stdout, `${stderr}${error.message}`, null, timedOut));
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      if (exitCode === 0 && !timedOut) {
        resolve({ stdout, stderr });
        return;
      }
      reject(new CommandError(command, stdout, stderr, exitCode, timedOut));
    });
  });
}

export type DockerAvailability = { ok: true; version: string } | { ok: false; reason: string };

export async function checkDockerAvailability(): Promise<DockerAvailability> {
  try {
    const { stdout } = await runCommand(
      'docker',
      ['info', '--format', '{{.ServerVersion}}'],
      15_000,
    );
    const version = stdout.trim();
    if (!version) {
      return { ok: false, reason: 'Docker server returned no version' };
    }
    return { ok: true, version };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Docker is not usable' };
  }
}

export function allocatePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Failed to allocate a free local port'));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

export interface KeycloakContainer {
  containerName: string;
  port: number;
  baseUrl: string;
  issuerUrl: string;
  realmName: string;
  adminUsername: string;
  adminPassword: string;
  tempDir: string;
  stopped: boolean;
}

export interface StartKeycloakOptions {
  /**
   * API ports that host the Scrumooth callback endpoint. The first entry is the
   * primary API used for post-logout redirects and back-channel logout delivery
   * unless explicit URIs are provided.
   */
  apiPorts: number[];
  /** Explicit registered redirect URIs; defaults to the callback URIs for `apiPorts`. */
  redirectUris?: string[];
  /** Explicit post-logout redirect URIs; defaults to the primary API's `/login`. */
  postLogoutRedirectUris?: string[];
  /** Explicit back-channel logout URL; defaults to the primary API's endpoint. */
  backchannelLogoutUrl?: string;
  adminPassword: string;
  clientSecret: string;
  userPassword: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function readRealmTemplate(): Promise<string> {
  return fs.readFile(TEMPLATE_PATH, 'utf8');
}

async function writeRealmImport(options: {
  apiPorts: number[];
  redirectUris?: string[];
  postLogoutRedirectUris?: string[];
  backchannelLogoutUrl?: string;
  clientSecret: string;
  userPassword: string;
}): Promise<string> {
  const primaryApiPort = options.apiPorts[0];
  if (primaryApiPort === undefined) {
    throw new Error('At least one API port is required to render the Keycloak realm template');
  }
  const redirectUris =
    options.redirectUris ??
    options.apiPorts.map((port) => `http://127.0.0.1:${port}/api/v1/auth/sso/keycloak/callback`);
  const postLogoutUris = options.postLogoutRedirectUris ?? [
    `http://127.0.0.1:${primaryApiPort}/login`,
  ];
  const backchannelLogoutUrl =
    options.backchannelLogoutUrl ??
    `http://host.docker.internal:${primaryApiPort}/api/v1/auth/sso/keycloak/backchannel-logout`;

  const template = await readRealmTemplate();
  const rendered = template
    .replaceAll('"__REDIRECT_URIS__"', JSON.stringify(redirectUris))
    .replaceAll('"__POST_LOGOUT_URIS__"', JSON.stringify(postLogoutUris.join(' ')))
    .replaceAll('"__BACKCHANNEL_LOGOUT_URL__"', JSON.stringify(backchannelLogoutUrl))
    .replaceAll('__CLIENT_SECRET__', options.clientSecret)
    .replaceAll('__USER_PASSWORD__', options.userPassword);

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'scrumooth-kc-'));
  const importDir = path.join(tempDir, 'import');
  await fs.mkdir(importDir, { recursive: true });
  await fs.writeFile(path.join(importDir, `${KEYCLOAK_REALM}.json`), rendered, 'utf8');
  return tempDir;
}

export async function getKeycloakLogsTail(state: KeycloakContainer): Promise<string> {
  try {
    const { stdout, stderr } = await runCommand(
      'docker',
      ['logs', '--tail', '120', state.containerName],
      15_000,
    );
    return `${stdout}\n${stderr}`.trim().slice(-LOG_TAIL_BYTES);
  } catch {
    return '';
  }
}

async function isContainerRunning(containerName: string): Promise<boolean | null> {
  try {
    const { stdout } = await runCommand(
      'docker',
      ['container', 'inspect', '--format', '{{.State.Running}}', containerName],
      15_000,
    );
    return stdout.trim() === 'true';
  } catch (error) {
    if (error instanceof CommandError) {
      if (/no such/i.test(`${error.stdout}\n${error.stderr}`)) return null;
    }
    throw error;
  }
}

async function waitForKeycloakReady(state: KeycloakContainer): Promise<void> {
  const discoveryUrl = `${state.issuerUrl}/.well-known/openid-configuration`;
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let lastProblem = 'no response yet';

  while (Date.now() < deadline) {
    const running = await isContainerRunning(state.containerName);
    if (running === false || running === null) {
      const logs = await getKeycloakLogsTail(state);
      throw new Error(
        `Keycloak container "${state.containerName}" exited before becoming ready.\n${logs}`,
      );
    }

    try {
      const response = await fetch(discoveryUrl, { signal: AbortSignal.timeout(3_000) });
      if (response.status === 200) {
        const document = (await response.json()) as Record<string, unknown>;
        if (document['issuer'] !== state.issuerUrl) {
          lastProblem = `discovery issuer "${String(document['issuer'])}" did not match expected "${state.issuerUrl}"`;
        } else if (
          typeof document['authorization_endpoint'] !== 'string' ||
          typeof document['token_endpoint'] !== 'string' ||
          typeof document['jwks_uri'] !== 'string'
        ) {
          lastProblem = 'discovery document is missing required endpoints';
        } else {
          return;
        }
      } else {
        lastProblem = `discovery endpoint returned HTTP ${response.status}`;
      }
    } catch (error) {
      lastProblem = error instanceof Error ? error.message : 'discovery request failed';
    }

    await sleep(READY_POLL_INTERVAL_MS);
  }

  const logs = await getKeycloakLogsTail(state);
  throw new Error(
    `Timed out after ${READY_TIMEOUT_MS / 1000}s waiting for Keycloak at ${state.baseUrl}: ${lastProblem}\n${logs}`,
  );
}

export async function sweepStaleKeycloakContainers(): Promise<string[]> {
  let ids: string[];
  try {
    const { stdout } = await runCommand(
      'docker',
      ['ps', '-aq', '--filter', `label=${KEYCLOAK_LABEL}`],
      15_000,
    );
    ids = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }

  const removed: string[] = [];
  for (const id of ids) {
    try {
      await runCommand('docker', ['rm', '-f', id], 30_000);
      removed.push(id);
    } catch {
      // Best-effort cleanup; the container may already be gone.
    }
  }
  return removed;
}

export async function startKeycloakContainer(
  options: StartKeycloakOptions,
): Promise<KeycloakContainer> {
  const port = await allocatePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const containerName = `scrumooth-test-keycloak-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const tempDir = await writeRealmImport(options);

  const state: KeycloakContainer = {
    containerName,
    port,
    baseUrl,
    issuerUrl: `${baseUrl}/realms/${KEYCLOAK_REALM}`,
    realmName: KEYCLOAK_REALM,
    adminUsername: KEYCLOAK_ADMIN_USERNAME,
    adminPassword: options.adminPassword,
    tempDir,
    stopped: false,
  };

  const args = [
    'run',
    '--detach',
    '--name',
    containerName,
    '--label',
    KEYCLOAK_LABEL,
    '--publish',
    `127.0.0.1:${port}:${KEYCLOAK_CONTAINER_PORT}`,
    '--add-host',
    'host.docker.internal:host-gateway',
    '--env',
    `KC_BOOTSTRAP_ADMIN_USERNAME=${KEYCLOAK_ADMIN_USERNAME}`,
    '--env',
    `KC_BOOTSTRAP_ADMIN_PASSWORD=${options.adminPassword}`,
    '--mount',
    `type=bind,source=${path.join(tempDir, 'import')},target=${KEYCLOAK_IMPORT_PATH},readonly`,
    getKeycloakImage(),
    'start-dev',
    '--http-enabled=true',
    `--hostname=${baseUrl}`,
    `--http-port=${KEYCLOAK_CONTAINER_PORT}`,
    '--import-realm',
  ];

  try {
    await runCommand('docker', args, COMMAND_TIMEOUT_MS);
    await waitForKeycloakReady(state);
  } catch (error) {
    const logs = await getKeycloakLogsTail(state);
    await stopKeycloakContainer(state).catch(() => undefined);
    throw new Error(
      `Failed to start Keycloak container (${error instanceof Error ? error.message : 'unknown error'})${logs ? `\n${logs}` : ''}`,
      { cause: error },
    );
  }

  return state;
}

export async function stopKeycloakContainer(state: KeycloakContainer): Promise<void> {
  if (!state.stopped) {
    try {
      await runCommand('docker', ['rm', '-f', state.containerName], 30_000);
    } catch (error) {
      if (error instanceof CommandError) {
        if (!/no such/i.test(`${error.stdout}\n${error.stderr}`)) {
          throw error;
        }
      } else {
        throw error;
      }
    }
    state.stopped = true;
  }
  await fs.rm(state.tempDir, { recursive: true, force: true }).catch(() => undefined);
}

export async function isKeycloakContainerRunning(state: KeycloakContainer): Promise<boolean> {
  const running = await isContainerRunning(state.containerName);
  return running === true;
}
