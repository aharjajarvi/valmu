// The fixes of the acceptance day (task T-037) beyond the keyboard path of the scenario in
// acceptance-day.spec.ts: the done box of the site page by click and on a stale row (O2, C2), and a
// prefix of a capture code in the palette and the paste dialog, with two codes that share it (O3,
// C3, trap T2). The seed (packages/testkit/src/seed.ts, `SEED_SITES`): Pohjala (`pj`) has the open
// tasks `SEED_SITE_TASKS.meter` (Energiamittaus) and `SEED_TASKS.install` (Covec-linja).
import type { Page } from '@playwright/test';
import { type Site, SiteResponse, SitesResponse, type Task, TaskListResponse, TaskResponse, TreeResponse, WorkspaceListResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, SEED_SITE_TASKS, SEED_SITES, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

interface Seeded {
  w: string;
  inbox: string;
  covec: string;
  energy: string;
  main: Site;
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seed: workspace');
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  const energy = tree.items.find((i) => i.name === SEED_ITEMS.energy)?.id;
  const main = SitesResponse.parse(await (await instance.api(`/api/w/${w}/sites/all`)).json()).sites.find((x) => x.name === SEED_SITES.main);
  if (!covec || !energy || !main) throw new Error('seed');
  return { w, inbox: tree.inbox.id, covec, energy, main };
}

async function tasksIn(instance: IsolatedInstance, w: string, containerId: string): Promise<Task[]> {
  return TaskListResponse.parse(await (await instance.api(`/api/w/${w}/tasks?containerId=${containerId}`)).json()).tasks;
}

async function taskIn(instance: IsolatedInstance, w: string, containerId: string, title: string): Promise<Task> {
  const found = (await tasksIn(instance, w, containerId)).find((t) => t.title === title);
  if (!found) throw new Error(`no task ${title}`);
  return found;
}

async function newSite(instance: IsolatedInstance, w: string, name: string, captureCode: string): Promise<Site> {
  const res = await instance.api(`/api/w/${w}/sites/sites`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, captureCode }) });
  expect(res.status).toBe(201);
  return SiteResponse.parse(await res.json()).site;
}

/** The app in English on the workspace with every feature. */
async function openApp(page: Page, instance: IsolatedInstance, path = '/'): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-01-15T09:00:00.000Z'));
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.getByTestId('nav-tasks')).toHaveText(en['nav.tasks']);
}

const row = (page: Page, title: string) => page.getByTestId('site-task').filter({ has: page.getByTestId('site-task-title').getByText(title, { exact: true }) });

test.describe('T-037 O2: the site page marks a task done in place (finding F10 of T-032)', () => {
  // The stale row's refusal is a 409 answer, which the browser logs.
  test.use({ expectedConsoleErrors: /status of 409/ });
  test('C2: one click on the done box: the task leaves the list, one versioned change; a stale row is refused with the list message and nothing changes', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/sites/${s.main.id}`);
    await expect(page.getByTestId('site-page-name')).toHaveText(SEED_SITES.main);
    const titles = page.getByTestId('site-task-title');
    await expect(titles).toHaveText([SEED_SITE_TASKS.meter, SEED_TASKS.install]);
    const meter = await taskIn(instance, s.w, s.energy, SEED_SITE_TASKS.meter);
    await expect(row(page, SEED_SITE_TASKS.meter).getByTestId('task-row-status')).toHaveAttribute('aria-label', en['site.task.done'].replace('{title}', SEED_SITE_TASKS.meter));
    await row(page, SEED_SITE_TASKS.meter).getByTestId('task-row-status').click();
    await expect(titles).toHaveText([SEED_TASKS.install]);
    await expect(page.getByTestId('site-page-count')).toHaveText(en['site.page.count'].replace('{count}', '1'));
    expect(await taskIn(instance, s.w, s.energy, SEED_SITE_TASKS.meter)).toMatchObject({ status: 'done', version: meter.version + 1 });

    // A stale row: the page keeps showing the version it read while another tab renames the task.
    const shown = await (await instance.api(`/api/w/${s.w}/sites/sites/${s.main.id}/tasks`)).text();
    await page.route(
      (url) => url.pathname === `/api/w/${s.w}/sites/sites/${s.main.id}/tasks`,
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: shown }),
    );
    const install = await taskIn(instance, s.w, s.covec, SEED_TASKS.install);
    const renamed = await instance.api(`/api/w/${s.w}/tasks/${install.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: install.version, title: `${SEED_TASKS.install} (toinen välilehti)` }),
    });
    const current = TaskResponse.parse(await renamed.json()).task;
    await row(page, SEED_TASKS.install).getByTestId('task-row-status').click();
    await expect(page.getByTestId('task-error')).toHaveText(en['workspace.error.version-conflict']);
    expect(await taskIn(instance, s.w, s.covec, current.title)).toMatchObject({ status: current.status, version: current.version });
    await page.unrouteAll({ behavior: 'wait' });
  });
});

