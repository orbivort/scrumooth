import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig, configDefaults, coverageConfigDefaults } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: __dirname,
  test: {
    globals: true,
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'dist/**', 'coverage/**'],
    env: {
      NODE_ENV: 'test',
    },
    clearMocks: true,
    restoreMocks: true,
    unstubGlobals: true,
    unstubEnvs: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      reportsDirectory: './coverage',
      // Vitest 5 matches exclude entries against project-root-relative paths, so a
      // directory must be written as a glob — the old trailing-slash form matched nothing.
      exclude: [
        ...coverageConfigDefaults.exclude,
        '**/node_modules/**',
        '**/dist/**',
        'src/__tests__/**',
        '**/*.d.ts',
      ],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
        // Intentionally aggregate-only: several shared constants modules
        // (e.g. definitionDefaults.ts, time.ts) are below 80% per file.
      },
    },
    testTimeout: 30000,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
