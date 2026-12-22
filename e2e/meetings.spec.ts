// Meetings, meeting series and the agenda backlog end to end (task T-017 C2–C5; spec UC5, UC31
// "Action items to tasks", § 6 Meeting, § 6.1 `g m` and Meeting `d` / `c`, § 12.5 "Feature toggles",
// "Themes", and the MVP acceptance day of spec § 13: "run a … meeting with carried-over topics"). The
// seed (packages/testkit/src/seed.ts, `SEED_MEETINGS`): the series `Tilannekatsaus Kallio` with three
// meetings; its backlog holds a topic carried over in the newest meeting and a queued topic.
import type { Page, Request } from '@playwright/test';
import { MeetingDetailResponse, SeriesDetailResponse, SeriesListResponse, type Task, TaskListResponse, TreeResponse, WorkspaceListResponse, WorkspaceResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, SEED_MEETINGS, SEED_PEOPLE, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

interface Seeded {
  w: string;
  inbox: string;
  covec: string;
  heating: string;
  seriesId: string;
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seed: workspace');
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  const heating = tree.items.find((i) => i.name === SEED_ITEMS.heating)?.id;
  const series = SeriesListResponse.parse(await (await instance.api(`/api/w/${w}/meetings/series`)).json()).series.find((x) => x.name === SEED_MEETINGS.series)?.id;
  if (!covec || !heating || !series) throw new Error('seed');
  return { w, inbox: tree.inbox.id, covec, heating, seriesId: series };
}

const seriesDetail = async (instance: IsolatedInstance, s: Seeded) => SeriesDetailResponse.parse(await (await instance.api(`/api/w/${s.w}/meetings/series/${s.seriesId}`)).json());
const meetingDetail = async (instance: IsolatedInstance, s: Seeded, id: string) =>
  MeetingDetailResponse.parse(await (await instance.api(`/api/w/${s.w}/meetings/meetings/${id}`)).json());
const tasksIn = async (instance: IsolatedInstance, s: Seeded, containerId: string): Promise<Task[]> =>
  TaskListResponse.parse(await (await instance.api(`/api/w/${s.w}/tasks?containerId=${containerId}`)).json()).tasks;

/** The app in English on the workspace with every feature, at the test clock's day. */
async function openApp(page: Page, instance: IsolatedInstance, path = '/'): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-01-15T09:00:00.000Z'));
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
}

/** Presses `key` until the element with `testId` has the focus. */
async function tabTo(page: Page, testId: string, key: 'Tab' | 'Shift+Tab' = 'Tab'): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if ((await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === testId) return;
    await page.keyboard.press(key);
  }
  throw new Error(`${testId} was not reached with ${key}`);
}

const agendaRows = (page: Page) => page.getByTestId('agenda-topic');
const agendaRow = (page: Page, text: string) => agendaRows(page).filter({ has: page.getByTestId('agenda-topic-text').getByText(text, { exact: true }) });

