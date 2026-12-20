// The History panel and undo in the client (task T-027 C1, C2, C5; spec UC23, § 6.1 `Ctrl+Z` /
// `Ctrl+Shift+Z`, § 12.5 "Version history" (Playwright part), "Languages": history summaries change
// language with the viewer). Seeded: packages/testkit/src/seed.ts.
import type { Page } from '@playwright/test';
import { type Note, NoteListResponse, SeriesListResponse, type Task, TaskListResponse, TaskResponse, TreeResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, SEED_MEETINGS, SEED_NOTES, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const { fi, en } = MESSAGES;

async function openApp(page: Page, instance: IsolatedInstance, path: string, language: 'fi' | 'en' = 'en'): Promise<void> {
  await openShell(page, instance, path);
  await setLanguage(page, language);
  await expect(page.locator('html')).toHaveAttribute('lang', language);
}

interface Seeded {
  w: string;
  covec: string;
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces: { id: string; settings: { name: string } | null }[] };
  const w = list.workspaces.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seeded workspace missing');
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  if (!covec) throw new Error('Covec missing');
  return { w, covec };
}

async function covecTask(instance: IsolatedInstance, s: Seeded, title: string): Promise<Task> {
  const tasks = TaskListResponse.parse(await (await instance.api(`/api/w/${s.w}/tasks?containerId=${s.covec}`)).json()).tasks;
  const found = tasks.find((t) => t.title === title);
  if (!found) throw new Error(`no task ${title}`);
  return found;
}

async function covecNote(instance: IsolatedInstance, s: Seeded, title: string): Promise<Note> {
  const all = await Promise.all(
    ['', '&type=log'].map(async (q) => NoteListResponse.parse(await (await instance.api(`/api/w/${s.w}/notes?containerId=${s.covec}${q}`)).json()).notes),
  );
  const found = all.flat().find((n) => n.title === title);
  if (!found) throw new Error(`no note ${title}`);
  return found;
}