test.describe('T-037 O3: a prefix of a capture code in the palette and the paste dialog (findings F1, F16 of T-032)', () => {
  test('C3, trap T2: the palette lists the site of a code prefix and Tab takes it; a prefix of two codes saves nothing until one is chosen', async ({ page, instance }) => {
    const s = await seeded(instance);
    const a = await newSite(instance, s.w, 'Ensimmäinen', 'kjab');
    const b = await newSite(instance, s.w, 'Toinen', 'kjcd');
    await openApp(page, instance);
    const before = (await tasksIn(instance, s.w, s.inbox)).length;
    await page.keyboard.press('Control+k');
    const palette = page.getByTestId('palette');
    const chip = palette.getByTestId('palette-chips').locator('[data-testid="capture-chip"][data-kind="site"]');
    await page.keyboard.type('Paletista +kja');
    await expect(palette.getByTestId('capture-suggestion')).toHaveText([`Ensimmäinen${en['capture.site.kind']}`]);
    await page.keyboard.press('Tab');
    await expect(palette.getByTestId('palette-input')).toHaveValue('Paletista +kjab ');
    await expect(chip).toHaveText('+ Ensimmäinen');
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    expect((await tasksIn(instance, s.w, s.inbox)).find((t) => t.title === 'Paletista')?.siteId).toBe(a.id);

    // Two codes share `kj`: both are listed, the chip asks, and Enter saves nothing.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Kumpi +kj');
    await expect(palette.getByTestId('capture-suggestion')).toHaveCount(2);
    await expect(chip).toHaveAttribute('data-state', 'ambiguous');
    await page.keyboard.press('Enter');
    await expect(palette.getByTestId('palette-problem')).toHaveText(en['capture.problem.ambiguous']);
    expect((await tasksIn(instance, s.w, s.inbox)).length).toBe(before + 1);
    await chip.getByTestId('capture-choice').filter({ hasText: 'Toinen' }).click();
    await palette.getByTestId('palette-input').press('Enter');
    await expect(palette).toBeHidden();
    expect((await tasksIn(instance, s.w, s.inbox)).find((t) => t.title === 'Kumpi')?.siteId).toBe(b.id);

    // The paste dialog: a unique prefix sets the site; a shared one blocks the create button until chosen.
    await page.getByTestId('capture-input').focus();
    await page.getByTestId('capture-input').evaluate((el, text) => {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, 'Rivi A +kjc\nRivi B +kj');
    const dialog = page.getByTestId('paste-dialog');
    const lines = dialog.getByTestId('paste-line');
    const lineChip = (i: number) => lines.nth(i).locator('[data-testid="capture-chip"][data-kind="site"]');
    await expect(lineChip(0)).toHaveText('+ Toinen');
    await expect(lineChip(1)).toHaveAttribute('data-state', 'ambiguous');
    await expect(lineChip(1).getByTestId('capture-choice')).toHaveText(['Ensimmäinen', 'Toinen']);
    await expect(dialog.getByTestId('paste-create')).toBeDisabled();
    await lineChip(1).getByTestId('capture-choice').filter({ hasText: 'Ensimmäinen' }).click();
    await dialog.getByTestId('paste-create').click();
    await expect(dialog).toBeHidden();
    const inbox = await tasksIn(instance, s.w, s.inbox);
    expect([inbox.find((t) => t.title === 'Rivi A')?.siteId, inbox.find((t) => t.title === 'Rivi B')?.siteId]).toEqual([b.id, a.id]);
  });
});
