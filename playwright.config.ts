import { defineConfig, devices } from '@playwright/test';
import { inCheckImage } from './e2e/check-image.ts';

/** `docker` inside the check image (D-082), else empty. */
const screenshotEnv = inCheckImage() ? 'docker' : '';

// End-to-end suite. Each test starts its own isolated server (e2e/fixtures.ts), so there is no
// `webServer` entry. Run `npm run build:web` first; `npm run test:e2e` and `npm run check` do.
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results/e2e',
  // T-038: the server is bundled once per run; every test's server starts from the bundle.
  globalSetup: './e2e/global-setup.ts',
  forbidOnly: true,
  retries: 0,
  // D-097 (the owner on 2026-12-22: longer timeouts now, performance tuning later): 3 times Playwright
  // 1.65.0's default of 30 000 ms per test (`defaultTimeout = 3e4`, node_modules/playwright/lib/common/index.js)
  // and over 4 times the longest test without its own limit in the `ci` runs 50675558164 to 51046740746
  // (16.1 s on Windows). `test.slow()` makes it 270 000.
  timeout: 90_000,
  fullyParallel: true,
  reporter: [['list']],
  use: {
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    serviceWorkers: 'block',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // Screenshot baselines (T-018 L31, D-082): the Windows set (`-win32`) and the set of the check image
  // (`-linux-docker`). On Linux outside the check image the screenshot tests skip (e2e/check-image.ts),
  // so there is no plain `-linux` set. The comparison is exact (`threshold: 0`, no pixel tolerance). The test pins the fonts
  // before the image with `applyScreenshotFonts` (e2e/screenshot-fonts.ts), so that the development PC
  // and the GitHub Windows runner share one Windows set; it is not a `stylePath` here, because its
  // rules are chosen per platform and the font check must see the page as it is photographed (T-018 F3).
  snapshotPathTemplate: `{testDir}/{testFilePath}-snapshots/{arg}{-projectName}{-platform}${screenshotEnv ? `-${screenshotEnv}` : ''}{ext}`,
  // `timeout` (D-097): 3 times the default of 5 000 ms of each `expect` that waits
  // (`defaultExpectTimeout = 5e3`, node_modules/playwright/lib/matchers/expect.js).
  expect: { timeout: 15_000, toHaveScreenshot: { threshold: 0 } },
});