async function patchTask(instance: IsolatedInstance, s: Seeded, task: Task, patch: Record<string, unknown>): Promise<Task> {
  const res = await instance.api(`/api/w/${s.w}/tasks/${task.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedVersion: task.version, ...patch }),
  });
  expect(res.status).toBe(200);
  return TaskResponse.parse(await res.json()).task;
}

/** Opens a task of the project page in the editor dialog. */
async function openTask(page: Page, title: string): Promise<void> {
  await page.getByTestId('item-tab-tasks').click();
  await page.getByTestId('task-row').filter({ hasText: title }).getByTestId('task-row-title').first().click();
  await expect(page.getByTestId('task-edit-form')).toBeVisible();
}

async function openHistory(page: Page): Promise<void> {
  const panel = page.getByTestId('history-panel');
  await panel.getByTestId('history-toggle').click();
  await expect(panel.getByTestId('history-version').first()).toBeVisible();
}

const versions = (page: Page) => page.getByTestId('history-panel').getByTestId('history-version');

test.describe('UC23 the History panel', () => {
  test('C2: the panel opens on a task, a note, a log entry, a project and a meeting and lists the versions newest first', async ({ page, instance }) => {
    const s = await seeded(instance);
    const install = await covecTask(instance, s, SEED_TASKS.install);
    const note = await covecNote(instance, s, SEED_NOTES.install);
    const log = await covecNote(instance, s, SEED_NOTES.logNewest);
    const series = SeriesListResponse.parse(await (await instance.api(`/api/w/${s.w}/meetings/series`)).json()).series;
    const meetingId = series.find((x) => x.name === SEED_MEETINGS.series)?.latestMeeting?.id;
    if (!meetingId) throw new Error('no seeded meeting');

    // The project page, then the task editor dialog over the same page.
    await openApp(page, instance, `/projects/${s.covec}`);
    await expect(page.getByTestId('history-panel')).toHaveAttribute('data-entity', 'container');
    await openHistory(page);
    await expect(versions(page).last()).toHaveAttribute('data-version-no', '1');
    await expect(versions(page).last().getByTestId('history-summary')).toHaveText(en['history.summary.create']);

    await openTask(page, SEED_TASKS.install);
    const editorPanel = page.getByTestId('editor-dialog').getByTestId('history-panel');
    await expect(editorPanel).toHaveAttribute('data-item-id', install.id);
    await editorPanel.getByTestId('history-toggle').click();
    // "Created in the Inbox and moved here": a create and at least the move.
    const taskVersions = editorPanel.getByTestId('history-version');
    await expect(taskVersions.first()).toBeVisible();
    expect(await taskVersions.count()).toBeGreaterThanOrEqual(2);
    const numbers = await taskVersions.evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-version-no'))));
    expect(numbers).toEqual([...numbers].sort((a, b) => b - a));

    for (const [path, entity] of [
      [`/notes/${note.id}`, 'note'],
      [`/notes/${log.id}`, 'note'],
      [`/meetings/${meetingId}`, 'meeting'],
    ] as const) {
      await page.goto(path);
      const panel = page.getByTestId('history-panel');
      await expect(panel).toHaveAttribute('data-entity', entity);
      await openHistory(page);
      await expect(versions(page).last()).toHaveAttribute('data-version-no', '1');
    }
    // The seeded note was edited once: two versions.
    await page.goto(`/notes/${note.id}`);
    await openHistory(page);
    await expect(versions(page)).toHaveCount(2);
  });

  test('C1: the summary of a stored version changes language with the UI', async ({ page, instance }) => {
    const s = await seeded(instance);
    const task = await covecTask(instance, s, SEED_TASKS.waiting);
    await patchTask(instance, s, task, { title: 'Odottaa hyväksyntää – päivitetty', dueDate: '2026-02-02' });
    await openApp(page, instance, `/projects/${s.covec}`, 'fi');
    await openTask(page, 'päivitetty');
    const panel = page.getByTestId('editor-dialog').getByTestId('history-panel');
    await panel.getByTestId('history-toggle').click();
    const newest = panel.getByTestId('history-version').first().getByTestId('history-summary');
    const fiText = fi['history.summary.changed'].replace('{fields}', `${fi['history.field.title'].toLowerCase()}, ${fi['history.field.dueDate'].toLowerCase()}`);
    const enText = en['history.summary.changed'].replace('{fields}', `${en['history.field.title'].toLowerCase()}, ${en['history.field.dueDate'].toLowerCase()}`);
    await expect(newest).toHaveText(fiText);
    // T-053: the editor is a modal dialog, so the language is switched with it closed, and it opens again.
    const switchTo = async (language: 'en' | 'fi') => {
      await page.getByTestId('task-editor-close').click();
      await setLanguage(page, language);
      await openTask(page, 'päivitetty');
      await panel.getByTestId('history-toggle').click();
    };
    await switchTo('en');
    await expect(newest).toHaveText(enText);
    await expect(panel.getByTestId('history-toggle')).toHaveText(new RegExp(en['history.title']));
    await switchTo('fi');
    await expect(newest).toHaveText(fiText);
  });

  test('a version shows its text diff inline and side by side and its fields as old → new; restoring it adds a version', async ({ page, instance }) => {
    const s = await seeded(instance);
    const task = await covecTask(instance, s, SEED_TASKS.waiting);
    const first = await patchTask(instance, s, task, { bodyMd: 'Kompressori käy\n| a | b |\n|---|---|\n| 1 | 2 |' });
    await patchTask(instance, s, first, { bodyMd: 'Kompressori pysähtyi\n| a | b |\n|---|---|\n| 1 | 3 |', priority: 1 });
    await openApp(page, instance, `/projects/${s.covec}`);
    await openTask(page, SEED_TASKS.waiting);
    const panel = page.getByTestId('editor-dialog').getByTestId('history-panel');
    await panel.getByTestId('history-toggle').click();
    const detail = panel.getByTestId('history-detail');
    const newest = await versions(page).first().getAttribute('data-version-no');
    await expect(detail).toHaveAttribute('data-version-no', newest ?? '');
    const diff = detail.getByTestId('history-diff');
    await expect(diff).toHaveAttribute('data-mode', 'inline');
    await expect(diff.locator('del')).toHaveText(['käy', '2']);
    await expect(diff.locator('ins')).toHaveText(['pysähtyi', '3']);
    await expect(detail.getByTestId('history-field').filter({ hasText: en['history.field.priority'] })).toContainText('P2');
    await expect(detail.getByTestId('history-field').filter({ hasText: en['history.field.priority'] })).toContainText('P1');
    await detail.getByTestId('history-mode-side').check();
    await expect(diff).toHaveAttribute('data-mode', 'side');
    await expect(diff.getByTestId('history-diff-line')).toHaveCount(8);
    const before = await versionCount(panel);
    await panel.getByTestId('history-version').nth(1).click();
    await detail.getByTestId('history-restore').click();
    await expect(panel.getByTestId('history-message')).toHaveText(en['history.restore.done'].replace('{n}', String(before - 1)));
    await expect(panel.getByTestId('history-version')).toHaveCount(before + 1);
    await expect(panel.getByTestId('history-version').first().getByTestId('history-summary')).toHaveText(en['history.summary.revert'].replace('{n}', String(before - 1)));
    await expect(page.getByTestId('task-priority-2')).toHaveAttribute('aria-pressed', 'true');
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} colour scheme`, () => {
    test.use({ colorScheme: scheme });

    test(`§ 6.2: the diff of the History panel uses only theme tokens, contrast 4.5:1 (${scheme})`, async ({ page, instance }) => {
      const s = await seeded(instance);
      const task = await covecTask(instance, s, SEED_TASKS.waiting);
      await patchTask(instance, s, task, { bodyMd: 'Kompressori pysähtyi', priority: 1 });
      await openApp(page, instance, `/projects/${s.covec}`);
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
      await openTask(page, SEED_TASKS.waiting);
      const panel = page.getByTestId('editor-dialog').getByTestId('history-panel');
      await panel.getByTestId('history-toggle').click();
      for (const mode of ['inline', 'side'] as const) {
        await panel.getByTestId(`history-mode-${mode}`).check();
        await expect(panel.getByTestId('history-diff')).toHaveAttribute('data-mode', mode);
        await expect(panel.getByTestId('history-diff').locator('ins')).toHaveText(['Kompressori pysähtyi']);
        await expect
          .poll(async () => {
            const result = await audit(page);
            return { lowContrast: result.lowContrast, hardCoded: result.hardCoded };
          })
          .toEqual({ lowContrast: [], hardCoded: [] });
      }
    });
  });
}