async function setMeetingsFeature(instance: IsolatedInstance, s: Seeded, on: boolean): Promise<void> {
  const current = WorkspaceResponse.parse(await (await instance.api(`/api/w/${s.w}/settings`)).json()).workspace.settings;
  const features = (current?.features ?? []).filter((f) => f !== 'meetings');
  const res = await instance.api(`/api/w/${s.w}/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedVersion: current?.version, features: on ? [...features, 'meetings'] : features }),
  });
  expect(res.status).toBe(200);
}

test.describe('C3 and the MVP acceptance day: a meeting with carried-over topics, run with the keyboard', () => {
  test('g m, the palette to the series, a topic queued, the next meeting; topics ticked with d and c, notes and an action item with its owner, a decision; the carried topics are on the following meeting', async ({
    page,
    instance,
  }) => {
    const s = await seeded(instance);
    await openApp(page, instance);
    // g m: the Meetings screen (spec § 6.1).
    await page.keyboard.press('g');
    await page.keyboard.press('m');
    await expect(page.getByTestId('meetings-screen')).toBeVisible();
    await expect(page.getByTestId('series-link')).toHaveText([SEED_MEETINGS.otherSeries, SEED_MEETINGS.series]);
    // The palette opens the series.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Tilannekatsaus');
    await expect(page.getByTestId('palette-option').first()).toHaveAttribute('data-kind', 'series');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('series-page')).toBeVisible();
    await expect(page.getByTestId('backlog-topic-text')).toHaveText([SEED_MEETINGS.carriedLast, SEED_MEETINGS.queued]);
    await expect(page.getByTestId('backlog-topic').first().getByTestId('backlog-topic-carried')).toHaveText(`→ ${en['agenda.carriedCount'].replace('{count}', '1')}`);

    // Queue a topic, by keyboard.
    await page.getByTestId('series-name').focus();
    await tabTo(page, 'backlog-new-text');
    await page.keyboard.type('Uudet anturit åäö');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('backlog-topic-text')).toHaveText([SEED_MEETINGS.carriedLast, SEED_MEETINGS.queued, 'Uudet anturit åäö']);

    // The next meeting, a week later.
    await page.getByTestId('series-new-meeting-date').fill('2026-01-22');
    await tabTo(page, 'series-new-meeting');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('meeting-page')).toBeVisible();
    const meetingId = (await page.getByTestId('meeting-page').getAttribute('data-meeting-id')) ?? '';
    await expect(page.getByTestId('meeting-title')).toHaveValue(SEED_MEETINGS.series);
    await expect(page.getByTestId('meeting-attendees-person')).toHaveCount(2);
    await expect(agendaRows(page).getByTestId('agenda-topic-text')).toHaveText([SEED_MEETINGS.carriedLast, SEED_MEETINGS.queued, 'Uudet anturit åäö']);
    await expect(agendaRows(page).and(page.locator('[data-outcome="open"]'))).toHaveCount(3);

    // Tab reaches the agenda in one stop; c, d, c tick the three topics, each moving to the next open one.
    await page.getByTestId('meeting-title').focus();
    await tabTo(page, 'agenda-topic');
    await expect(page.locator(':focus')).toHaveAttribute('data-topic-id', (await agendaRow(page, SEED_MEETINGS.carriedLast).getAttribute('data-topic-id')) ?? '');
    await page.keyboard.press('c');
    await expect(agendaRow(page, SEED_MEETINGS.carriedLast)).toHaveAttribute('data-outcome', 'carried');
    await expect(agendaRow(page, SEED_MEETINGS.queued)).toBeFocused();
    await page.keyboard.press('d');
    await expect(agendaRow(page, SEED_MEETINGS.queued)).toHaveAttribute('data-outcome', 'discussed');
    await expect(agendaRow(page, 'Uudet anturit åäö')).toBeFocused();
    await page.keyboard.press('c');
    await expect(agendaRow(page, 'Uudet anturit åäö')).toHaveAttribute('data-outcome', 'carried');
    // ↑ and d again clear a tick, d once more sets it.
    await page.keyboard.press('ArrowUp');
    await expect(agendaRow(page, SEED_MEETINGS.queued)).toBeFocused();
    await page.keyboard.press('d');
    await expect(agendaRow(page, SEED_MEETINGS.queued)).toHaveAttribute('data-outcome', 'open');
    await page.keyboard.press('d');
    await expect(agendaRow(page, SEED_MEETINGS.queued)).toHaveAttribute('data-outcome', 'discussed');
    await expect.poll(async () => (await meetingDetail(instance, s, meetingId)).agenda.map((i) => [i.topic.text, i.outcome])).toEqual([
      [SEED_MEETINGS.carriedLast, 'carried'],
      [SEED_MEETINGS.queued, 'discussed'],
      ['Uudet anturit åäö', 'carried'],
    ]);

    // Notes: the one editor; an action item line becomes a task with its owner (the meeting has no project: the Inbox).
    await tabTo(page, 'meeting-editor');
    await page.keyboard.type('Käytiin läpi tilanne.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('- [ ] Tilaa anturit');
    // The toolbar button (in the editor, Tab and Shift+Tab indent a list item).
    await page.getByTestId('editor-line-to-task').focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByTestId('action-item-dialog');
    await expect(dialog.getByTestId('action-item-title')).toHaveText('Tilaa anturit');
    await expect(dialog.getByTestId('action-item-owner')).toBeFocused();
    await page.keyboard.type('Matti');
    await page.keyboard.press('Enter');
    await expect(dialog.getByTestId('action-item-owner')).toHaveValue(SEED_PEOPLE.supplierContact);
    await page.keyboard.press('Tab');
    await expect(dialog.getByTestId('action-item-create')).toBeFocused();
    await page.keyboard.press('Enter');
    const chip = page.getByTestId('meeting-editor').getByTestId('editor-link-chip');
    await expect(chip).toHaveText('Tilaa anturit');
    await expect(chip).toHaveAttribute('data-status', 'todo');
    const task = (await tasksIn(instance, s, s.inbox)).find((t) => t.title === 'Tilaa anturit');
    expect(task).toMatchObject({ sourceRef: meetingId, status: 'todo' });
    const people = (await (await instance.api(`/api/w/${s.w}/people`)).json()) as { people: { id: string; name: string }[] };
    expect(task?.ownerPersonId).toBe(people.people.find((p) => p.name === SEED_PEOPLE.supplierContact)?.id);
    await expect.poll(async () => (await meetingDetail(instance, s, meetingId)).meeting.bodyMd).toContain(`- [ ] Tilaa anturit [[task:${task?.id}|Tilaa anturit]]`);
    // The line shows the task's live status (C4).
    await instance.api(`/api/w/${s.w}/tasks/${task?.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: task?.version, status: 'done' }),
    });
    await expect(chip).toHaveAttribute('data-status', 'done');

    // A decision: one field and Enter.
    await page.getByTestId('decision-new').focus();
    await page.keyboard.type('Hankitaan anturit Kivilahdelta');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('decision-text')).toHaveText(['Hankitaan anturit Kivilahdelta']);
    expect((await meetingDetail(instance, s, meetingId)).decisions.map((d) => d.text)).toEqual(['Hankitaan anturit Kivilahdelta']);

    // The following meeting: the two carried topics are on its agenda; the discussed one is not.
    await page.getByTestId('meeting-series').click();
    await page.getByTestId('series-new-meeting-date').fill('2026-01-29');
    await page.getByTestId('series-new-meeting').click();
    await expect(page.getByTestId('meeting-page')).not.toHaveAttribute('data-meeting-id', meetingId);
    await expect(agendaRows(page).getByTestId('agenda-topic-text')).toHaveText([SEED_MEETINGS.carriedLast, 'Uudet anturit åäö']);
    await expect(agendaRow(page, SEED_MEETINGS.carriedLast)).toContainText(en['agenda.carriedCount'].replace('{count}', '2'));
    // The series keeps the record per date.
    await page.getByTestId('meeting-series').click();
    await expect(page.getByTestId('series-meeting-link')).toHaveCount(5);
    await expect(page.getByTestId('series-meeting').nth(1).getByTestId('series-meeting-counts')).toHaveText(
      `✓ ${en['agenda.discussedCount'].replace('{count}', '1')} · → ${en['agenda.carriedCount'].replace('{count}', '2')}`,
    );
  });
});

