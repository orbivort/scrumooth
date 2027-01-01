import { defineConfig } from 'vitest/config';

import baseConfig from './vitest.config.js';

const KEYCLOAK_SUITE_GLOB = 'src/__tests__/integration-keycloak/**';

// The base config excludes the Keycloak suite so default test runs stay Docker-free.
// This config re-enables only that suite and raises the hook timeout for container
// startup and image pulls.
export default defineConfig({
  ...baseConfig,
  test: {
    ...baseConfig.test,
    include: ['src/__tests__/integration-keycloak/**/*.test.ts'],
    exclude: (baseConfig.test?.exclude ?? []).filter((pattern) => pattern !== KEYCLOAK_SUITE_GLOB),
    testTimeout: 30_000,
    hookTimeout: 240_000,
  },
});
