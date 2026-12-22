// Quick capture, multi-line paste and the command palette (task T-012 C2–C6; spec UC1, UC32, § 6
// "Capture line" and "Command palette", § 11 "Speed of use", § 12.5 "End-to-end": keyboard-only run
// of capture; "Languages": capture parses Finnish and English date words under either UI language;
// "Themes"). The browser clock is fixed to the instance's clock, Thursday 2026-01-15T09:00Z, so
// `pe` is 2026-01-16 on both sides.
import type { Locator, Page } from '@playwright/test';
import {
  ItemWriteResponse,
  PeopleResponse,
  type Task,
  TaskListResponse,
  TreeResponse,
  WorkspaceListResponse,
  WorkspaceResponse,
} from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, SEED_PEOPLE, SEED_TASKS, TIME_SLACK, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, closeEditor, lateCloseEvents, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;
const fi = MESSAGES.fi;
const NOW = new Date('2026-01-15T09:00:00.000Z');

interface Seeded {
  w: string;
  other: string;
  inbox: string;
  covec: string;
  me: string;
  matti: string;
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  const other = list.find((x) => x.settings?.name !== WORKSPACE_NAMES[0])?.id;
  if (!w || !other) throw new Error('seed: workspaces');
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const people = PeopleResponse.parse(await (await instance.api(`/api/w/${w}/people`)).json());
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  const matti = people.people.find((p) => p.name === SEED_PEOPLE.supplierContact)?.id;
  if (!covec || !matti || !people.mePersonId) throw new Error('seed');
  return { w, other, inbox: tree.inbox.id, covec, me: people.mePersonId, matti };
}

async function tasksIn(instance: IsolatedInstance, w: string, containerId: string): Promise<Task[]> {
  return TaskListResponse.parse(await (await instance.api(`/api/w/${w}/tasks?containerId=${containerId}`)).json()).tasks;
}

async function createProject(instance: IsolatedInstance, w: string, name: string): Promise<string> {
  const res = await instance.api(`/api/w/${w}/items`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'project', name }) });
  expect(res.status).toBe(201);
  return ItemWriteResponse.parse(await res.json()).item.id;
}

/** The app in English on the workspace with every feature, its clock fixed, the capture data loaded. */
async function openApp(page: Page, instance: IsolatedInstance, path = '/'): Promise<void> {
  await page.clock.setFixedTime(NOW);
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.getByTestId('tree-item').first()).toBeVisible();
}

const input = (page: Page) => page.getByTestId('capture-input');
const chips = (page: Page) => page.getByTestId('capture-chips');
const chip = (scope: Locator, kind: string) => scope.getByTestId('capture-chip').and(scope.locator(`[data-kind="${kind}"]`));