test.describe('T-018 D2: ticks pressed faster than the server answers', () => {
  test('each tick is shown once and stays: the answer to an earlier tick does not undo a later one, and the server gets them in order', async ({ page, instance }) => {
    const s = await seeded(instance);
    const created = await instance.api(`/api/w/${s.w}/meetings/meetings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seriesId: s.seriesId, date: '2026-01-22' }),
    });
    expect(created.status).toBe(201);
    const meetingId = ((await created.json()) as { meeting: { id: string } }).meeting.id;
    await openApp(page, instance, `/meetings/${meetingId}`);
    await expect(agendaRows(page).getByTestId('agenda-topic-text')).toHaveText([SEED_MEETINGS.carriedLast, SEED_MEETINGS.queued]);
    // Every outcome a row shows, in order.
    await page.evaluate(() => {
      const shown: string[] = [];
      (window as unknown as { shownOutcomes: string[] }).shownOutcomes = shown;
      new MutationObserver((changes) => {
        for (const c of changes) {
          const row = c.target as HTMLElement;
          shown.push(`${row.querySelector('[data-testid="agenda-topic-text"]')?.textContent}=${row.getAttribute('data-outcome')}`);
        }
      }).observe(document.querySelector('[data-testid="meeting-agenda"]') as Node, { subtree: true, attributes: true, attributeFilter: ['data-outcome'] });
    });
    // A slow server: each tick reaches it 500 ms late (the Docker run of T-018 D2 answered in about 55 ms).
    await page.route('**/outcomes/**', async (route) => {
      await new Promise((r) => setTimeout(r, 500));
      await route.continue();
    });
    // The meeting requests still open, and the ticks answered.
    let open = 0;
    let answered = 0;
    const meetingRequest = (url: string) => url.includes('/meetings/meetings/');
    page.on('request', (r) => {
      if (meetingRequest(r.url())) open++;
    });
    const ended = (r: Request) => {
      if (!meetingRequest(r.url())) return;
      open--;
      if (r.method() === 'PUT') answered++;
    };
    page.on('requestfinished', ended);
    page.on('requestfailed', ended);
    await agendaRow(page, SEED_MEETINGS.carriedLast).focus();
    await page.keyboard.press('c');
    await expect(agendaRow(page, SEED_MEETINGS.queued)).toBeFocused();
    await page.keyboard.press('d');
    await expect(agendaRow(page, SEED_MEETINGS.queued)).toHaveAttribute('data-outcome', 'discussed');
    await expect
      .poll(async () => (await meetingDetail(instance, s, meetingId)).agenda.map((i) => [i.topic.text, i.outcome]), { timeout: 30_000 })
      .toEqual([
        [SEED_MEETINGS.carriedLast, 'carried'],
        [SEED_MEETINGS.queued, 'discussed'],
      ]);
    // Both ticks answered and no meeting request left (the refetches after them included); then one
    // more frame for the page to apply the last answer, and read what the rows showed.
    await expect.poll(() => answered === 2 && open === 0, { timeout: 30_000 }).toBe(true);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 100))));
    await expect(agendaRows(page).and(page.locator('[data-outcome="open"]'))).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { shownOutcomes: string[] }).shownOutcomes)).toEqual([
      `${SEED_MEETINGS.carriedLast}=carried`,
      `${SEED_MEETINGS.queued}=discussed`,
    ]);
  });
});

test.describe('C2: a topic is added to a series from a project, a task and the palette', () => {
  test('"Add to next meeting" on the project page, in the task editor and in the palette', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.covec}`);
    await page.getByTestId('item-tab-notes').click();
    await page.getByTestId('item-add-topic').click();
    const dialog = page.getByTestId('add-topic-dialog');
    await dialog.getByTestId('add-topic-series').selectOption({ label: SEED_MEETINGS.series });
    await expect(dialog.getByTestId('add-topic-project')).toHaveValue(s.covec);
    await dialog.getByTestId('add-topic-text').fill('Linjan nopeus');
    await dialog.getByTestId('add-topic-save').click();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await seriesDetail(instance, s)).topics.map((t) => [t.text, t.containerId])).toContainEqual(['Linjan nopeus', s.covec]);

    // From a task: its title and project.
    await page.getByTestId('item-tab-tasks').click();
    await page.getByTestId('task-row-title').filter({ hasText: SEED_TASKS.install }).click();
    await page.getByTestId('task-add-topic').click();
    await expect(dialog.getByTestId('add-topic-text')).toHaveValue(SEED_TASKS.install);
    await dialog.getByTestId('add-topic-series').selectOption({ label: SEED_MEETINGS.series });
    await dialog.getByTestId('add-topic-save').click();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await seriesDetail(instance, s)).topics.map((t) => [t.text, t.containerId])).toContainEqual([SEED_TASKS.install, s.covec]);
    await page.keyboard.press('Escape');

    // From the palette: the typed text, to the chosen series.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Soita huoltoon');
    const row = page.getByTestId('palette').locator('[data-kind="topic"]').filter({ hasText: SEED_MEETINGS.series });
    await expect(row).toHaveText(new RegExp(SEED_MEETINGS.series));
    await row.click();
    await expect(page.getByTestId('palette')).toBeHidden();
    await expect.poll(async () => (await seriesDetail(instance, s)).topics.map((t) => t.text)).toContain('Soita huoltoon');

    // The series page shows them in the backlog, the project named.
    await page.goto(`/meetings/series/${s.seriesId}`);
    await expect(page.getByTestId('backlog-topic-text')).toHaveText([SEED_MEETINGS.carriedLast, SEED_MEETINGS.queued, 'Linjan nopeus', SEED_TASKS.install, 'Soita huoltoon']);
    // Manual order: Up moves a topic, and it stays after a reload.
    await page.getByTestId('backlog-topic').filter({ hasText: 'Soita huoltoon' }).getByTestId('backlog-up').click();
    await expect(page.getByTestId('backlog-topic-text')).toHaveText([SEED_MEETINGS.carriedLast, SEED_MEETINGS.queued, 'Linjan nopeus', 'Soita huoltoon', SEED_TASKS.install]);
    await page.reload();
    await expect(page.getByTestId('backlog-topic-text')).toHaveText([SEED_MEETINGS.carriedLast, SEED_MEETINGS.queued, 'Linjan nopeus', 'Soita huoltoon', SEED_TASKS.install]);
  });
});

