// Ensures the PostgreSQL database required by integration/e2e tests exists and
// is reachable before Vitest runs. Reuses an existing database/server when
// possible, and falls back to a dedicated Docker container otherwise.
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_TEST_DATABASE_URL = 'postgresql://test:test@localhost:5432/scrumooth_test';
const TEST_DB_CONTAINER = 'scrumooth-test-postgres';
const TEST_DB_IMAGE = 'postgres:18-alpine';
const READY_TIMEOUT_MS = 90_000;
const READY_POLL_INTERVAL_MS = 1_000;
const COMMAND_TIMEOUT_MS = 120_000;
const TCP_PROBE_TIMEOUT_MS = 2_000;
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const API_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRISMA_BIN = path.join(API_DIR, 'node_modules', '.bin', 'prisma');

interface ParsedDatabaseUrl {
  rawUrl: string;
  adminUrl: string;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

interface CommandResult {
  stdout: string;
  stderr: string;
}

interface CommandFailure {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

class CommandError extends Error {
  constructor(
    public readonly command: string,
    public readonly failure: CommandFailure,
  ) {
    super(
      `${command} exited with code ${String(failure.exitCode)}${failure.timedOut ? ' (timed out)' : ''}`,
    );
    this.name = 'CommandError';
  }
}

type DatabaseProbe = 'ready' | 'missing-database' | 'auth-failed' | 'unreachable';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function run(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    input?: string;
    timeoutMs?: number;
  } = {},
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timeoutMs = options.timeoutMs ?? COMMAND_TIMEOUT_MS;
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
      reject(
        new CommandError(command, {
          exitCode: null,
          signal: null,
          timedOut: false,
          stdout,
          stderr: `${stderr}${error.message}`,
        }),
      );
    });

    child.on('close', (exitCode, signal) => {
      clearTimeout(timer);
      if (exitCode === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(
        new CommandError(command, {
          exitCode,
          signal,
          timedOut,
          stdout,
          stderr,
        }),
      );
    });

    child.stdin.end(options.input ?? '');
  });
}

function parseDatabaseUrl(value: string): ParsedDatabaseUrl {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('DATABASE_URL is not a valid URL');
  }

  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error(`Unsupported DATABASE_URL protocol "${parsed.protocol}"`);
  }

  const host = parsed.hostname;
  if (!host) {
    throw new Error('DATABASE_URL must include a hostname');
  }

  const port = parsed.port ? Number.parseInt(parsed.port, 10) : 5432;
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error('DATABASE_URL contains an invalid port');
  }

  const user = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));

  if (!user) {
    throw new Error('DATABASE_URL must include a username');
  }
  if (!IDENTIFIER_PATTERN.test(database)) {
    throw new Error(
      `DATABASE_URL database name "${database}" must be a plain SQL identifier ` +
        '(letters, digits and underscores only)',
    );
  }

  const adminUrl = new URL(parsed.toString());
  adminUrl.pathname = '/postgres';

  return {
    rawUrl: value,
    adminUrl: adminUrl.toString(),
    host,
    port,
    user,
    password,
    database,
  };
}

function displayTarget(target: ParsedDatabaseUrl): string {
  return `${target.host}:${target.port}/${target.database}`;
}

