// The editor, notes, the log and the journal in the client (task T-015 C2, C3, C4, C6; spec § 9
// "Editor", UC2, UC12, UC14, UC17; § 12.5 "Editor toggle" (Playwright part), "Themes"). Seeded:
// SEED_NOTES of packages/testkit/src/seed.ts.
import type { Page } from '@playwright/test';
import { BacklinksResponse, type Note, NoteListResponse, NoteResponse, PeopleResponse, TaskListResponse, TreeResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, SEED_NOTES, SEED_PEOPLE, SEED_TASKS, TIME_SLACK, WORKSPACE_NAMES } from '@valmu/testkit';
import { longNote } from '../packages/schema/test/markdown-samples.ts';
import { expect, test } from './fixtures.ts';
import { audit, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;
const UNKNOWN = '01KF0E44M0ZZZZZZZZZZZZZZZZ';

/** Opens the app on the seeded workspace with every feature, in English. */
async function openApp(page: Page, instance: IsolatedInstance, path = '/'): Promise<void> {
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
}

interface Seeded {
  w: string;
  inbox: string;
  covec: string;
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces: { id: string; settings: { name: string } | null }[] };
  const w = list.workspaces.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seeded workspace missing');
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  if (!covec) throw new Error('Covec missing');
  return { w, inbox: tree.inbox.id, covec };
}

async function apiNotes(instance: IsolatedInstance, s: Seeded, type?: 'log'): Promise<Note[]> {
  return NoteListResponse.parse(await (await instance.api(`/api/w/${s.w}/notes?containerId=${s.covec}${type ? '&type=log' : ''}`)).json()).notes;
}

async function apiNote(instance: IsolatedInstance, s: Seeded, id: string): Promise<Note> {
  return NoteResponse.parse(await (await instance.api(`/api/w/${s.w}/notes/${id}`)).json()).note;
}

async function noteByTitle(instance: IsolatedInstance, s: Seeded, title: string): Promise<Note> {
  const found = [...(await apiNotes(instance, s)), ...(await apiNotes(instance, s, 'log'))].find((n) => n.title === title);
  if (!found) throw new Error(`no note ${title}`);
  return found;
}

async function createNote(instance: IsolatedInstance, s: Seeded, body: Record<string, unknown>): Promise<Note> {
  const res = await instance.api(`/api/w/${s.w}/notes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status).toBe(201);
  return NoteResponse.parse(await res.json()).note;
}

const rawContent = (page: Page) => page.getByTestId('editor-raw').locator('.cm-content');

test.describe('UC2 C4: the Log tab', () => {
  // A day after the seed's log entries, so the new entry is the newest by its date.
  test.use({ instanceOptions: { clock: '2026-01-16T08:00:00.000Z' } });

  test('a dated log entry with a code block is first in the Log tab of its project', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.covec}`);
    await page.getByTestId('item-tab-log').click();
    const entries = page.getByTestId('log-entry');
    await expect(entries.getByTestId('log-entry-title')).toHaveText([SEED_NOTES.logNewest, SEED_NOTES.logOlder]);
    // The seeded entry shows its code block, highlighted, and its table.
    await expect(entries.first().locator('pre code .hljs-built_in, pre code .hljs-string').first()).toBeVisible();
    await expect(entries.first().locator('table th')).toHaveText(['Akseli', 'Tila']);

    await page.getByTestId('log-new').click();
    const editor = page.getByTestId('log-entry-editor');
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type('Asennettu anturi.');
    await page.keyboard.press('Enter');
    // The typing shortcut of three backticks makes a code block (spec § 9).
    await page.keyboard.type('```bash ');
    await page.keyboard.type('linja --testaa kaikki');
    await expect(editor.locator('pre code')).toHaveText('linja --testaa kaikki');
    await expect
      .poll(async () => (await apiNotes(instance, s, 'log'))[0]?.bodyMd)
      .toBe('Asennettu anturi.\n\n```bash\nlinja --testaa kaikki\n```');
    const created = (await apiNotes(instance, s, 'log'))[0] as Note;
    expect(created).toMatchObject({ type: 'log', date: '2026-01-16' });

    await page.getByTestId('log-entry-edit').first().click();
    await expect(entries.first()).toHaveAttribute('data-note-id', created.id);
    await expect(entries.first().getByTestId('log-entry-date')).toHaveText('16 Jan 2026');
    await expect(entries.first().locator('pre code')).toHaveText('linja --testaa kaikki');
    await page.reload();
    await page.getByTestId('item-tab-log').click();
    await expect(entries.first()).toHaveAttribute('data-note-id', created.id);
  });
});