test.describe('C4: action items of a linked meeting', () => {
  test('an action item of a meeting linked to an area becomes a task there; the seeded action item shows its task status', async ({ page, instance }) => {
    const s = await seeded(instance);
    const newest = (await seriesDetail(instance, s)).meetings[0]?.id ?? '';
    await openApp(page, instance, `/meetings/${newest}`);
    await expect(page.getByTestId('meeting-project')).toHaveValue(s.heating);
    const editor = page.getByTestId('meeting-editor');
    await expect(editor.getByTestId('editor-link-chip')).toHaveAttribute('data-status', 'todo');
    // The cursor at the end of the last line, "- [ ] Päivitä kaavio".
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.getByTestId('editor-line-to-task').click();
    await expect(page.getByTestId('action-item-title')).toHaveText('Päivitä kaavio');
    await page.getByTestId('action-item-create').click();
    await expect(editor.getByTestId('editor-link-chip')).toHaveCount(2);
    const task = (await tasksIn(instance, s, s.heating)).find((t) => t.title === 'Päivitä kaavio');
    expect(task).toMatchObject({ sourceRef: newest, containerId: s.heating });
    // "Me" by default.
    const people = (await (await instance.api(`/api/w/${s.w}/people`)).json()) as { mePersonId: string };
    expect(task?.ownerPersonId).toBe(people.mePersonId);
    await expect(editor.getByTestId('editor-link-chip').nth(1)).toHaveAttribute('data-status', 'todo');
  });
});

