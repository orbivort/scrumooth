// Launches the detached Keycloak E2E stack and waits for its state file so the
// specs never race stack startup. Teardown stops the stack via global-teardown.ts.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { KEYCLOAK_E2E_LOG_FILE, KEYCLOAK_E2E_STATE_FILE, KEYCLOAK_E2E_TEMP_DIR } from './state';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(HERE, '../..');
const STACK_SCRIPT = path.join(HERE, 'stack.ts');
const TSX_BIN = path.join(WEB_DIR, 'node_modules', '.bin', 'tsx');
const READY_TIMEOUT_MS = 300_000;
const POLL_INTERVAL_MS = 500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function readLogTail(): string {
  try {
    const content = fs.readFileSync(KEYCLOAK_E2E_LOG_FILE, 'utf8');
    return content.slice(-8_000);
  } catch {
    return '(no stack log available)';
  }
}

export default async function globalSetup(): Promise<void> {
  await fsp.mkdir(KEYCLOAK_E2E_TEMP_DIR, { recursive: true });
  await fsp.rm(KEYCLOAK_E2E_STATE_FILE, { force: true });
  await fsp.rm(KEYCLOAK_E2E_LOG_FILE, { force: true });

  const logHandle = await fsp.open(KEYCLOAK_E2E_LOG_FILE, 'w');
  const child: ChildProcess = spawn(TSX_BIN, [STACK_SCRIPT], {
    cwd: WEB_DIR,
    env: process.env,
    detached: true,
    shell: false,
    stdio: ['ignore', logHandle.fd, logHandle.fd],
  });
  await logHandle.close();

  let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  child.once('exit', (code, signal) => {
    exited = { code, signal };
  });

  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (fs.existsSync(KEYCLOAK_E2E_STATE_FILE)) {
      try {
        const state = JSON.parse(await fsp.readFile(KEYCLOAK_E2E_STATE_FILE, 'utf8')) as {
          ready?: unknown;
        };
        if (state.ready === true) {
          child.unref();
          return;
        }
      } catch {
        // State file is being replaced atomically; poll again.
      }
    }

    const exitState = exited as { code: number | null; signal: NodeJS.Signals | null } | null;
    if (exitState) {
      throw new Error(
        `Keycloak E2E stack exited before becoming ready (code ${String(exitState.code)}, signal ${String(exitState.signal)}).\n${readLogTail()}`,
      );
    }
    await sleep(POLL_INTERVAL_MS);
  }

  if (child.pid) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // Best effort.
    }
  }
  throw new Error(
    `Timed out after ${READY_TIMEOUT_MS / 1000}s waiting for the Keycloak E2E stack.\n${readLogTail()}`,
  );
}