test.describe('C3: the chips show the parsed result before saving, and the saved task has exactly those fields', () => {
  test('project by capture code, priority, a Finnish date word and an owner; Enter saves', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance);
    await input(page).fill('Korjaa pumppu #covec !1 @matti pe');
    const c = chips(page);
    await expect(c.getByTestId('capture-chip-container')).toHaveText(`In: ${SEED_ITEMS.covec}`);
    await expect(chip(c, 'project')).toHaveText(`# ${SEED_ITEMS.covec}`);
    await expect(chip(c, 'priority')).toHaveText('P1');
    await expect(chip(c, 'owner')).toHaveText(`Owner: ${SEED_PEOPLE.supplierContact}`);
    await expect(chip(c, 'date')).toHaveText('Due 16 Jan 2026');
    await expect(c.getByTestId('capture-chip').and(c.locator('[data-state="set"]'))).toHaveCount(4);
    const before = (await tasksIn(instance, s.w, s.covec)).length;
    await input(page).press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(`Saved: Korjaa pumppu → ${SEED_ITEMS.covec}`);
    await expect(input(page)).toHaveValue('');
    const tasks = await tasksIn(instance, s.w, s.covec);
    expect(tasks).toHaveLength(before + 1);
    expect(tasks.find((t) => t.title === 'Korjaa pumppu')).toMatchObject({ priority: 1, dueDate: '2026-01-16', ownerPersonId: s.matti, status: 'todo' });
  });

  test('§ 11, § 12.5: keyboard only, timed: focus key, # picker with Tab, priority, date, Enter', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance);
    const started = Date.now();
    await page.keyboard.press('a');
    await expect(input(page)).toBeFocused();
    await page.keyboard.type('Vaihda suodatin #co');
    await expect(page.getByTestId('capture-suggestion').first()).toHaveText(new RegExp(SEED_ITEMS.covec));
    await page.keyboard.press('Tab');
    await expect(input(page)).toHaveValue('Vaihda suodatin #covec ');
    await page.keyboard.type('!2 huomenna');
    await expect(chip(chips(page), 'date')).toHaveText('Due 16 Jan 2026');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(`Saved: Vaihda suodatin → ${SEED_ITEMS.covec}`);
    const elapsed = Date.now() - started;
    // Spec § 2 "Capture in ≤ 5 seconds"; the scripted sequence is 33 keys. Enforced with slack until
    // performance work (D-097).
    const CAPTURE_TARGET_MS = 5_000;
    expect(elapsed).toBeLessThan(CAPTURE_TARGET_MS * TIME_SLACK);
    expect((await tasksIn(instance, s.w, s.covec)).find((t) => t.title === 'Vaihda suodatin')).toMatchObject({ priority: 2, dueDate: '2026-01-16' });
  });

  test('the default project is the open page; an unknown #project goes to the Inbox with a warning and keeps its text', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.covec}`);
    await input(page).fill('Sivulta');
    await expect(chips(page).getByTestId('capture-chip-container')).toHaveText(`In: ${SEED_ITEMS.covec}`);
    await input(page).press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(`Saved: Sivulta → ${SEED_ITEMS.covec}`);
    await input(page).fill('Korjaa #xyz');
    await expect(chip(chips(page), 'project')).toHaveAttribute('data-state', 'unknown');
    await expect(chip(chips(page), 'project')).toHaveText(en['capture.chip.projectUnknown'].replace('{text}', '#xyz'));
    await expect(chips(page).getByTestId('capture-chip-container')).toHaveText(`In: ${en['nav.inbox']}`);
    await input(page).press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(`Saved: Korjaa #xyz → ${en['nav.inbox']}`);
    expect((await tasksIn(instance, s.w, s.inbox)).map((t) => t.title)).toContain('Korjaa #xyz');
  });

  test('>waiting makes the task wait and keeps "me" as the owner; %tag names the seeded tag (T-019), an unknown +site is unknown (T-013)', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance);
    await input(page).fill('Tarjous >matti %kiire +kj');
    await expect(chip(chips(page), 'waiting')).toHaveText(`Waiting on: ${SEED_PEOPLE.supplierContact}`);
    // T-019: `%kiire` names the seeded tag `kiire` and leaves the title (more in e2e/grid.spec.ts).
    await expect(chip(chips(page), 'tag')).toHaveAttribute('data-state', 'set');
    // T-012 O7: the seed has no site `kj`; the chip offers to create it, and nothing is created without that click.
    await expect(chip(chips(page), 'site')).toHaveAttribute('data-state', 'unknown');
    await input(page).press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(`Saved: Tarjous +kj → ${en['nav.inbox']}`);
    expect((await tasksIn(instance, s.w, s.inbox)).find((t) => t.title === 'Tarjous +kj')).toMatchObject({
      status: 'waiting',
      waitingPersonId: s.matti,
      ownerPersonId: s.me,
    });
  });
});

