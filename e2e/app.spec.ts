import { expect, test } from './fixtures.ts';

test('T-002 C1: the server serves the client page, which reads the server version', async ({ page }) => {
  await page.goto('/');
  // Since T-009 the product name is in the sidebar and the page heading names the screen.
  await expect(page.getByTestId('product-name')).toHaveText('Valmu');
  // T-043 C7: the version is in Settings → Status (T-047), not in the shell.
  await expect(page.getByTestId('server-version')).toHaveCount(0);
  await page.getByTestId('top-bar').getByTestId('nav-settings').click();
  await page.getByTestId('settings-nav-status').click();
  await expect(page.getByTestId('status-app-version')).toHaveText(/\b\d+\.\d+\.\d+\b/);
});

test('T-002 C7: a browser console error fails the test even when its assertions pass', async ({ page }) => {
  // The fixture must turn this console error into a failure; `test.fail` expects exactly that.
  test.fail();
  await page.goto('/');
  await page.evaluate(() => console.error('deliberate console error from the guard test'));
  await expect(page.getByTestId('product-name')).toHaveText('Valmu');
});
