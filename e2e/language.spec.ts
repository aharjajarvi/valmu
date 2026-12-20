// T-009 C2 and spec § 12.5 "Languages" for the shell: the default language comes from the
// browser, switching changes every visible string without a reload, dates follow the language,
// and long strings do not break the layout.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { appReady, MESSAGES, onlyIn, openApp, visibleTexts, setLanguage } from './shell-helpers.ts';

// The isolated instance's fixed clock is 2026-01-15T09:00:00Z (packages/testkit): ISO week 3.
const TODAY = { fi: '15.1.2026 · vko 3', en: '15 Jan 2026 · week 3' };

for (const [locale, language] of [
  ['fi-FI', 'fi'],
  ['en-US', 'en'],
  ['de-DE', 'fi'],
] as const) {
  test.describe(`browser language ${locale}`, () => {
    test.use({ locale });
    test(`T-009 C2: the UI opens in ${language} when the browser asks for ${locale}`, async ({ page, instance }) => {
      await openApp(page, instance, '/');
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      await expect(page.getByTestId('nav-tasks')).toHaveText(MESSAGES[language]['nav.tasks']);
      await expect(page.getByTestId('today')).toHaveText(TODAY[language]);
    });
  });
}

async function expectAllIn(page: Page, language: 'fi' | 'en'): Promise<void> {
  const other = new Set(onlyIn(language === 'fi' ? 'en' : 'fi'));
  const texts = await visibleTexts(page);
  expect(texts.length).toBeGreaterThan(20);
  expect(texts.filter((t) => other.has(t)), `strings of the other language while in ${language}`).toEqual([]);
}

test.describe('switching the language', () => {
  test.use({ locale: 'fi-FI' });

  test('T-009 C2: switching the language changes every visible string without a reload', async ({ page, instance }) => {
    await openApp(page, instance, '/tasks');
    await expectAllIn(page, 'fi');
    await page.evaluate(() => {
      (window as unknown as { noReload: boolean }).noReload = true;
    });

    await setLanguage(page, 'en');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(MESSAGES.en['nav.tasks']);
    // T-043 C2: the language button shows the code of the UI language.
    await expect(page.getByTestId('language-button')).toHaveText('EN');
    await expectAllIn(page, 'en');
    await page.keyboard.press('?');
    await expect(page.getByRole('dialog', { name: MESSAGES.en['shortcuts.title'] })).toBeVisible();
    await expectAllIn(page, 'en');
    await page.keyboard.press('Escape');

    await setLanguage(page, 'fi');
    await expect(page.locator('html')).toHaveAttribute('lang', 'fi');
    await expectAllIn(page, 'fi');
    expect(await page.evaluate(() => (window as unknown as { noReload?: boolean }).noReload)).toBe(true);
    expect(new URL(page.url()).pathname).toBe('/tasks');
  });

  test('T-009 C2: the chosen language is kept over a reload', async ({ page, instance }) => {
    await openApp(page, instance, '/');
    await setLanguage(page, 'en');
    await page.reload();
    await appReady(page);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByTestId('language-button')).toHaveAttribute('data-setting', 'en');
    await expect(page.getByTestId('language-button')).toHaveText('EN');
  });
});

for (const language of ['fi', 'en'] as const) {
  test(`§ 12.5 Languages: long strings do not break the shell layout in ${language}`, async ({ page, instance }) => {
    await openApp(page, instance, '/');
    await setLanguage(page, language);
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await page.evaluate(() => {
        const out: string[] = [];
        const root = document.documentElement;
        if (root.scrollWidth > root.clientWidth) out.push(`page scrolls sideways: ${root.scrollWidth} > ${root.clientWidth}`);
        // T-043: the top bar too; text that is only for screen readers (`sr-only`) has no room on purpose.
        for (const el of Array.from(document.querySelectorAll('[data-testid=sidebar] *, [data-testid=top-bar] *'))) {
          // A label that needs more room than it has is cut off (ellipsis) or overflows.
          if (el.closest('.sr-only')) continue;
          if (el.getClientRects().length > 0 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible') {
            out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim()}" ${el.scrollWidth} > ${el.clientWidth}`);
          }
        }
        return out;
      });
      expect(overflow, `width ${width}`).toEqual([]);
    }
  });
}
