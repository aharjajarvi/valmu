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
  expect: { toHaveScreenshot: { threshold: 0 } },
});
