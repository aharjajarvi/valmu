// Attachments in the client (task T-016 C3, C5, the client parts of O2, O3, O4; spec § 9 "Paste
// images → attachment upload", UC2 "pasted screenshots", § 13 "log a commissioning day with
// screenshots"). A paste or a drop is a real DOM event with a `DataTransfer` holding a `File`, sent
// to the editable element of the formatted view (ProseMirror) or of the raw view (CodeMirror).
// Seeded: SEED_ATTACHMENTS of packages/testkit/src/seed.ts.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { MeetingDetailResponse, type Note, NoteListResponse, NoteResponse, SeriesDetailResponse, SeriesListResponse, TaskListResponse, TreeResponse, WorkspaceListResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_ATTACHMENTS, SEED_ITEMS, SEED_MEETINGS, SEED_NOTES, SEED_PDF, SEED_PNG, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;
const PNG = SEED_PNG.toString('base64');

async function openApp(page: Page, instance: IsolatedInstance, urlPath = '/'): Promise<void> {
  await openShell(page, instance, urlPath);
  await setLanguage(page, 'en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
}

interface Seeded {
  w: string;
  covec: string;
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seed: workspace');
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  if (!covec) throw new Error('seed: Covec');
  return { w, covec };
}

async function note(instance: IsolatedInstance, s: Seeded, id: string): Promise<Note> {
  return NoteResponse.parse(await (await instance.api(`/api/w/${s.w}/notes/${id}`)).json()).note;
}

/** A paste of one file into an element, as the browser sends a screenshot from the clipboard. */
async function paste(target: Locator, name: string, type: string, base64: string): Promise<void> {
  await target.evaluate(
    (el, f) => {
      const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], f.name, { type: f.type }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    },
    { name, type, base64 },
  );
}

/** A drop of one file onto the middle of an element. */
async function drop(target: Locator, name: string, type: string, text: string): Promise<void> {
  await target.evaluate(
    (el, f) => {
      const box = el.getBoundingClientRect();
      const data = new DataTransfer();
      data.items.add(new File([f.text], f.name, { type: f.type }));
      el.dispatchEvent(new DragEvent('drop', { dataTransfer: data, clientX: box.left + 10, clientY: box.top + box.height / 2, bubbles: true, cancelable: true }));
    },
    { name, type, text },
  );
}

const ATTACHED = /\]\(attachment:[0-9A-Z]{26}\)/;