test.describe('§ 12.5 Editor toggle', () => {
  test('C2: formatted → raw → formatted creates no version and leaves the stored text unchanged; unsupported Markdown is a raw block', async ({
    page,
    instance,
  }) => {
    const s = await seeded(instance);
    const note = await noteByTitle(instance, s, SEED_NOTES.install);
    const writes: string[] = [];
    page.on('request', (r) => {
      if (r.method() !== 'GET' && r.url().includes('/notes')) writes.push(`${r.method()} ${r.url()}`);
    });
    await openApp(page, instance, `/notes/${note.id}`);
    const editor = page.getByTestId('note-editor');
    await expect(editor).toBeVisible();
    // Raw HTML and the footnote are raw blocks; the links are chips with their current titles.
    await expect(editor.getByTestId('editor-raw-block')).toHaveCount(3);
    await expect(editor.getByTestId('editor-raw-block').first()).toContainText('<div>HTML-lohko</div>');
    await expect(editor.getByTestId('editor-link-chip')).toHaveText([SEED_ITEMS.factoryIt, SEED_TASKS.trial]);
    await expect(editor.getByTestId('editor-mention')).toHaveText(`@${SEED_PEOPLE.supplierContact}`);

    // T-062: loading the text into the view is not a step of the undo history; Ctrl+Z at once leaves it as it is.
    await editor.click();
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect(editor.getByTestId('editor-raw-block')).toHaveCount(3);
    // The shortcut of the table, Ctrl+Alt+M, switches to the stored text with line numbers.
    await page.keyboard.press('Control+Alt+KeyM');
    await expect(page.getByTestId('markdown-editor')).toHaveAttribute('data-mode', 'raw');
    await expect(rawContent(page)).toContainText(`[[task:`);
    await expect(rawContent(page)).toContainText('<div>HTML-lohko</div>');
    await expect(page.getByTestId('editor-raw').locator('.cm-lineNumbers')).toBeVisible();
    await expect(page.getByTestId('raw-link')).toHaveCount(3);
    // And the button switches back.
    await page.getByTestId('editor-toggle').click();
    await expect(page.getByTestId('markdown-editor')).toHaveAttribute('data-mode', 'formatted');
    await expect(editor.getByTestId('editor-raw-block')).toHaveCount(3);
    await page.getByTestId('editor-toggle').click();
    await page.getByTestId('editor-toggle').click();
    await page.waitForTimeout(800);
    expect(writes).toEqual([]);
    const after = await apiNote(instance, s, note.id);
    expect([after.version, after.bodyMd]).toEqual([note.version, note.bodyMd]);
  });

  test('§ 9 typing shortcuts convert as you type: ## , - [ ] , 1. , > , **bold**', async ({ page, instance }) => {
    const s = await seeded(instance);
    const note = await createNote(instance, s, { containerId: s.covec, type: 'note', title: 'Pikanäppäimet' });
    await openApp(page, instance, `/notes/${note.id}`);
    const editor = page.getByTestId('note-editor');
    await editor.click();
    // One Enter ends a heading or a paragraph; in a list, a second Enter on the empty item leaves it.
    for (const [line, enters] of [
      ['## Otsikko', 1],
      ['- [ ] tehtävä', 2],
      ['1. yksi', 2],
      ['**lihava** loppu', 1],
    ] as const) {
      await page.keyboard.type(line);
      for (let i = 0; i < enters; i++) await page.keyboard.press('Enter');
    }
    await page.keyboard.type('> lainaus');
    await expect(editor.locator('h2')).toHaveText('Otsikko');
    await expect(editor.locator('ul[data-type="taskList"] li > div')).toHaveText('tehtävä');
    await expect(editor.locator('ol li')).toHaveText('yksi');
    await expect(editor.locator('strong')).toHaveText('lihava');
    await expect(editor.locator('blockquote')).toHaveText('lainaus');
    await expect
      .poll(async () => (await apiNote(instance, s, note.id)).bodyMd)
      .toBe('## Otsikko\n\n- [ ] tehtävä\n\n1. yksi\n\n**lihava** loppu\n\n> lainaus');
  });

  test('a 23 kB note toggles without noticeable delay', async ({ page, instance }) => {
    const s = await seeded(instance);
    const note = await createNote(instance, s, { containerId: s.covec, type: 'reference', title: 'Pitkä', bodyMd: longNote() });
    await openApp(page, instance, `/notes/${note.id}`);
    await expect(page.getByTestId('note-editor')).toBeVisible();
    // T-062: the formatted view is not drawn again as it goes (CI run 50675558164 spent its time there).
    await page.getByTestId('note-editor').evaluate((root) => {
      const counter = window as unknown as { t062Added: number };
      counter.t062Added = 0;
      new MutationObserver((records) => {
        for (const record of records) counter.t062Added += record.addedNodes.length;
      }).observe(root, { childList: true, subtree: true });
    });
    // Spec § 12.5 "Editor toggle": without noticeable delay, 1 500 ms; enforced with slack until performance work (D-097).
    const TOGGLE_TARGET_MS = 1_500;
    for (const mode of ['raw', 'formatted'] as const) {
      const started = Date.now();
      await page.getByTestId('editor-toggle').click();
      await expect(page.getByTestId('markdown-editor')).toHaveAttribute('data-mode', mode);
      await expect(mode === 'raw' ? rawContent(page) : page.getByTestId('note-editor')).toContainText('Osa 1');
      expect(Date.now() - started, `to ${mode}`).toBeLessThan(TOGGLE_TARGET_MS * TIME_SLACK);
    }
    expect(await page.evaluate(() => (window as unknown as { t062Added: number }).t062Added), 'nodes added to the formatted view that went').toBe(0);
    expect((await apiNote(instance, s, note.id)).version).toBe(note.version);
  });

  test('switching keeps the cursor on the same block, both ways', async ({ page, instance }) => {
    const s = await seeded(instance);
    const text = '# Eka\n\nToka kappale\n\n## Kolmas\n\n- neljäs\n- viides\n\nKuudes';
    const note = await createNote(instance, s, { containerId: s.covec, type: 'note', title: 'Kohdistin', bodyMd: text });
    await openApp(page, instance, `/notes/${note.id}`);
    const editor = page.getByTestId('note-editor');
    // Formatted → raw: the cursor in the heading "Kolmas" goes to the start of its line.
    await editor.getByText('Kolmas').click();
    await page.getByTestId('editor-toggle').click();
    await expect(page.getByTestId('markdown-editor')).toHaveAttribute('data-mode', 'raw');
    await page.keyboard.type('X');
    await expect.poll(async () => (await apiNote(instance, s, note.id)).bodyMd).toBe(text.replace('## Kolmas', 'X## Kolmas'));
    // Raw → formatted: the cursor on line 2, "Toka kappale", goes to the start of block 1, its paragraph.
    await rawContent(page).getByText('Toka kappale').click();
    await page.getByTestId('editor-toggle').click();
    await expect(page.getByTestId('markdown-editor')).toHaveAttribute('data-mode', 'formatted');
    await page.keyboard.type('Y');
    await expect.poll(async () => (await apiNote(instance, s, note.id)).bodyMd).toBe(text.replace('## Kolmas', 'X## Kolmas').replace('Toka kappale', 'YToka kappale'));
  });
});

