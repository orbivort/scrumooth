// Stops the Keycloak E2E stack started by global-setup.ts and sweeps any
// leftover labeled Keycloak container if the stack could not clean up itself.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';

import { KEYCLOAK_E2E_STATE_FILE } from './state';

const execFileAsync = promisify(execFile);
const STOP_TIMEOUT_MS = 25_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopStack(): Promise<void> {
  let raw: string;
  try {
    raw = await fs.readFile(KEYCLOAK_E2E_STATE_FILE, 'utf8');
  } catch {
    return;
  }

  let pid: number | undefined;
  try {
    const parsed = JSON.parse(raw) as { pid?: unknown };
    if (typeof parsed.pid === 'number' && Number.isInteger(parsed.pid)) {
      pid = parsed.pid;
    }
  } catch {
    return;
  }
  if (!pid) return;

  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      return;
    }
  }

  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (Date.now() < deadline && isAlive(pid)) {
    await sleep(250);
  }
  if (isAlive(pid)) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
  }
}

async function sweepKeycloakContainers(): Promise<void> {
  try {
    const { stdout } = await execFileAsync(
      'docker',
      ['ps', '-aq', '--filter', 'label=scrumooth.test=keycloak'],
      { timeout: 15_000 },
    );
    const ids = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    for (const id of ids) {
      await execFileAsync('docker', ['rm', '-f', id], { timeout: 30_000 });
    }
  } catch {
    // Docker may be unavailable or already cleaned up; teardown stays best-effort.
  }
}

export default async function globalTeardown(): Promise<void> {
  await stopStack();
  await fs.rm(KEYCLOAK_E2E_STATE_FILE, { force: true });
  await sweepKeycloakContainers();
}