async function versionCount(panel: ReturnType<Page['getByTestId']>): Promise<number> {
  await expect(panel.getByTestId('history-version').first()).toBeVisible();
  return panel.getByTestId('history-version').count();
}

test.describe('§ 6.1 undo and redo of the last action in the tab', () => {
  test('C5: Ctrl+Z undoes the last change made in the tab, Ctrl+Shift+Z redoes it; inside a text field the keys stay with the field', async ({ page, instance }) => {
    const s = await seeded(instance);
    const task = await covecTask(instance, s, SEED_TASKS.waiting);
    const read = async () => TaskResponse.parse(await (await instance.api(`/api/w/${s.w}/tasks/${task.id}`)).json()).task;
    expect(task.priority).toBe(2);
    await openApp(page, instance, `/projects/${s.covec}`);
    await openTask(page, SEED_TASKS.waiting);
    await page.getByTestId('task-priority-1').click();
    await expect.poll(async () => (await read()).priority).toBe(1);

    // Focus on the pressed button, not in a text field: the tab's undo.
    await page.keyboard.press('Control+z');
    await expect(page.getByTestId('undo-status')).toHaveText(en['history.undo.done']);
    await expect.poll(async () => (await read()).priority).toBe(2);
    await expect(page.getByTestId('task-priority-2')).toHaveAttribute('aria-pressed', 'true');

    await page.keyboard.press('Control+Shift+Z');
    await expect(page.getByTestId('undo-status')).toHaveText(en['history.redo.done']);
    await expect.poll(async () => (await read()).priority).toBe(1);
    await expect(page.getByTestId('task-priority-1')).toHaveAttribute('aria-pressed', 'true');

    // In the title field Ctrl+Z is the field's own undo: the tab's undo does not run.
    const title = page.getByTestId('task-title');
    await title.click();
    await title.press('End');
    await title.pressSequentially('!');
    await expect.poll(async () => (await read()).title).toBe(`${SEED_TASKS.waiting}!`);
    await title.press('Control+z');
    await expect(title).toHaveValue(SEED_TASKS.waiting);
    await expect.poll(async () => (await read()).title).toBe(SEED_TASKS.waiting);
    expect((await read()).priority).toBe(1);
  });

  test.describe('a refused undo', () => {
    // The refused undo answers 409, which the browser logs as a failed resource.
    test.use({ expectedConsoleErrors: /status of 409 \(Conflict\)/ });

    test('an undo of a change made since in another place is refused and changes nothing', async ({ page, instance }) => {
      const s = await seeded(instance);
      const task = await covecTask(instance, s, SEED_TASKS.waiting);
      await openApp(page, instance, `/projects/${s.covec}`);
      await openTask(page, SEED_TASKS.waiting);
      await page.getByTestId('task-priority-3').click();
      const read = async () => TaskResponse.parse(await (await instance.api(`/api/w/${s.w}/tasks/${task.id}`)).json()).task;
      await expect.poll(async () => (await read()).priority).toBe(3);
      await patchTask(instance, s, await read(), { dueDate: '2026-03-01' });
      await page.getByTestId('task-priority-3').focus();
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('undo-status')).toHaveText(en['history.error.changed']);
      expect(await read()).toMatchObject({ priority: 3, dueDate: '2026-03-01' });
    });
  });
});