test.describe('the trash', () => {
  test('a meeting moved to the trash from its page is listed with its series and restored with its ticks', async ({ page, instance }) => {
    const s = await seeded(instance);
    const oldest = (await seriesDetail(instance, s)).meetings[2]?.id ?? '';
    await openApp(page, instance, `/meetings/${oldest}`);
    await expect(agendaRows(page)).toHaveCount(2);
    await page.getByTestId('meeting-trash').click();
    await page.getByTestId('meeting-trash-yes').click();
    await expect(page.getByTestId('series-page')).toBeVisible();
    await expect(page.getByTestId('series-meeting')).toHaveCount(2);
    await page.goto('/trash');
    await expect(page.getByTestId('trash-row').and(page.locator('[data-entity="agenda_topic"]'))).toHaveCount(1);
    await page.getByTestId('trash-filter-meeting').click();
    // The filter asks the server again, and the previous list stays on screen until the answer comes
    // (`placeholderData` in apps/web/src/trash/data.ts): the seeded topic in the trash, "In <series>",
    // is listed for that moment too (T-018 W2). Wait for the filtered list, and name the meeting's row by its type.
    const rows = page.getByTestId('trash-row');
    await expect(rows).toHaveCount(1);
    const row = rows.and(page.locator('[data-entity="meeting"]')).filter({ hasText: SEED_MEETINGS.series });
    await expect(row.getByTestId('trash-row-type')).toHaveText(en['meeting.type']);
    await expect(row.getByTestId('trash-row-origin')).toHaveText(en['trash.row.origin'].replace('{place}', SEED_MEETINGS.series));
    await row.getByTestId('trash-restore').click();
    await expect(page.getByTestId('trash-notice')).toBeVisible();
    expect((await meetingDetail(instance, s, oldest)).agenda.map((i) => i.outcome)).toEqual(['carried', 'discussed']);
  });
});

