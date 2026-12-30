import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  globalSetup: './global-setup.ts',
  testIgnore: ['**/acceptance/**'],
  timeout: 180_000,
  expect: { timeout: 10_000 },
  globalTimeout: process.env.CI ? 30 * 60_000 : 0,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  fullyParallel: false,
  workers: 1,
  outputDir: 'test-results',
  preserveOutput: 'failures-only',
  reporter: [
    ['list'],
    ['html', { outputFolder: 'reports', open: 'never' }]
  ],
  use: {
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'retain-on-failure'
  }
})
