// "Create tasks from open action items" on the note and meeting pages (task T-041 C3, and the page side
// of C1, C2; spec UC31, § 6). The API suite covers what the server makes; here: the line shows its
// task's live status, unsaved text is saved first, what is typed while the server works stays, and two
// clicks or two tabs make each task once.
import type { Page } from '@playwright/test';
import { MeetingDetailResponse, MeetingResponse, NoteResponse, type Task, TaskListResponse, TreeResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { lateAnswers, openApp as openShell, setLanguage } from './shell-helpers.ts';

const JSON_HEADERS = { 'content-type': 'application/json' };
const CONVERT = '**/action-items-to-tasks';

async function openApp(page: Page, instance: IsolatedInstance, path: string): Promise<void> {
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
}

async function seeded(instance: IsolatedInstance) {
  const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces: { id: string; settings: { name: string } | null }[] };
  const w = list.workspaces.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  if (!w || !covec) throw new Error('seed items missing');
  const post = async (path: string, body: unknown) =>
    (await instance.api(`/api/w/${w}${path}`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) })).json();
  const patch = async (path: string, body: unknown): Promise<void> => {
    const res = await instance.api(`/api/w/${w}${path}`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(body) });
    expect(res.status).toBe(200);
  };
  return {
    covec,
    inbox: tree.inbox.id,
    note: async (bodyMd: string, type = 'note') => NoteResponse.parse(await post('/notes', { type, title: 'Muistio', containerId: covec, bodyMd })).note.id,
    /** A single meeting without a project, with this text. */
    meeting: async (bodyMd = '') => {
      const { id } = MeetingResponse.parse(await post('/meetings/meetings', { title: 'Palaveri', date: '2026-01-14' })).meeting;
      if (bodyMd !== '') await patch(`/meetings/meetings/${id}`, { expectedVersion: 1, bodyMd });
      return id;
    },
    patchMeeting: async (id: string, bodyMd: string) => {
      const { meeting } = MeetingDetailResponse.parse(await (await instance.api(`/api/w/${w}/meetings/meetings/${id}`)).json());
      await patch(`/meetings/meetings/${id}`, { expectedVersion: meeting.version, bodyMd });
    },
    patchNote: async (id: string, bodyMd: string) => {
      const { note } = NoteResponse.parse(await (await instance.api(`/api/w/${w}/notes/${id}`)).json());
      await patch(`/notes/${id}`, { expectedVersion: note.version, bodyMd });
    },
    body: async (id: string) => NoteResponse.parse(await (await instance.api(`/api/w/${w}/notes/${id}`)).json()).note.bodyMd,
    /** The tasks of a container made from the item `id`. */
    made: async (container: string, id: string): Promise<Task[]> =>
      TaskListResponse.parse(await (await instance.api(`/api/w/${w}/tasks?containerId=${container}`)).json()).tasks.filter((t) => t.sourceRef === id),
    complete: (task: Task | undefined) => patch(`/tasks/${task?.id}`, { expectedVersion: task?.version, status: 'done' }),
  };
}

const link = (task: Task | undefined) => `[[task:${task?.id}|${task?.title}]]`;

test('C3: a line turned into a task shows the live status of the task in the place of its check box, also after it is completed elsewhere', async ({ page, instance }) => {
  const s = await seeded(instance);
  const id = await s.note('- [ ] Tilaa osat\n- [ ] Soita');
  await openApp(page, instance, `/notes/${id}`);
  const lines = page.getByTestId('note-editor').locator('li');
  await expect(lines.nth(0).getByRole('checkbox')).toBeVisible();
  await expect(page.getByTestId('action-item')).toHaveCount(2);
  await page.getByTestId('action-item-to-task').first().click();
  await expect(page.getByTestId('action-items-notice')).toHaveText('Tasks created: 1.');
  await expect(lines.nth(0).getByTestId('editor-task-status')).toHaveText('○');
  await expect(lines.nth(0).getByRole('checkbox')).toBeHidden();
  // The other line is still an open item with its check box.
  await expect(lines.nth(1).getByRole('checkbox')).toBeVisible();
  await expect(lines.nth(1).getByTestId('editor-task-status')).toBeHidden();
  await expect(page.getByTestId('action-item')).toHaveCount(1);
  const [task] = await s.made(s.covec, id);
  expect(await s.body(id)).toBe(`- [ ] Tilaa osat ${link(task)}\n- [ ] Soita`);

  await s.complete(task);
  await expect(lines.nth(0)).toHaveAttribute('data-task-status', 'done');
  await expect(lines.nth(0).getByTestId('editor-task-status')).toHaveText('✓');
  // The chip at the end of the line adds no empty row under it.
  const heights = await lines.evaluateAll((all) => all.map((li) => li.getBoundingClientRect().height));
  expect(heights[0]).toBeLessThan(1.5 * (heights[1] ?? 0));
  // The text is not written for it, and a new visit shows the same.
  expect(await s.body(id)).toBe(`- [ ] Tilaa osat ${link(task)}\n- [ ] Soita`);
  await page.reload();
  await expect(lines.nth(0).getByTestId('editor-task-status')).toHaveText('✓');

  // Undo takes back the tasks and the links of one action.
  await page.getByTestId('action-items-all').click();
  await expect(page.getByTestId('action-items-notice')).toBeFocused();
  await expect.poll(async () => (await s.made(s.covec, id)).length).toBe(2);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await s.made(s.covec, id)).length).toBe(1);
  await expect.poll(() => s.body(id)).toBe(`- [ ] Tilaa osat ${link(task)}\n- [ ] Soita`);
  await expect(page.getByTestId('action-item')).toHaveCount(1);
});