test.describe('C2: nothing is guessed', () => {
  test('an ambiguous prefix creates nothing until the user chooses; an exact capture code wins over a name prefix', async ({ page, instance }) => {
    const s = await seeded(instance);
    const a = await createProject(instance, s.w, 'Testi A');
    const b = await createProject(instance, s.w, 'Testi B');
    await createProject(instance, s.w, 'Covec varaosat');
    await openApp(page, instance);
    await input(page).fill('Osat #covec');
    await expect(chip(chips(page), 'project')).toHaveText(`# ${SEED_ITEMS.covec}`);

    await input(page).fill('Kokeile #testi');
    const ambiguous = chip(chips(page), 'project');
    await expect(ambiguous).toHaveAttribute('data-state', 'ambiguous');
    await expect(ambiguous.getByTestId('capture-choice')).toHaveText(['Testi A', 'Testi B']);
    await input(page).press('Enter');
    await expect(page.getByTestId('capture-problem')).toHaveText(en['capture.problem.ambiguous']);
    await expect(input(page)).toHaveValue('Kokeile #testi');
    expect(await tasksIn(instance, s.w, a)).toEqual([]);
    expect(await tasksIn(instance, s.w, b)).toEqual([]);

    await ambiguous.getByTestId('capture-choice').filter({ hasText: 'Testi B' }).click();
    await expect(chip(chips(page), 'project')).toHaveText('# Testi B');
    await input(page).press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText('Saved: Kokeile → Testi B');
    expect((await tasksIn(instance, s.w, b)).map((t) => t.title)).toEqual(['Kokeile']);
    expect(await tasksIn(instance, s.w, a)).toEqual([]);
  });
});

test.describe('C4: multi-line paste', () => {
  test('ten pasted lines become ten tasks after one confirmation, each line parsed for tokens', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance);
    const lines = Array.from({ length: 10 }, (_, i) => (i === 0 ? 'Rivi 1 #covec !1' : i === 1 ? 'Rivi 2 pe' : `Rivi ${i + 1}`));
    const beforeInbox = (await tasksIn(instance, s.w, s.inbox)).length;
    await input(page).focus();
    await input(page).evaluate((el, text) => {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, `${lines.join('\r\n')}\r\n\r\n`);
    const dialog = page.getByTestId('paste-dialog');
    await expect(dialog.getByRole('heading')).toHaveText('One task per line (10 lines)');
    await expect(dialog.getByTestId('paste-line')).toHaveCount(10);
    await expect(dialog.getByTestId('paste-line').nth(0).getByTestId('capture-chip-container')).toHaveText(`In: ${SEED_ITEMS.covec}`);
    await expect(dialog.getByTestId('paste-line').nth(1).getByTestId('capture-chip')).toHaveText('Due 16 Jan 2026');
    await expect(dialog.getByTestId('paste-create')).toBeFocused();
    expect((await tasksIn(instance, s.w, s.inbox)).length).toBe(beforeInbox);
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('capture-status')).toHaveText('Saved 10 tasks.');
    const inbox = await tasksIn(instance, s.w, s.inbox);
    expect(inbox.slice(-9).map((t) => t.title)).toEqual(lines.slice(1).map((l) => l.replace(' pe', '')));
    expect(inbox.find((t) => t.title === 'Rivi 2')?.dueDate).toBe('2026-01-16');
    expect((await tasksIn(instance, s.w, s.covec)).find((t) => t.title === 'Rivi 1')?.priority).toBe(1);
  });
});

