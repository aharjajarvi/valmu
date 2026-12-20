// T-009 C3 and spec § 12.5 "Themes": every shell element renders in light and dark, text
// contrast is at least 4.5:1 in both, no element has a colour outside the theme tokens, and the
// shell has a screenshot baseline in both. Trap T2: the same test runs every screen in both
// colour schemes and first proves that the scheme is really applied.
import type { Page } from '@playwright/test';
import { SCREENSHOT_SKIP_REASON, screenshotsSkipped } from './check-image.ts';
import { expect, test } from './fixtures.ts';
import { applyScreenshotFonts, expectPageFonts, expectScreenshotFonts, type FontProbe } from './screenshot-fonts.ts';
import { appReady, audit, MESSAGES, openApp, openScreen, SCREENS, setTheme } from './shell-helpers.ts';

const en = MESSAGES.en;

/** Elements of the shell whose text must use the pinned fonts (T-018 F3): headings, navigation, body and monospace text. */
const SHELL_FONT_PROBES: readonly FontProbe[] = [
  { name: 'product name (bold)', selector: '[data-testid="product-name"]', kind: 'sans' },
  { name: 'heading of the screen (bold)', selector: 'main h1', kind: 'sans' },
  { name: 'section label (semibold)', selector: '#pinned-heading', kind: 'sans' },
  { name: 'active navigation entry (semibold)', selector: '[data-testid="nav-overview"] span', kind: 'sans' },
  { name: 'navigation entry', selector: '[data-testid="nav-inbox"] span', kind: 'sans' },
  { name: 'body text', selector: '[data-testid="today"]', kind: 'sans' },
  { name: 'language button (semibold)', selector: '[data-testid="language-button"]', kind: 'sans' },
  { name: 'monospace text', selector: '[data-testid="workspace-header-prefix"]', kind: 'mono' },
];

/** Makes the window as tall as the sidebar's content (its own scroll height), so that none of it is cut off. */
async function fitWindowToSidebar(page: Page): Promise<void> {
  const sidebar = page.getByTestId('sidebar');
  const heights = () => sidebar.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
  for (let i = 0; i < 4; i++) {
    const { scroll, client } = await heights();
    if (scroll <= client) return;
    const size = page.viewportSize();
    if (!size) throw new Error('no viewport size');
    await page.setViewportSize({ width: size.width, height: size.height + scroll - client });
  }
  const { scroll, client } = await heights();
  expect(scroll, 'the sidebar still scrolls after the window was fitted to it').toBeLessThanOrEqual(client);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} colour scheme`, () => {
    test.use({ colorScheme: scheme });

    test(`T-009 C3: every screen and the shortcut overlay in ${scheme}: contrast at least 4.5:1, only token colours`, async ({ page, instance }) => {
      await openApp(page, instance, '/');
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
      const first = await audit(page);
      // The scheme is really applied: a dark page background in dark, a light one in light.
      if (scheme === 'dark') expect(first.canvasLuminance).toBeLessThan(0.05);
      else expect(first.canvasLuminance).toBeGreaterThan(0.8);

      // T-043: every screen, also the ones without a navigation entry and the ones that are not built.
      for (const screen of SCREENS) {
        await openScreen(page, screen);
        await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(en[screen.label]);
        const result = await audit(page);
        expect(result.textElements, `${screen.id}: text measured`).toBeGreaterThan(20);
        expect(result.lowContrast, `${screen.id}: low contrast`).toEqual([]);
        expect(result.hardCoded, `${screen.id}: colours outside the tokens`).toEqual([]);
      }

      await page.keyboard.press('?');
      await expect(page.getByRole('dialog', { name: en['shortcuts.title'] })).toBeVisible();
      const overlay = await audit(page);
      expect(overlay.textElements).toBeGreaterThan(60);
      expect(overlay.lowContrast, 'overlay: low contrast').toEqual([]);
      expect(overlay.hardCoded, 'overlay: colours outside the tokens').toEqual([]);
    });

    test(`T-009 C3: screenshot baseline of the shell in ${scheme}`, async ({ page, instance }) => {
      // D-082: on Linux only the check image compares screenshots; the Ubuntu job of CI skips here.
      test.skip(screenshotsSkipped(), SCREENSHOT_SKIP_REASON);
      // T-018 S1, S2: the pinned fonts and their bold faces are installed, before any pixel is compared.
      await expectScreenshotFonts(page.context());
      await page.setViewportSize({ width: 1280, height: 800 });
      await openApp(page, instance, '/');
      // T-043: the date is on the Overview's heading line; the top bar shows the language code.
      await expect(page.getByTestId('today')).toHaveText(/2026/);
      await expect(page.getByTestId('language-button')).toHaveText('EN');
      // T-010: the pinned section and the folder tree have loaded.
      await expect(page.getByTestId('pinned-section')).toBeVisible();
      await expect(page.getByTestId('tree-item').first()).toBeVisible();
      // T-014: the Overview's "my tasks" and "waiting on others" have loaded.
      await expect(page.getByTestId('my-tasks-list-row').first()).toBeVisible();
      await expect(page.getByTestId('waiting-tasks-list-row').first()).toBeVisible();
      // T-021: the sidebar's "Needs attention" (nothing in the seed) and the Overview's Next 5 and project table.
      await expect(page.getByTestId('needs-attention-none')).toBeVisible();
      await expect(page.getByTestId('next-row').first()).toBeVisible();
      await expect(page.getByTestId('overview-projects-empty')).toBeVisible();
      // T-018 F3: the pinned fonts, then the fonts Chromium really drew the shell's text with.
      await applyScreenshotFonts(page);
      await expectPageFonts(page, SHELL_FONT_PROBES);
      // T-018 F4: the sidebar has the height of the window and scrolls on its own, so a full-page
      // image ends at the window's bottom. The window is made as tall as the sidebar's content (it
      // grew with the pinned views and tags of T-019), so the whole sidebar is in the image, down to
      // Trash at its foot (T-043), at any length.
      await fitWindowToSidebar(page);
      await expect(page.getByTestId('nav-trash')).toBeInViewport({ ratio: 1 });
      await expect(page).toHaveScreenshot(`shell-${scheme}.png`, { fullPage: true });
    });
  });
}

test('T-009 C3: the theme follows the operating system live, and a user choice overrides it', async ({ page, instance }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openApp(page, instance, '/');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(html).toHaveClass(/\bdark\b/);

  await setTheme(page, 'light');
  await expect(html).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await appReady(page);
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(page.getByTestId('theme-button')).toHaveAttribute('data-setting', 'light');

  await setTheme(page, 'system');
  await expect(html).toHaveAttribute('data-theme', 'dark');
});