test('the notice takes the focus of the pressed button, also when an animation frame comes before React has drawn it', async ({ page, instance }) => {
  const s = await seeded(instance);
  const id = await s.note('- [ ] Tilaa osat');
  await openApp(page, instance, `/notes/${id}`);
  await expect(page.getByTestId('action-items-all')).toBeVisible();
  // A frame that comes at once: on a slow run the next frame can come before React's own render.
  await page.evaluate(() => {
    window.requestAnimationFrame = (callback) => {
      queueMicrotask(() => callback(performance.now()));
      return 0;
    };
  });
  await page.getByTestId('action-items-all').click();
  await expect(page.getByTestId('action-items-notice')).toHaveText('Tasks created: 1.');
  await expect(page.getByTestId('action-items-notice')).toBeFocused({ timeout: 3000 });
});

test('a log entry shown read-only has the live status on its line too', async ({ page, instance }) => {
  const s = await seeded(instance);
  const id = await s.note('- [ ] Mittaa', 'log');
  await openApp(page, instance, `/notes/${id}`);
  await page.getByTestId('action-items-all').click();
  await expect.poll(async () => (await s.made(s.covec, id)).length).toBe(1);
  await s.complete((await s.made(s.covec, id))[0]);
  await page.goto(`/projects/${s.covec}`);
  await page.getByTestId('item-tab-log').click();
  const entry = page.locator(`[data-testid="log-entry"][data-note-id="${id}"]`);
  await expect(entry.getByTestId('view-task-status')).toHaveText('✓');
  await expect(entry.getByRole('checkbox')).toHaveCount(0);
});

