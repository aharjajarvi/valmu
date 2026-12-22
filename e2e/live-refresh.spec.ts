import type { Page } from '@playwright/test';
import { TIME_SLACK } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';

const LIVE_REFRESH_TARGET_MS = 1_000; // T-008 C4, spec § 3.3 "Live refresh"; enforced with slack until performance work (D-097)
const LIVE_REFRESH_LIMIT_MS = LIVE_REFRESH_TARGET_MS * TIME_SLACK;

type Recorded = Window & { valmuChanges?: unknown[] };

/** Resolves when the page's event stream answered 200; returns the token header it sent. */
async function eventStreamOpened(page: Page): Promise<string | null> {
  const res = await page.waitForResponse((r) => new URL(r.url()).pathname === '/api/events');
  expect(res.status()).toBe(200);
  return (await res.request().allHeaders())['x-valmu-token'] ?? null;
}

/** Records every `valmu:change` window event of the page from now on. */
async function recordChanges(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as Recorded;
    w.valmuChanges = [];
    window.addEventListener('valmu:change', (e) => w.valmuChanges?.push((e as CustomEvent).detail));
  });
}

async function firstChange(page: Page, timeout: number): Promise<unknown> {
  const handle = await page.waitForFunction(() => (window as Recorded).valmuChanges?.[0], undefined, { timeout });
  return handle.jsonValue();
}

test('T-008 C2: the page served by the server carries the token and its API requests pass', async ({ page, instance }) => {
  const opened = eventStreamOpened(page);
  await page.goto('/');
  expect(await opened).toBe(instance.token);
  await expect(page.locator('meta[name="valmu-token"]')).toHaveAttribute('content', instance.token);
  // T-043: the Overview's date line reads the server's clock from `/api/health`.
  await expect(page.getByTestId('today')).toHaveText(/\b20\d\d\b/);
});

test('T-008 C4: a change made elsewhere reaches two open tabs within one second', async ({ page, context, instance }) => {
  const second = await context.newPage();
  const openedA = eventStreamOpened(page);
  const openedB = eventStreamOpened(second);
  await page.goto('/');
  await second.goto(instance.url);
  await Promise.all([openedA, openedB]);
  await recordChanges(page);
  await recordChanges(second);

  const started = Date.now();
  const res = await instance.api('/api/test/notes/e2e-1', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'from another connection' }),
  });
  expect(res.status).toBe(200);
  const expected = { entity: 'test-note', ids: ['e2e-1'], op: 'create' };
  expect(await firstChange(page, LIVE_REFRESH_LIMIT_MS)).toMatchObject(expected);
  expect(await firstChange(second, LIVE_REFRESH_LIMIT_MS)).toMatchObject(expected);
  expect(Date.now() - started).toBeLessThan(LIVE_REFRESH_LIMIT_MS);
  await second.close();
});