test.describe('C3: a pasted image shows in the note after a reload in a new page', () => {
  test('paste a screenshot into a note; the stored text holds its link; a new page shows the picture', async ({ page, context, instance }) => {
    const s = await seeded(instance);
    const res = await instance.api(`/api/w/${s.w}/notes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ containerId: s.covec, type: 'log', title: 'Käyttöönottopäivä', bodyMd: 'HMI kaatui:' }),
    });
    const created = NoteResponse.parse(await res.json()).note;
    await openApp(page, instance, `/notes/${created.id}`);
    const editor = page.getByTestId('note-editor');
    await editor.click();
    await page.keyboard.press('Control+End');
    await paste(editor, 'Kuvakaappaus 2026-01-15 klo 9.12.png', 'image/png', PNG);
    await expect(page.getByTestId('editor-notice')).toHaveText(en['attachment.uploaded'].replace('{count}', '1'));
    const image = editor.getByTestId('editor-attachment-image');
    await expect(image).toHaveAttribute('data-state', 'ok');
    expect(await image.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.src.startsWith('blob:')])).toEqual([1, true]);
    // The autosave stores the link (400 ms after the change).
    await expect.poll(async () => (await note(instance, s, created.id)).bodyMd).toMatch(/^HMI kaatui:!\[Kuvakaappaus 2026-01-15 klo 9\.12\.png\]\(attachment:[0-9A-Z]{26}\) ?$/);

    const fresh = await context.newPage();
    const errors: string[] = [];
    fresh.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await openShell(fresh, instance, `/notes/${created.id}`);
    const again = fresh.getByTestId('note-editor').getByTestId('editor-attachment-image');
    await expect(again).toHaveAttribute('data-state', 'ok');
    expect(await again.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth === 1 && img.naturalHeight === 1)).toBe(true);
    // The image source is a blob: no `attachment:` URL and no token ever reaches an <img>.
    expect(await again.getAttribute('src')).toMatch(/^blob:/);
    expect(await fresh.locator('img[src^="attachment:"], img[src*="/api/"]').count()).toBe(0);
    expect(errors).toEqual([]);
    await fresh.close();
  });
});

test.describe('O2: paste and drop in a log entry, a task body and meeting notes', () => {
  test('a log entry: a dropped file becomes a link and a pasted image a picture; the Log tab shows both, read-only', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.covec}`);
    await page.getByTestId('item-tab-log').click();
    const newest = page.getByTestId('log-entry').filter({ hasText: SEED_NOTES.logNewest });
    await newest.getByTestId('log-entry-edit').click();
    const editor = newest.getByTestId('log-entry-editor');
    await editor.click();
    await page.keyboard.press('Control+End');
    // Dropped onto the heading of the entry (the drop goes where the pointer is).
    await drop(editor.locator('h2').first(), 'Mittaukset 15.1.csv', 'text/csv', 'X;Y\n1;2\n');
    await expect(newest.getByTestId('editor-notice')).toHaveText(en['attachment.uploaded'].replace('{count}', '1'));
    await expect(editor.locator('a[href^="attachment:"]')).toHaveText('Mittaukset 15.1.csv');
    await page.keyboard.press('Control+End');
    await paste(editor, 'image.png', 'image/png', PNG);
    await expect(editor.getByTestId('editor-attachment-image')).toHaveAttribute('data-state', 'ok');
    const id = (await newest.getAttribute('data-note-id')) ?? '';
    await expect.poll(async () => ((await note(instance, s, id)).bodyMd.match(new RegExp(ATTACHED, 'g')) ?? []).length).toBe(2);
    await newest.getByTestId('log-entry-edit').click();
    const body = newest.getByTestId('log-entry-body');
    await expect(body.getByTestId('view-attachment-image')).toHaveAttribute('data-state', 'ok');
    await expect(body.getByTestId('view-attachment-link')).toHaveText('Mittaukset 15.1.csv');
    // A file link downloads the file under its name.
    const download = page.waitForEvent('download');
    await body.getByTestId('view-attachment-link').click();
    expect((await download).suggestedFilename()).toBe('Mittaukset 15.1.csv');
  });

  test('a task body and meeting notes (raw view): each paste is stored as an attachment of that item', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.covec}`);
    await page.getByTestId('item-tab-tasks').click();
    await page.getByTestId('task-row').filter({ has: page.getByTestId('task-row-title').getByText(SEED_TASKS.install, { exact: true }) }).getByTestId('task-row-title').click();
    const taskBody = page.getByTestId('task-body');
    await taskBody.click();
    await page.keyboard.press('Control+End');
    await paste(taskBody, 'kytkentä.png', 'image/png', PNG);
    await expect(taskBody.getByTestId('editor-attachment-image')).toHaveAttribute('data-state', 'ok');
    const install = async () => TaskListResponse.parse(await (await instance.api(`/api/w/${s.w}/tasks?containerId=${s.covec}`)).json()).tasks.find((t) => t.title === SEED_TASKS.install);
    await expect.poll(async () => (await install())?.bodyMd ?? '').toMatch(/!\[kytkentä\.png\]\(attachment:[0-9A-Z]{26}\)/);

    const series = SeriesListResponse.parse(await (await instance.api(`/api/w/${s.w}/meetings/series`)).json()).series.find((x) => x.name === SEED_MEETINGS.series);
    const detail = SeriesDetailResponse.parse(await (await instance.api(`/api/w/${s.w}/meetings/series/${series?.id}`)).json());
    const newest = detail.meetings[0]?.id ?? '';
    await page.goto(`/meetings/${newest}`);
    await page.getByTestId('meeting-notes').getByTestId('editor-toggle').click();
    const raw = page.getByTestId('meeting-notes').getByTestId('editor-raw').locator('.cm-content');
    await raw.click();
    await page.keyboard.press('Control+End');
    await paste(raw, 'taulu.png', 'image/png', PNG);
    await expect(raw).toContainText('![taulu.png](attachment:');
    await expect
      .poll(async () => MeetingDetailResponse.parse(await (await instance.api(`/api/w/${s.w}/meetings/meetings/${newest}`)).json()).meeting.bodyMd)
      .toMatch(/!\[taulu\.png\]\(attachment:[0-9A-Z]{26}\) ?$/);
    // Back in the formatted view the picture shows.
    await page.getByTestId('meeting-notes').getByTestId('editor-toggle').click();
    await expect(page.getByTestId('meeting-editor').getByTestId('editor-attachment-image')).toHaveAttribute('data-state', 'ok');
  });
});

test.describe('C5: the Files tab lists the attachments of the notes, log entries and tasks of the project', () => {
  test('lists the seeded files with their owners; a file added there is listed; one moved to the trash is not', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.covec}`);
    await page.getByTestId('item-tab-files').click();
    const rows = page.getByTestId('file-row');
    const row = (name: string) => rows.filter({ has: page.getByTestId('file-download').getByText(name, { exact: true }) });
    await expect(row(SEED_ATTACHMENTS.screenshot).getByTestId('file-owner')).toHaveText(SEED_NOTES.logNewest);
    await expect(row(SEED_ATTACHMENTS.diagram).getByTestId('file-owner')).toHaveText(SEED_TASKS.install);
    await expect(row(SEED_ATTACHMENTS.csv).getByTestId('file-owner')).toHaveText(en['files.owner.item']);
    await expect(row(SEED_ATTACHMENTS.reference)).toHaveAttribute('data-state', 'missing');
    await expect(row(SEED_ATTACHMENTS.reference).getByTestId('file-meta')).toContainText(`${SEED_ATTACHMENTS.root} / ${SEED_ATTACHMENTS.referencePath}`);
    await expect(row(SEED_ATTACHMENTS.trashed)).toHaveCount(0);
    await expect(rows).toHaveCount(5);

    await page.getByTestId('files-add-input').setInputFiles({ name: 'Pöytäkirja åäö.pdf', mimeType: 'application/pdf', buffer: SEED_PDF });
    await expect(page.getByTestId('files-notice')).toBeVisible();
    await expect(rows.first().getByTestId('file-download')).toHaveText('Pöytäkirja åäö.pdf');
    await expect(rows).toHaveCount(6);
    const download = page.waitForEvent('download');
    await rows.first().getByTestId('file-download').click();
    expect((await download).suggestedFilename()).toBe('Pöytäkirja åäö.pdf');
    await rows.first().getByTestId('file-trash').click();
    await expect(rows).toHaveCount(5);
    await page.goto('/trash');
    await expect(page.getByTestId('trash-row').filter({ hasText: 'Pöytäkirja åäö.pdf' })).toHaveAttribute('data-type', 'attachment');

    // The owner of a file opens: the log entry's page.
    await page.goto(`/projects/${s.covec}`);
    await page.getByTestId('item-tab-files').click();
    await row(SEED_ATTACHMENTS.screenshot).getByTestId('file-owner').click();
    await expect(page).toHaveURL(/\/notes\/[0-9A-Z]{26}$/);
  });

  test('O3: set a file root on this machine, attach a reference, open it with the operating system (the stand-in)', async ({ page, instance }) => {
    const s = await seeded(instance);
    // T2: the root is a folder of the isolated instance's temporary data directory.
    const root = path.join(instance.dataDir, 'OneDrive åäö');
    mkdirSync(path.join(root, 'Projektit'), { recursive: true });
    writeFileSync(path.join(root, 'Projektit', 'Kaavio 1.pdf'), SEED_PDF);
    await openApp(page, instance, `/projects/${s.covec}`);
    await page.getByTestId('item-tab-files').click();
    // T-047: the file roots are in Settings → File folders; the Files tab links there and has no form.
    await expect(page.getByTestId('file-root-form')).toHaveCount(0);
    await page.getByTestId('files-roots-settings').click();
    await expect(page).toHaveURL((url) => url.pathname === '/settings/folders');
    const roots = page.getByTestId('file-roots');
    await expect(roots.getByTestId('file-root').filter({ hasText: SEED_ATTACHMENTS.root })).toHaveAttribute('data-exists', 'false');
    await roots.getByTestId('file-root-name').fill('tyo');
    await roots.getByTestId('file-root-path').fill(root);
    await roots.getByTestId('file-root-save').click();
    await expect(roots.locator('[data-testid="file-root"][data-name="tyo"]')).toHaveAttribute('data-exists', 'true');
    await page.goto(`/projects/${s.covec}/files`);

    await page.getByTestId('files-add-reference').click();
    await page.getByTestId('file-reference-root').selectOption('tyo');
    await page.getByTestId('file-reference-path').fill('Projektit/Kaavio 1.pdf');
    await page.getByTestId('file-reference-save').click();
    const row = page.getByTestId('file-row').filter({ has: page.getByTestId('file-download').getByText('Kaavio 1.pdf', { exact: true }) });
    await expect(row).toHaveAttribute('data-state', 'ok');
    await expect(row).toHaveAttribute('data-storage', 'reference');
    await row.getByTestId('file-open').click();
    await expect.poll(() => instance.log.filter((l) => l.text.includes('"open file"')).length).toBe(1);
    const line = JSON.parse(instance.log.find((l) => l.text.includes('"open file"'))?.text ?? '{}') as Record<string, unknown>;
    expect(line['opener']).toBe('log');
    expect(JSON.stringify(line)).not.toContain('Kaavio');
  });
});

test.describe('a refused upload', () => {
  test.use({ instanceOptions: { env: { VALMU_ATTACHMENT_MAX_BYTES: '50' } }, expectedConsoleErrors: /status of 413/ });

  test('an image over the upload limit is not attached, the editor says why, and the text is unchanged', async ({ page, instance }) => {
    const s = await seeded(instance);
    const notes = NoteListResponse.parse(await (await instance.api(`/api/w/${s.w}/notes?containerId=${s.covec}`)).json()).notes;
    const target = notes.find((n) => n.title === SEED_NOTES.install);
    if (!target) throw new Error('seed: note');
    await openApp(page, instance, `/notes/${target.id}`);
    const editor = page.getByTestId('note-editor');
    await editor.click();
    await paste(editor, 'iso.png', 'image/png', PNG);
    await expect(page.getByTestId('editor-notice')).toHaveText(en['attachment.error.tooLarge']);
    await expect(editor.getByTestId('editor-attachment-image')).toHaveCount(0);
    expect((await note(instance, s, target.id)).bodyMd).toBe(target.bodyMd);
  });
});
