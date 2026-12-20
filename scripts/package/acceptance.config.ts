// The acceptance day of T-032 against the packaged app (T-018 O10): `npm run test:package-acceptance`
// after `npm run package`. Not part of `check`: it needs the built package of this machine. Every
// test starts its own copy of the package (scripts/package/run-package.ts).
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'acceptance-day.spec.ts',
  outputDir: '../../test-results/package-acceptance',
  forbidOnly: true,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    serviceWorkers: 'block',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