test.describe('C5: the command palette', () => {
  test('Ctrl+K opens it; typing a project name and Enter opens that project; a task opens in the editor', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance);
    await page.keyboard.press('Control+k');
    const palette = page.getByTestId('palette');
    await expect(palette).toBeVisible();
    await expect(page.getByTestId('palette-input')).toBeFocused();
    await page.keyboard.type(SEED_ITEMS.covec);
    await expect(palette.getByTestId('palette-option').first()).toHaveAttribute('data-kind', 'project');
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/projects/${s.covec}$`));

    await page.keyboard.press('Control+k');
    await page.keyboard.type(SEED_TASKS.trial);
    await expect(palette.getByTestId('palette-option').first()).toHaveAttribute('data-kind', 'task');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('task-editor')).toBeVisible();
    await expect(page.getByTestId('task-editor').getByTestId('task-title')).toHaveValue(SEED_TASKS.trial);
    // T-053: the editor is a modal dialog; the palette opens once it is closed.
    await closeEditor(page);

    await page.keyboard.press('Control+k');
    await page.keyboard.type(SEED_PEOPLE.supplierContact.slice(0, 5));
    await expect(palette.getByTestId('palette-option').first()).toHaveAttribute('data-kind', 'person');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/people\//);
  });

  test('a palette opened again before the close event of the last one arrives stays open (CI run 43636866463)', async ({ page, instance }) => {
    const s = await seeded(instance);
    // The slow runner: the `close` event of the first palette comes after the second one is open.
    const late = await lateCloseEvents(page, 800);
    await openApp(page, instance);
    await page.keyboard.press('Control+k');
    const palette = page.getByTestId('palette');
    await page.keyboard.type(SEED_ITEMS.covec);
    await expect(palette.getByTestId('palette-option').first()).toHaveAttribute('data-kind', 'project');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/projects/${s.covec}$`));

    await page.keyboard.press('Control+k');
    await page.keyboard.type(SEED_TASKS.trial);
    await expect.poll(late.delivered).toBe(1);
    await expect(palette).toBeVisible();
    await expect(page.getByTestId('palette-input')).toHaveValue(SEED_TASKS.trial);
    await expect(palette.getByTestId('palette-option').first()).toHaveAttribute('data-kind', 'task');

    // `Esc`, then `Ctrl+K` before the close event of `Esc` arrives: the palette opens again, empty, and stays open.
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await page.keyboard.press('Control+k');
    await expect(palette).toBeVisible();
    await expect(page.getByTestId('palette-input')).toHaveValue('');
    expect(await late.delivered()).toBe(1);
    await expect.poll(late.delivered).toBe(2);
    await page.keyboard.type(SEED_ITEMS.covec);
    await expect(palette).toBeVisible();
    await expect(page.getByTestId('palette-input')).toHaveValue(SEED_ITEMS.covec);
  });

  test('a line with tokens is a capture from the palette; "switch:" changes the workspace, where +site is plain text', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Palettitehtävä #covec');
    const palette = page.getByTestId('palette');
    await expect(palette.getByTestId('palette-option').first()).toHaveAttribute('data-kind', 'capture');
    await expect(palette.getByTestId('palette-chips').getByTestId('capture-chip')).toHaveText(`# ${SEED_ITEMS.covec}`);
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    await expect(page.getByTestId('capture-status')).toHaveText(`Saved: Palettitehtävä → ${SEED_ITEMS.covec}`);
    expect((await tasksIn(instance, s.w, s.covec)).map((t) => t.title)).toContain('Palettitehtävä');

    await page.keyboard.press('Control+k');
    await page.keyboard.type('switch:');
    await expect(palette.getByTestId('palette-option')).toHaveCount(1);
    await expect(palette.getByTestId('palette-option')).toHaveAttribute('data-kind', 'workspace');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('workspace-header-name')).not.toHaveText(WORKSPACE_NAMES[0] ?? '');
    // The workspace has no optional feature: `+site` is not a token there (spec § 3.1).
    await input(page).fill('Mittaus +kj');
    await expect(chips(page).getByTestId('capture-chip')).toHaveCount(0);
  });
});

