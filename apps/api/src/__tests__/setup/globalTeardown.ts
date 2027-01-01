import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { eventLoopMonitor } from '../../utils/eventLoopMonitor.js';
import { logger } from '../../utils/logger.js';

const execFileAsync = promisify(execFile);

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
    if (ids.length > 0) {
      logger.info('Removed orphaned Keycloak test containers', { count: ids.length });
    }
  } catch (error) {
    logger.warn('Keycloak test container sweep skipped', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
}

export async function teardown() {
  try {
    logger.info('Starting global teardown for tests');

    if (eventLoopMonitor.isRunning()) {
      eventLoopMonitor.stop();
      logger.info('Event loop monitor stopped');
    }

    if (process.env.SSO_KEYCLOAK_SWEEP === 'true') {
      await sweepKeycloakContainers();
    }

    if (process.env.DATABASE_URL) {
      const { disconnectPrisma } = await import('../../utils/prisma.js');
      await disconnectPrisma();
      logger.info('Prisma disconnected');
    }

    logger.info('Global teardown completed successfully');
  } catch (error) {
    logger.error('Error during global teardown', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    throw error;
  }
}