test.describe('feature toggles: meetings off (spec § 3.1 "A disabled feature disappears completely", § 12.5)', () => {
  test('C5: no navigation entry, no g m, no screen, page, button, palette entry, journal list or trash filter; the rows remain', async ({ page, instance }) => {
    const s = await seeded(instance);
    const newest = (await seriesDetail(instance, s)).meetings[0]?.id ?? '';
    await setMeetingsFeature(instance, s, false);
    await openApp(page, instance, `/projects/${s.covec}`);
    await expect(page.getByTestId('nav-meetings')).toHaveCount(0);
    await page.getByTestId('item-tab-notes').click();
    await expect(page.getByTestId('notes-new-note')).toBeVisible();
    await expect(page.getByTestId('item-add-topic')).toHaveCount(0);
    await page.getByTestId('item-tab-tasks').click();
    await page.getByTestId('task-row-title').filter({ hasText: SEED_TASKS.install }).click();
    await expect(page.getByTestId('task-editor')).toBeVisible();
    await expect(page.getByTestId('task-add-topic')).toHaveCount(0);
    await page.keyboard.press('Escape');
    // g m does nothing.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('g');
    await page.keyboard.press('m');
    await expect(page.getByTestId('item-page')).toBeVisible();
    await page.keyboard.press('Control+k');
    await page.keyboard.type(SEED_MEETINGS.series);
    await expect(page.getByTestId('palette').locator('[data-kind="series"], [data-kind="topic"]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.goto('/journal');
    await expect(page.getByTestId('journal-screen')).toBeVisible();
    await expect(page.getByTestId('journal-completed')).toBeVisible();
    await expect(page.getByTestId('journal-meetings')).toHaveCount(0);
    await page.goto('/trash');
    await expect(page.getByTestId('trash-screen')).toBeVisible();
    await expect(page.getByTestId('trash-filter-meeting')).toHaveCount(0);
    await expect(page.getByTestId('trash-row').and(page.locator('[data-entity="agenda_topic"]'))).toHaveCount(0);
    for (const path of ['/meetings', `/meetings/${newest}`, `/meetings/series/${s.seriesId}`]) {
      await page.goto(path);
      await expect(page.getByTestId('feature-off')).toBeVisible();
    }
    // Switched on again: everything is there.
    await setMeetingsFeature(instance, s, true);
    expect((await seriesDetail(instance, s)).meetings).toHaveLength(3);
    await page.goto('/journal');
    await expect(page.getByTestId('journal-meeting')).toHaveText([new RegExp(SEED_MEETINGS.series)]);
    await page.goto('/trash');
    await expect(page.getByTestId('trash-row').and(page.locator('[data-entity="agenda_topic"]'))).toHaveCount(1);
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`§ 12.5 Themes: the Meetings screen, a series and a meeting with ticks, notes, the owner picker and decisions in ${scheme}: contrast at least 4.5:1, only token colours`, async ({
    page,
    instance,
  }) => {
    const s = await seeded(instance);
    await page.emulateMedia({ colorScheme: scheme });
    const check = async (where: string) => {
      await page.mouse.move(0, 0);
      await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
      const result = await audit(page);
      expect(result.lowContrast, `${where}: low contrast`).toEqual([]);
      expect(result.hardCoded, `${where}: colours outside the tokens`).toEqual([]);
    };
    await openApp(page, instance, '/meetings');
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await expect(page.getByTestId('series-row')).toHaveCount(2);
    await check('meetings screen');
    await page.goto(`/meetings/series/${s.seriesId}`);
    await expect(page.getByTestId('backlog-topic')).toHaveCount(2);
    await check('series page');
    const newest = (await seriesDetail(instance, s)).meetings[0]?.id ?? '';
    await page.goto(`/meetings/${newest}`);
    await expect(agendaRows(page)).toHaveCount(3);
    await expect(page.getByTestId('meeting-editor').getByTestId('editor-link-chip')).toHaveAttribute('data-status', 'todo');
    await agendaRow(page, SEED_MEETINGS.queued).focus();
    await check('meeting page');
    await page.getByTestId('meeting-editor').click();
    await page.keyboard.press('Control+End');
    await page.getByTestId('editor-line-to-task').click();
    await expect(page.getByTestId('action-item-dialog')).toBeVisible();
    await check('owner picker');
    await page.keyboard.press('Escape');
  });
}