test.describe('§ 9 entity links and the pickers', () => {
  test('the picker in the raw view inserts the stored link form; a hand-typed link with an unknown ID is underlined as an error and saved as plain text, not as a relation', async ({
    page,
    instance,
  }) => {
    const s = await seeded(instance);
    const note = await createNote(instance, s, { containerId: s.covec, type: 'note', title: 'Raaka' });
    await openApp(page, instance, `/notes/${note.id}`);
    await page.getByTestId('editor-toggle').click();
    await rawContent(page).click();
    await page.keyboard.type('Katso [[Covec');
    const picker = page.getByTestId('editor-picker');
    await expect(picker.getByTestId('editor-picker-option')).toHaveText([new RegExp(SEED_ITEMS.covec)]);
    await page.keyboard.press('Enter');
    await expect(picker).toBeHidden();
    await expect(rawContent(page)).toContainText(`Katso [[project:${s.covec}|${SEED_ITEMS.covec}]]`);
    await page.keyboard.type(`ja [[project:${UNKNOWN}|Ei ole]]`);
    await expect(page.getByTestId('raw-link-missing')).toHaveText(`[[project:${UNKNOWN}|Ei ole]]`);
    await expect(page.getByTestId('raw-link')).toHaveCount(1);
    // Saved: the known link as a link, the unknown one as text.
    const expected = `Katso [[project:${s.covec}|${SEED_ITEMS.covec}]] ja \\[[project:${UNKNOWN}|Ei ole]]`;
    await expect.poll(async () => (await apiNote(instance, s, note.id)).bodyMd).toBe(expected);
    await expect(rawContent(page)).toContainText(`ja \\[[project:${UNKNOWN}|Ei ole]]`);
    await expect(page.getByTestId('raw-link-missing')).toHaveCount(0);
    const back = BacklinksResponse.parse(await (await instance.api(`/api/w/${s.w}/backlinks/${s.covec}`)).json()).backlinks;
    expect(back.map((b) => b.id)).toContain(note.id);
    expect(BacklinksResponse.parse(await (await instance.api(`/api/w/${s.w}/backlinks/${UNKNOWN}`)).json()).backlinks).toEqual([]);
  });

  test('C3: the @ picker inserts a mention; renaming a project changes the chip text in every note that links to it, and the stored Markdown keeps the ID', async ({
    page,
    instance,
  }) => {
    const s = await seeded(instance);
    const text = `Katso [[project:${s.covec}|${SEED_ITEMS.covec}]].`;
    const note = await createNote(instance, s, { containerId: s.covec, type: 'note', title: 'Maininta', bodyMd: text });
    const people = PeopleResponse.parse(await (await instance.api(`/api/w/${s.w}/people`)).json()).people;
    const matti = people.find((p) => p.name === SEED_PEOPLE.supplierContact);
    if (!matti) throw new Error('person');
    await openApp(page, instance, `/notes/${note.id}`);
    const editor = page.getByTestId('note-editor');
    await expect(editor.getByTestId('editor-link-chip')).toHaveText(SEED_ITEMS.covec);
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' @Matti');
    await expect(page.getByTestId('editor-picker').getByTestId('editor-picker-option')).toHaveText([new RegExp(SEED_PEOPLE.supplierContact)]);
    await page.keyboard.press('Enter');
    await expect(editor.getByTestId('editor-mention')).toHaveText(`@${SEED_PEOPLE.supplierContact}`);
    await expect.poll(async () => (await apiNote(instance, s, note.id)).bodyMd).toBe(`${text} @[person:${matti.id}|${SEED_PEOPLE.supplierContact}] `);

    // Renamed elsewhere: the chips follow at once (live refresh); the text keeps the ID and its old title.
    const item = (await (await instance.api(`/api/w/${s.w}/items/${s.covec}`)).json()) as { item: { version: number } };
    const renamed = await instance.api(`/api/w/${s.w}/items/${s.covec}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: item.item.version, name: 'Uusi linja åäö' }),
    });
    expect(renamed.status).toBe(200);
    await expect(editor.getByTestId('editor-link-chip')).toHaveText('Uusi linja åäö');
    expect((await apiNote(instance, s, note.id)).bodyMd).toContain(`[[project:${s.covec}|${SEED_ITEMS.covec}]]`);
    // Every note: the seeded log entry that links to the project shows the new name too.
    await page.getByTestId('note-container').click();
    await page.getByTestId('item-tab-log').click();
    const older = page.getByTestId('log-entry').filter({ has: page.getByTestId('log-entry-title').getByText(SEED_NOTES.logOlder) });
    await expect(older.getByTestId('view-link-chip')).toHaveText('Uusi linja åäö');
  });
});

test.describe('UC2, UC14: lines turned into tasks', () => {
  test('C6: a line of a log entry turned into a task links back to its entry', async ({ page, instance }) => {
    const s = await seeded(instance);
    const log = await noteByTitle(instance, s, SEED_NOTES.logOlder);
    await openApp(page, instance, `/notes/${log.id}`);
    const editor = page.getByTestId('note-editor');
    // The cursor on the first line of the entry's paragraph (the second line follows a line break).
    await editor.locator('p').first().click({ position: { x: 4, y: 6 } });
    await page.getByTestId('editor-line-to-task').click();
    await expect(page.getByTestId('editor-notice')).toHaveText('Task created: Anturi X vaihdettava.');
    await expect(editor.getByTestId('editor-link-chip').first()).toHaveText('Anturi X vaihdettava.');
    const tasks = TaskListResponse.parse(await (await instance.api(`/api/w/${s.w}/tasks?containerId=${s.covec}`)).json()).tasks;
    const task = tasks.find((t) => t.title === 'Anturi X vaihdettava.');
    expect(task?.sourceRef).toBe(log.id);
    await expect.poll(async () => (await apiNote(instance, s, log.id)).bodyMd).toContain(`Anturi X vaihdettava. [[task:${task?.id}|Anturi X vaihdettava.]]`);

    // The task links back to its entry.
    await editor.getByTestId('editor-link-chip').first().click();
    const panel = page.getByTestId('task-editor');
    await expect(panel.getByTestId('task-title')).toHaveValue('Anturi X vaihdettava.');
    await expect(panel.getByTestId('task-source-link')).toHaveText(SEED_NOTES.logOlder);
    await page.goto(`/projects/${s.covec}`);
    await page.getByTestId('item-tab-tasks').click();
    await page.getByTestId('task-row-title').getByText('Anturi X vaihdettava.').click();
    await page.getByTestId('task-source-link').click();
    await expect(page).toHaveURL(new RegExp(`/notes/${log.id}$`));
    await expect(page.getByTestId('note-title')).toHaveValue(SEED_NOTES.logOlder);
  });

  test('UC14: g j opens the journal of today; a date shows its diary and the tasks completed on it; a diary line becomes an Inbox task', async ({
    page,
    instance,
  }) => {
    const s = await seeded(instance);
    await openApp(page, instance, '/');
    await page.keyboard.press('g');
    await page.keyboard.press('j');
    await expect(page).toHaveURL(/\/journal$/);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(en['nav.journal']);
    await expect(page.getByTestId('journal-editor')).toBeVisible();

    await page.goto('/journal/2026-01-15');
    await expect(page.getByTestId('journal-date')).toHaveText('Thursday 15 Jan 2026');
    await expect(page.getByTestId('journal-editor').locator('pre code')).toContainText('SELECT 1;');
    await expect(page.getByTestId('journal-completed-task')).toContainText([SEED_TASKS.report]);
    await page.getByTestId('journal-prev').click();
    await expect(page).toHaveURL(/\/journal\/2026-01-14$/);
    await expect(page.getByTestId('journal-editor')).toContainText('Maistelupäivä');

    // A day without a page: the first save creates it.
    await page.goto('/journal/2026-01-13');
    const editor = page.getByTestId('journal-editor');
    await editor.click();
    await page.keyboard.type('Soita hedelmätukkuun');
    await page.getByTestId('editor-line-to-task').click();
    await expect(page.getByTestId('editor-notice')).toHaveText('Task created: Soita hedelmätukkuun');
    const page13 = await (await instance.api(`/api/w/${s.w}/journal/2026-01-13`)).json();
    const inbox = TaskListResponse.parse(await (await instance.api(`/api/w/${s.w}/tasks?containerId=${s.inbox}`)).json()).tasks;
    const task = inbox.find((t) => t.title === 'Soita hedelmätukkuun');
    expect(task?.sourceRef).toBe((page13 as { note: { id: string } }).note.id);
    await expect
      .poll(async () => ((await (await instance.api(`/api/w/${s.w}/journal/2026-01-13`)).json()) as { note: { bodyMd: string } }).note.bodyMd)
      .toBe(`Soita hedelmätukkuun [[task:${task?.id}|Soita hedelmätukkuun]]`);
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`§ 12.5 Themes: the editor in both views, a note with raw blocks, the log and the picker in ${scheme}: contrast at least 4.5:1, only token colours`, async ({
    page,
    instance,
  }) => {
    const s = await seeded(instance);
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, instance, '/journal/2026-01-15');
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await expect(page.getByTestId('journal-editor').locator('pre code')).toContainText('SELECT 1;');
    const check = async (where: string) => {
      await page.mouse.move(0, 0);
      await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
      const result = await audit(page);
      expect(result.lowContrast, `${where}: low contrast`).toEqual([]);
      expect(result.hardCoded, `${where}: colours outside the tokens`).toEqual([]);
    };
    await check('journal, formatted');
    await page.getByTestId('editor-toggle').click();
    await expect(page.getByTestId('raw-link')).toHaveCount(1);
    await rawContent(page).click();
    await check('journal, raw');
    await page.getByTestId('editor-toggle').click();

    const note = await noteByTitle(instance, s, SEED_NOTES.install);
    await page.goto(`/notes/${note.id}`);
    await expect(page.getByTestId('editor-raw-block').first()).toBeVisible();
    await expect(page.getByTestId('editor-link-chip').first()).toHaveAttribute('data-state', 'ok');
    await check('note with raw blocks');
    await page.getByTestId('note-editor').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' [[');
    await expect(page.getByTestId('editor-picker-option').first()).toBeVisible();
    await check('picker');
    await page.keyboard.press('Escape');

    await page.goto(`/projects/${s.covec}`);
    await page.getByTestId('item-tab-log').click();
    await expect(page.getByTestId('log-entry').first().locator('table')).toBeVisible();
    await check('log tab');
    await page.getByTestId('item-tab-notes').click();
    await expect(page.getByTestId('note-row')).toHaveCount(1);
    await check('notes tab');
  });
}

test.describe('UC28 (T-026 O8) and the command palette (T-012): notes', () => {
  test('a note moved to the trash from its page is listed with its type, place and who deleted it, opens read-only, and is restored', async ({ page, instance }) => {
    const s = await seeded(instance);
    const log = await noteByTitle(instance, s, SEED_NOTES.logOlder);
    await openApp(page, instance, `/notes/${log.id}`);
    await page.getByTestId('note-trash').click();
    await page.getByTestId('note-trash-yes').click();
    await expect(page).toHaveURL(new RegExp(`/projects/${s.covec}$`));

    await page.goto('/trash');
    const row = page.getByTestId('trash-row').filter({ has: page.getByTestId('trash-row-title').getByText(SEED_NOTES.logOlder, { exact: true }) });
    await expect(row.getByTestId('trash-row-type')).toHaveText(en['note.type.log']);
    await expect(row.getByTestId('trash-row-origin')).toHaveText(`In ${SEED_ITEMS.covec}`);
    await expect(row.getByTestId('trash-row-deleted')).toContainText(SEED_PEOPLE.me);
    await row.getByTestId('trash-view').click();
    await expect(page).toHaveURL(new RegExp(`/notes/${log.id}$`));
    await expect(page.getByText(en['note.inTrash'])).toBeVisible();
    await expect(page.getByTestId('note-editor')).toHaveAttribute('contenteditable', 'false');

    await page.goto('/trash');
    await row.getByTestId('trash-restore').click();
    await expect(row).toHaveCount(0);
    await expect.poll(async () => (await apiNote(instance, s, log.id)).deletedAt).toBeNull();
  });

  test('Ctrl+K finds a note by its title and opens it', async ({ page, instance }) => {
    const s = await seeded(instance);
    const note = await noteByTitle(instance, s, SEED_NOTES.install);
    await openApp(page, instance);
    await page.keyboard.press('Control+k');
    const palette = page.getByTestId('palette');
    // The whole title: the task `Asennus` starts the same way and tasks rank before notes on an equal match.
    await page.keyboard.type(SEED_NOTES.install);
    await expect(palette.getByTestId('palette-option').first()).toHaveAttribute('data-kind', 'note');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/notes/${note.id}$`));
    await expect(page.getByTestId('note-title')).toHaveValue(SEED_NOTES.install);
  });
});