function isTcpReachable(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(TCP_PROBE_TIMEOUT_MS, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

function prismaEnv(databaseUrl: string): NodeJS.ProcessEnv {
  return { ...process.env, NODE_ENV: 'test', DATABASE_URL: databaseUrl };
}

async function probeDatabase(databaseUrl: string): Promise<DatabaseProbe> {
  try {
    await run(PRISMA_BIN, ['db', 'execute', '--stdin'], {
      cwd: API_DIR,
      env: prismaEnv(databaseUrl),
      input: 'SELECT 1;',
    });
    return 'ready';
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    const output = `${error.failure.stdout}\n${error.failure.stderr}`;
    if (output.includes('P1003')) return 'missing-database';
    if (output.includes('P1000') || output.includes('P1010')) return 'auth-failed';
    if (output.includes('P1001') || output.includes('P1002')) return 'unreachable';
    throw error;
  }
}

async function runMigrations(target: ParsedDatabaseUrl): Promise<void> {
  try {
    await run(PRISMA_BIN, ['migrate', 'deploy'], {
      cwd: API_DIR,
      env: prismaEnv(target.rawUrl),
      timeoutMs: COMMAND_TIMEOUT_MS,
    });
  } catch (error) {
    if (error instanceof CommandError) {
      const output = `${error.failure.stdout}\n${error.failure.stderr}`.trim();
      throw new Error(
        `Failed to apply migrations to test database ${displayTarget(target)}: ${output}`,
        { cause: error },
      );
    }
    throw error;
  }
}

async function createDatabaseOnExistingServer(target: ParsedDatabaseUrl): Promise<void> {
  // Escape the already-validated identifier for safe inline SQL.
  const createSql = `CREATE DATABASE "${target.database.replaceAll('"', '""')}";`;
  try {
    await run(PRISMA_BIN, ['db', 'execute', '--stdin'], {
      cwd: API_DIR,
      env: prismaEnv(target.adminUrl),
      input: createSql,
    });
  } catch (error) {
    // Another process may have created it concurrently.
    if ((await probeDatabase(target.rawUrl)) === 'ready') return;
    if (error instanceof CommandError) {
      const output = `${error.failure.stdout}\n${error.failure.stderr}`.trim();
      throw new Error(
        `Failed to create test database "${target.database}" on ${target.host}:${target.port}: ${output}`,
        { cause: error },
      );
    }
    throw error;
  }
}

// Resolves superuser credentials for an existing PostgreSQL server so the test
// role can be bootstrapped when it is missing (e.g. the dev Compose database is
// already listening on the same port). Prefers TEST_DB_ADMIN_URL, then falls
// back to DB_USER/DB_PASSWORD from the repository root .env.
function resolveAdminCredentials(target: ParsedDatabaseUrl): ParsedDatabaseUrl | null {
  const adminUrlEnv = process.env.TEST_DB_ADMIN_URL;
  if (adminUrlEnv) {
    try {
      return parseDatabaseUrl(adminUrlEnv);
    } catch (error) {
      throw new Error(
        `TEST_DB_ADMIN_URL is invalid: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  const { DB_USER, DB_PASSWORD } = process.env;
  if (DB_USER && DB_PASSWORD) {
    const adminUrl =
      `postgresql://${encodeURIComponent(DB_USER)}:${encodeURIComponent(DB_PASSWORD)}` +
      `@${target.host}:${target.port}/postgres`;
    return parseDatabaseUrl(adminUrl);
  }

  return null;
}

async function bootstrapTestRole(
  admin: ParsedDatabaseUrl,
  target: ParsedDatabaseUrl,
): Promise<void> {
  if (!IDENTIFIER_PATTERN.test(target.user)) {
    throw new Error(
      `Test database user "${target.user}" must be a plain SQL identifier ` +
        '(letters, digits and underscores only)',
    );
  }

  // Both values are escaped for inline SQL; the role name is additionally
  // constrained by IDENTIFIER_PATTERN above.
  const role = target.user.replaceAll('"', '""');
  const password = target.password.replaceAll("'", "''");
  const sql =
    'DO $bootstrap$\n' +
    'BEGIN\n' +
    `  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN\n` +
    `    CREATE ROLE "${role}" LOGIN PASSWORD '${password}' CREATEDB;\n` +
    '  ELSE\n' +
    `    ALTER ROLE "${role}" LOGIN PASSWORD '${password}' CREATEDB;\n` +
    '  END IF;\n' +
    'END\n' +
    '$bootstrap$;';

  await run(PRISMA_BIN, ['db', 'execute', '--stdin'], {
    cwd: API_DIR,
    env: prismaEnv(admin.adminUrl),
    input: sql,
  });
}

async function waitForDatabase(target: ParsedDatabaseUrl): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await isTcpReachable(target.host, target.port)) {
      const probe = await probeDatabase(target.rawUrl).catch(() => 'unreachable' as const);
      if (probe === 'ready') return;
    }
    await sleep(READY_POLL_INTERVAL_MS);
  }
  throw new Error(
    `Timed out after ${READY_TIMEOUT_MS / 1000}s waiting for test database ${displayTarget(target)}`,
  );
}

async function ensureDockerAvailable(): Promise<void> {
  try {
    await run('docker', ['info', '--format', '{{.ServerVersion}}'], {
      timeoutMs: 15_000,
    });
  } catch {
    throw new Error(
      'Test database is unavailable and Docker is not usable. Start PostgreSQL at ' +
        'localhost:5432 or make sure the Docker daemon is running.',
    );
  }
}

async function isContainerRunning(containerName: string): Promise<boolean | null> {
  try {
    const { stdout } = await run(
      'docker',
      ['container', 'inspect', '--format', '{{.State.Running}}', containerName],
      { timeoutMs: 15_000 },
    );
    return stdout.trim() === 'true';
  } catch (error) {
    if (error instanceof CommandError) {
      const output = `${error.failure.stdout}\n${error.failure.stderr}`;
      if (output.includes('No such') || output.includes('no such')) return null;
    }
    throw error;
  }
}

async function provisionWithDocker(target: ParsedDatabaseUrl): Promise<'created' | 'reused'> {
  if (!LOCAL_HOSTS.has(target.host)) {
    throw new Error(
      `Test database ${displayTarget(target)} is unreachable. Automatic provisioning ` +
        'is only supported for local databases.',
    );
  }

  await ensureDockerAvailable();

  const running = await isContainerRunning(TEST_DB_CONTAINER);
  if (running === true) {
    await waitForDatabase(target);
    return 'reused';
  }

  if (running === false) {
    try {
      await run('docker', ['start', TEST_DB_CONTAINER], { timeoutMs: COMMAND_TIMEOUT_MS });
    } catch (error) {
      if (error instanceof CommandError) {
        const output = `${error.failure.stdout}\n${error.failure.stderr}`.trim();
        throw new Error(
          `Failed to start existing test database container "${TEST_DB_CONTAINER}": ${output}`,
          { cause: error },
        );
      }
      throw error;
    }
    await waitForDatabase(target);
    return 'reused';
  }

  try {
    await run(
      'docker',
      [
        'run',
        '--detach',
        '--name',
        TEST_DB_CONTAINER,
        '--publish',
        `${target.port}:5432`,
        '--env',
        `POSTGRES_USER=${target.user}`,
        '--env',
        `POSTGRES_PASSWORD=${target.password}`,
        '--env',
        `POSTGRES_DB=${target.database}`,
        TEST_DB_IMAGE,
      ],
      { timeoutMs: 300_000 },
    );
  } catch (error) {
    if (error instanceof CommandError) {
      const output = `${error.failure.stdout}\n${error.failure.stderr}`.trim();
      throw new Error(
        `Failed to create test database container "${TEST_DB_CONTAINER}" on port ` +
          `${target.port}: ${output}`,
        { cause: error },
      );
    }
    throw error;
  }

  await waitForDatabase(target);
  return 'created';
}

function reportProvisioning(
  action: 'created' | 'reused',
  target: ParsedDatabaseUrl,
  detail: string,
): void {
  const verb = action === 'created' ? 'CREATED' : 'REUSED';
  console.info(
    `[test-db] Test database "${target.database}" was ${verb} at ${target.host}:${target.port} (${detail}).`,
  );
}

export async function ensureTestDatabase(
  databaseUrl: string = process.env.DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL,
): Promise<void> {
  const target = parseDatabaseUrl(databaseUrl);

  if (await isTcpReachable(target.host, target.port)) {
    const probe = await probeDatabase(target.rawUrl);

    if (probe === 'ready') {
      await runMigrations(target);
      reportProvisioning('reused', target, 'existing PostgreSQL server');
      return;
    }

    if (probe === 'missing-database') {
      await createDatabaseOnExistingServer(target);
      await runMigrations(target);
      reportProvisioning('created', target, 'created on existing PostgreSQL server');
      return;
    }

    if (probe === 'auth-failed') {
      let bootstrapFailure = '';
      const admin = resolveAdminCredentials(target);
      if (admin) {
        try {
          await bootstrapTestRole(admin, target);
          const recheck = await probeDatabase(target.rawUrl);
          if (recheck === 'ready' || recheck === 'missing-database') {
            if (recheck === 'missing-database') {
              await createDatabaseOnExistingServer(target);
            }
            await runMigrations(target);
            reportProvisioning(
              'created',
              target,
              'bootstrapped test role on existing PostgreSQL server',
            );
            return;
          }
        } catch (error) {
          bootstrapFailure = error instanceof Error ? error.message : String(error);
        }
      }

      throw new Error(
        `PostgreSQL is reachable at ${target.host}:${target.port} but rejected the test ` +
          `credentials for user "${target.user}". Either stop the conflicting server on port ` +
          `${target.port} so the test container can be started, or provide admin credentials ` +
          `via DB_USER/DB_PASSWORD (or TEST_DB_ADMIN_URL) so the test role can be bootstrapped.${
            bootstrapFailure
              ? ` Bootstrapping attempt failed: ${bootstrapFailure}`
              : ' No admin credentials were available.'
          }`,
      );
    }
  }

  const action = await provisionWithDocker(target);
  await runMigrations(target);
  reportProvisioning(
    action,
    target,
    action === 'created'
      ? `new Docker container "${TEST_DB_CONTAINER}" (${TEST_DB_IMAGE})`
      : `existing Docker container "${TEST_DB_CONTAINER}"`,
  );
}
