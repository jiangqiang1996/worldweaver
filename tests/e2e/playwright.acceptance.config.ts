import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './acceptance',
  testMatch: '**/*.spec.ts',
  globalSetup: './global-setup.ts',
  timeout: 900_000,
  expect: { timeout: 20_000 },
  forbidOnly: !!process.env.CI,
  fullyParallel: false,
  workers: 1,
  outputDir: 'test-results-acceptance',
  preserveOutput: 'failures-only',
  reporter: [['list']],
  use: {
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure'
  }
})
