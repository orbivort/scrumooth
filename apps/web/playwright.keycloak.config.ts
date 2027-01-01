import { defineConfig, devices } from '@playwright/test';

// Real-stack SSO E2E: Postgres, the Express API, Keycloak in Docker and the Vite
// dev server are started by `e2e/keycloak/global-setup.ts` (see stack.ts). Unlike
// playwright.config.ts this suite never uses the mock service worker, and it is
// ignored by the default config so mock-mode runs stay Docker-free.
export default defineConfig({
  testDir: './e2e/keycloak',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: {
    timeout: 15_000,
  },
  outputDir: 'test-results/keycloak',
  reporter: process.env.CI
    ? [
        ['list'],
        ['github'],
        ['html', { outputFolder: 'playwright-report/keycloak' }],
        ['json', { outputFile: 'test-results/keycloak-results.json' }],
      ]
    : [
        ['list'],
        ['html', { outputFolder: 'playwright-report/keycloak' }],
        ['json', { outputFile: 'test-results/keycloak-results.json' }],
      ],
  globalSetup: './e2e/keycloak/global-setup.ts',
  globalTeardown: './e2e/keycloak/global-teardown.ts',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 20_000,
    navigationTimeout: 30_000,
  },
  projects: [
    {
      name: 'chromium-keycloak',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