test('§ 3.1: a capture prefix sends one capture to its workspace without switching', async ({ page, instance }) => {
  const s = await seeded(instance);
  const current = WorkspaceResponse.parse(await (await instance.api(`/api/w/${s.other}/settings`)).json()).workspace;
  const patched = await instance.api(`/api/w/${s.other}/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedVersion: current.settings?.version, capturePrefix: 'tn:' }),
  });
  expect(patched.status).toBe(200);
  const otherInbox = TreeResponse.parse(await (await instance.api(`/api/w/${s.other}/tree`)).json()).inbox.id;
  await openApp(page, instance);
  await input(page).fill('tn: Lasku asiakkaalle huomenna');
  await expect(chips(page).getByTestId('capture-chip-workspace')).toHaveText(`To workspace: ${current.settings?.name}`);
  await expect(chip(chips(page), 'date')).toHaveText('Due 16 Jan 2026');
  await input(page).press('Enter');
  await expect(page.getByTestId('capture-status')).toHaveText(`Saved: Lasku asiakkaalle → ${en['nav.inbox']}`);
  await expect(page.getByTestId('workspace-header-name')).toHaveText(WORKSPACE_NAMES[0] ?? '');
  expect((await tasksIn(instance, s.other, otherInbox)).find((t) => t.title === 'Lasku asiakkaalle')?.dueDate).toBe('2026-01-16');
  expect((await tasksIn(instance, s.w, s.inbox)).map((t) => t.title)).not.toContain('Lasku asiakkaalle');
});

test('§ 6.2, § 12.5 "Languages": Finnish and English date words under either UI language', async ({ page, instance }) => {
  await openApp(page, instance);
  await setLanguage(page, 'fi');
  await input(page).fill('Raportti fri');
  await expect(chip(chips(page), 'date')).toHaveText(fi['capture.chip.due'].replace('{date}', '16.1.2026'));
  await input(page).fill('Raportti ens viikolla');
  await expect(chip(chips(page), 'date')).toHaveText(fi['capture.chip.due'].replace('{date}', '19.1.2026'));
  await setLanguage(page, 'en');
  await input(page).fill('Report pe');
  await expect(chip(chips(page), 'date')).toHaveText('Due 16 Jan 2026');
  await input(page).fill('Report vko 9');
  await expect(chip(chips(page), 'date')).toHaveText('Due 23 Feb 2026');
});

test.describe('O3: a new project gets a suggested capture code', () => {
  test.use({ expectedConsoleErrors: /status of 409/ });

  test('the code follows the name until edited; a taken code is refused with its message', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance);
    await page.getByTestId('tree-new').click();
    const form = page.getByTestId('create-dialog');
    await form.getByTestId('create-name').fill('Koivujärvi mittaus');
    await expect(form.getByTestId('create-capture-code')).toHaveValue('koivujär');
    await form.getByTestId('create-capture-code').fill('covec');
    await form.getByTestId('create-submit').click();
    await expect(form.getByTestId('create-error')).toHaveText(en['project.error.captureCodeTaken']);
    await form.getByTestId('create-capture-code').fill('kj');
    await form.getByTestId('create-submit').click();
    await expect(page).toHaveURL(/\/projects\//);
    const tree = TreeResponse.parse(await (await instance.api(`/api/w/${s.w}/tree`)).json());
    expect(tree.items.find((i) => i.name === 'Koivujärvi mittaus')?.captureCode).toBe('kj');
    await input(page).fill('Mittari #kj');
    await expect(chip(chips(page), 'project')).toHaveText('# Koivujärvi mittaus');
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} colour scheme`, () => {
  test.use({ colorScheme: scheme });

  test(`§ 12.5 "Themes": chips, suggestions, the paste dialog and the palette in ${scheme}: contrast at least 4.5:1, only token colours`, async ({ page, instance }) => {
    const s = await seeded(instance);
    await createProject(instance, s.w, 'Testi A');
    await createProject(instance, s.w, 'Testi B');
    await openApp(page, instance);
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await input(page).fill('Kokeile #testi #xyz !1 !2 %kiire >mat pe');
    await expect(chips(page).getByTestId('capture-chip')).toHaveCount(7);
    await expect(page.getByTestId('capture-suggestions')).toBeHidden();
    await input(page).fill('Kokeile #testi #xyz !1 !2 %kiire pe >mat');
    await expect(page.getByTestId('capture-suggestion').first()).toBeVisible();
    const line = await audit(page);
    expect(line.lowContrast, 'capture line: low contrast').toEqual([]);
    expect(line.hardCoded, 'capture line: colours outside the tokens').toEqual([]);

    await input(page).fill('');
    await input(page).evaluate((el) => {
      const data = new DataTransfer();
      data.setData('text/plain', 'Yksi #testi\nKaksi !1 pe');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(page.getByTestId('paste-dialog')).toBeVisible();
    await expect(page.getByTestId('paste-create')).toBeDisabled();
    const paste = await audit(page);
    expect(paste.lowContrast, 'paste dialog: low contrast').toEqual([]);
    expect(paste.hardCoded, 'paste dialog: colours outside the tokens').toEqual([]);
    await page.getByTestId('paste-cancel').click();

    await page.keyboard.press('Control+k');
    await page.keyboard.type('Covec #covec');
    await expect(page.getByTestId('palette-option').first()).toBeVisible();
    const palette = await audit(page);
    expect(palette.lowContrast, 'palette: low contrast').toEqual([]);
    expect(palette.hardCoded, 'palette: colours outside the tokens').toEqual([]);
  });
  });
}
