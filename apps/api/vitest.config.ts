import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import { defineConfig, configDefaults } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Resolve the test database URL once in the main process so it reaches every
// worker. Without this, workers load apps/api/.env (the dev database) when no
// .env.test exists, and mutations from globalSetup are not inherited by v5
// workers. Precedence: shell/CI env > apps/api/.env.test > localhost default.
dotenv.config({ path: path.resolve(__dirname, '.env.test') });

const testDatabaseUrl =
  process.env.DATABASE_URL || 'postgresql://test:test@localhost:5432/scrumooth_test';

// Pin the resolved test values in the main process as well. `test.env` only
// reaches workers, so without this the global setup/teardown modules load
// apps/api/.env (the dev database) when they import app config.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = testDatabaseUrl;

export default defineConfig({
  root: __dirname,
  test: {
    globals: true,
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
    exclude: [
      ...configDefaults.exclude,
      'dist/**',
      'coverage/**',
      'prisma/**',
      'src/generated/**',
      // Requires a Docker-hosted Keycloak; run explicitly via vitest.keycloak.config.ts
      'src/__tests__/integration-keycloak/**',
    ],
    setupFiles: ['./vitest-setup.ts'],
    globalSetup: [
      './src/__tests__/setup/globalSetup.ts',
      './src/__tests__/setup/globalTeardown.ts',
    ],
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: testDatabaseUrl,
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      reportsDirectory: './coverage',
      // Vitest 5 matches these against project-root-relative paths without picomatch's
      // `contains`, so a directory has to be spelled as a glob: the trailing-slash form
      // (`'src/__tests__/'`) silently matches nothing and the test helpers were being
      // gated as if they were product code.
      exclude: [
        '**/node_modules/**',
        '**/dist/**',
        'src/__tests__/**',
        'src/types/**',
        'src/**/*.d.ts',
        'prisma/**',
        'src/generated/**',
        // Barrel files without a runtime statement and type-only declaration files are not
        // instrumentable: V8 reports them as 0 % on every metric, which is never actionable.
        // `src/services/email/templates/index.ts` is intentionally NOT excluded — it declares
        // the runtime `TEMPLATE_PATHS` constant and is fully covered.
        'src/services/email/index.ts',
        'src/services/email/providers/index.ts',
        'src/services/email/types/**',
      ],
      // `coverage.include` is what makes never-imported modules show up with 0 %; the
      // former `all: true` flag was removed in Vitest 4 and no longer did anything.
      include: ['src/**/*.ts'],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
        // The gate is per file, not only on the aggregate: a single file may not regress
        // below the floor while the rest of the package keeps the average high.
        perFile: true,
      },
    },
    testTimeout: 30000,
    hookTimeout: 30000,
    // `maxConcurrency` only limits `test.concurrent`, not files. Serialize test
    // files instead so integration/e2e tests do not race on the shared database.
    fileParallelism: false,
    clearMocks: true,
    restoreMocks: true,
    unstubGlobals: true,
    unstubEnvs: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@routes': path.resolve(__dirname, './src/routes'),
      '@controllers': path.resolve(__dirname, './src/controllers'),
      '@services': path.resolve(__dirname, './src/services'),
      '@middleware': path.resolve(__dirname, './src/middleware'),
      '@utils': path.resolve(__dirname, './src/utils'),
      '@types': path.resolve(__dirname, './src/types'),
      '@e2e-helpers': path.resolve(__dirname, './src/__tests__/e2e/helpers'),
    },
  },
});