for (const view of ['formatted', 'raw'] as const) {
  test(`${view} view: text typed just before is in the tasks, and text typed while the server works stays where the cursor is`, async ({ page, instance }) => {
    const s = await seeded(instance);
    const id = await s.note('- [ ] Yksi\n- [ ] Kaksi\n- [ ] Kolme');
    const late = await lateAnswers(page, CONVERT, 'POST', 1500);
    await openApp(page, instance, `/notes/${id}`);
    if (view === 'raw') await page.getByTestId('editor-toggle').click();
    const editor = page.getByTestId('note-editor');
    await editor.getByText('Kaksi', { exact: view === 'formatted' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' osaa');
    // At once: the autosave has not run yet.
    await page.getByTestId('action-items-all').click();
    await expect.poll(async () => (await s.made(s.covec, id)).map((t) => t.title)).toEqual(['Yksi', 'Kaksi osaa', 'Kolme']);
    expect(late.answered()).toBe(0);
    await editor.getByText('Kaksi osaa', { exact: view === 'formatted' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' heti');
    expect(late.answered()).toBe(0);
    await expect.poll(() => late.answered()).toBe(1);
    await expect(page.getByTestId('action-items-notice')).toHaveText('Tasks created: 3.');
    // The cursor is still on the second line.
    await page.keyboard.type('!');
    const [a, b, c] = await s.made(s.covec, id);
    const ends = view === 'raw' ? `- [ ] Kaksi osaa heti! ${link(b)}` : `- [ ] Kaksi osaa heti ${link(b)}!`;
    await expect.poll(() => s.body(id)).toBe(`- [ ] Yksi ${link(a)}\n${ends}\n- [ ] Kolme ${link(c)}`);
    await expect(page.getByTestId('note-conflict')).toBeHidden();
  });
}

test('two clicks make one task, and a second tab that still shows the line open makes none', async ({ page, instance, context }) => {
  const s = await seeded(instance);
  const id = await s.note('- [ ] Kerran');
  const other = await context.newPage();
  await openApp(page, instance, `/notes/${id}`);
  await openShell(other, instance, `/notes/${id}`);
  await expect(other.getByTestId('action-item')).toHaveCount(1);
  // The other tab learns of the change late: its next reads of the note are held.
  await other.route(`**/notes/${id}`, async (route) => {
    await new Promise((r) => setTimeout(r, 2000));
    await route.fallback();
  });
  await page.getByTestId('action-item-to-task').dblclick();
  await expect.poll(async () => (await s.made(s.covec, id)).length).toBe(1);
  await expect(other.getByTestId('action-item')).toHaveCount(1);
  const refused = other.waitForResponse(CONVERT);
  await other.getByTestId('action-items-all').click();
  expect((await refused).status()).toBe(409);
  // It then shows the current text, with the line linked.
  await expect(other.getByTestId('action-item')).toHaveCount(0);
  await expect(other.getByTestId('editor-task-status')).toHaveText('○');
  await expect(page.getByTestId('action-item')).toHaveCount(0);
  const made = await s.made(s.covec, id);
  expect(made).toHaveLength(1);
  expect(await s.body(id)).toBe(`- [ ] Kerran ${link(made[0])}`);
});

test('a meeting: one item asks for the owner, "Line to task" on an item takes the same way, all at once asks nothing', async ({ page, instance }) => {
  const s = await seeded(instance);
  const id = await s.meeting();
  await openApp(page, instance, `/meetings/${id}`);
  await page.getByTestId('meeting-editor').click();
  await page.keyboard.type('- [ ] Eka');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Toka');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Kolmas');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Neljäs');
  // The toolbar button, on the line at the cursor, goes to the server with its line.
  const sent = page.waitForRequest(CONVERT);
  await page.getByTestId('editor-line-to-task').click();
  await expect(page.getByTestId('action-item-title')).toHaveText('Neljäs');
  await page.getByTestId('action-item-create').click();
  expect((await sent).postDataJSON()).toMatchObject({ entity: 'meeting', id, line: 3 });
  await expect(page.getByTestId('editor-notice')).toHaveText('Task created: Neljäs');
  // The list: cancelled, nothing is made; then with an owner.
  await page.getByTestId('action-item-to-task').first().click();
  await page.getByTestId('action-item-cancel').click();
  await expect(page.getByTestId('action-item')).toHaveCount(3);
  await page.getByTestId('action-item-to-task').first().click();
  await expect(page.getByTestId('action-item-title')).toHaveText('Eka');
  await page.getByTestId('action-item-create').click();
  await expect(page.getByTestId('action-item')).toHaveCount(2);
  await page.getByTestId('action-items-all').click();
  await expect(page.getByTestId('action-items-notice')).toHaveText('Tasks created: 2.');
  await expect(page.getByTestId('meeting-editor').getByTestId('editor-link-chip')).toHaveCount(4);
  expect((await s.made(s.inbox, id)).map((t) => t.title)).toEqual(['Neljäs', 'Eka', 'Toka', 'Kolmas']);
});

test('a line that changed while the owner was asked is not turned into a task', async ({ page, instance }) => {
  const s = await seeded(instance);
  const id = await s.meeting('- [ ] Vanha');
  await openApp(page, instance, `/meetings/${id}`);
  await page.getByTestId('action-item-to-task').click();
  await expect(page.getByTestId('action-item-title')).toHaveText('Vanha');
  await s.patchMeeting(id, '- [ ] Uusi');
  await expect(page.getByTestId('meeting-editor')).toContainText('Uusi');
  await page.getByTestId('action-item-create').click();
  await expect(page.getByTestId('action-items-notice')).toHaveText('The line has changed. Choose it again.');
  expect(await s.made(s.inbox, id)).toEqual([]);
});

test('what another tab saves while the answer is on its way is shown after it', async ({ page, instance }) => {
  const s = await seeded(instance);
  const id = await s.note('- [ ] Yksi');
  const late = await lateAnswers(page, CONVERT, 'POST', 2500);
  await openApp(page, instance, `/notes/${id}`);
  await page.getByTestId('action-items-all').click();
  await expect.poll(async () => (await s.made(s.covec, id)).length).toBe(1);
  await s.patchNote(id, `${await s.body(id)}\nMuualta`);
  expect(late.answered()).toBe(0);
  await expect(page.getByTestId('action-items-notice')).toHaveText('Tasks created: 1.');
  await expect(page.getByTestId('note-editor')).toContainText('Muualta');
});

test.describe('while the text cannot be saved', () => {
  test.use({ expectedConsoleErrors: /Failed to load resource: the server responded with a status of 500/ });
  test('no task is made from the older stored text', async ({ page, instance }) => {
    const s = await seeded(instance);
    const id = await s.note('- [ ] Yksi');
    await openApp(page, instance, `/notes/${id}`);
    await page.route(`**/notes/${id}`, (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 500, json: { error: 'internal', message: 'x' } }) : route.fallback()));
    await page.getByTestId('note-editor').getByText('Yksi', { exact: true }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' lisää');
    await page.getByTestId('action-items-all').click();
    await expect(page.getByTestId('action-items-notice')).toHaveText('The text is not saved, so no tasks were created. Save the text first.');
    await expect(page.getByTestId('note-editor')).toContainText('Yksi lisää');
    expect(await s.made(s.covec, id)).toEqual([]);
  });
});
