// T-044 (spec § 6 "Breadcrumb", "Project", `D-074`): the breadcrumb with its back button above every
// page, the tab of a project or area in the address, the project or area marked in the sidebar while
// one of its notes, log entries or meetings is open, and the title of the browser tab.
import type { Locator, Page } from '@playwright/test';
import {
  MeetingResponse,
  NoteListResponse,
  NoteResponse,
  PeopleResponse,
  SeriesDetailResponse,
  SeriesListResponse,
  SitesResponse,
  TagsResponse,
  TreeResponse,
  ViewsResponse,
  WorkspaceListResponse,
} from '@valmu/schema';
import {
  type IsolatedInstance,
  SEED_FOLDERS,
  SEED_ITEMS,
  SEED_MEETINGS,
  SEED_NOTES,
  SEED_ORGANIZATIONS,
  SEED_PEOPLE,
  SEED_SITES,
  SEED_TAGS,
  SEED_VIEWS,
  WORKSPACE_NAMES,
} from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { MESSAGES, openApp as openShell, openScreen, SCREENS, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

interface Seeded {
  w: string;
  covec: string;
  factoryIt: string;
  heating: string;
  energy: string;
  factory: string;
  lines: string;
  seriesId: string;
}

async function json(instance: IsolatedInstance, path: string): Promise<unknown> {
  const res = await instance.api(path);
  expect(res.status, path).toBe(200);
  return res.json();
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = WorkspaceListResponse.parse(await json(instance, '/api/workspaces')).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seed: workspace');
  const tree = TreeResponse.parse(await json(instance, `/api/w/${w}/tree`));
  const item = (name: string) => tree.items.find((i) => i.name === name)?.id;
  const folder = (name: string) => tree.folders.find((f) => f.name === name)?.id;
  const seriesId = SeriesListResponse.parse(await json(instance, `/api/w/${w}/meetings/series`)).series.find((x) => x.name === SEED_MEETINGS.series)?.id;
  const s = {
    w,
    covec: item(SEED_ITEMS.covec),
    factoryIt: item(SEED_ITEMS.factoryIt),
    heating: item(SEED_ITEMS.heating),
    energy: item(SEED_ITEMS.energy),
    factory: folder(SEED_FOLDERS.factory),
    lines: folder(SEED_FOLDERS.lines),
    seriesId,
  };
  for (const [key, value] of Object.entries(s)) if (!value) throw new Error(`seed: ${key}`);
  return s as Seeded;
}

async function noteId(instance: IsolatedInstance, s: Seeded, containerId: string, title: string, type?: 'log'): Promise<string> {
  const notes = NoteListResponse.parse(await json(instance, `/api/w/${s.w}/notes?containerId=${containerId}${type ? '&type=log' : ''}`)).notes;
  const id = notes.find((n) => n.title === title)?.id;
  if (!id) throw new Error(`seed: note ${title}`);
  return id;
}

async function post(instance: IsolatedInstance, path: string, body: Record<string, unknown>): Promise<unknown> {
  const res = await instance.api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(201);
  return res.json();
}

/** The app in English on the workspace with every feature, at the seed's day. */
async function openApp(page: Page, instance: IsolatedInstance, path = '/'): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-01-15T09:00:00.000Z'));
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
}

const parts = (page: Page): Locator => page.getByTestId('breadcrumb').getByTestId('breadcrumb-part');
const pathOf = (url: URL): string => `${url.pathname}${url.search}`;

/**
 * T-048: exactly one part of the breadcrumb is the current page, and it is the last part. Counted
 * over every element in the breadcrumb, not only the parts (trap T1 of T-048).
 */
async function expectOnlyLastCurrent(page: Page, where: string): Promise<void> {
  await expect(page.getByTestId('breadcrumb').locator('[aria-current]'), `${where}: one part is the current page`).toHaveCount(1);
  await expect(parts(page).last(), `${where}: the last part is the page`).toHaveAttribute('aria-current', 'page');
}

/** An expected part: its text, and for every part but the last the address it opens (path and query). */
type Part = readonly [text: string | RegExp, address?: string];

/**
 * The breadcrumb shows `expected`; the last part is the current page and no link. Then each other
 * part is clicked: the address must be the one it names (trap T4), and the browser goes back.
 */
async function expectPath(page: Page, expected: readonly Part[], where: string): Promise<void> {
  const texts = expected.map(([text]) => text);
  await expect(parts(page), where).toHaveText(texts);
  await expectOnlyLastCurrent(page, where);
  await expect(page.getByTestId('breadcrumb').locator('a[data-testid="breadcrumb-part"]'), `${where}: every part but the last is a link`).toHaveCount(expected.length - 1);
  const here = pathOf(new URL(page.url()));
  for (const [i, [text, address]] of expected.slice(0, -1).entries()) {
    if (!address) throw new Error(`${where}: part ${i} needs an address`);
    await parts(page).nth(i).click();
    await expect(page, `${where}: the part "${String(text)}" opens ${address}`).toHaveURL((url) => pathOf(url) === address);
    await page.goBack();
    await expect(page).toHaveURL((url) => pathOf(url) === here);
    await expect(parts(page), `${where}: back on the page`).toHaveText(texts);
  }
}

const tab = (page: Page, id: string): Locator => page.getByTestId(`item-tab-${id}`);

test.describe('T-044: breadcrumb, tab in the address, marked parent and tab title', () => {
  test('T-044 C1: the tab of a project or area is in the address; a reload keeps it, a link opens it, no tab opens Overview', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.covec}`);
    await expect(tab(page, 'overview')).toHaveAttribute('aria-selected', 'true');

    // Trap T2: the Log and the Notes and meetings tabs, not the default tab.
    await tab(page, 'log').click();
    await expect(page).toHaveURL((url) => url.pathname === `/projects/${s.covec}/log`);
    await expect(page.getByTestId('log-tab')).toBeVisible();
    await page.reload();
    await expect(tab(page, 'log')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('log-tab')).toBeVisible();
    await expect(parts(page).last()).toHaveText(en['project.tab.log']);

    await tab(page, 'notes').click();
    await expect(page).toHaveURL((url) => url.pathname === `/projects/${s.covec}/notes`);
    await expect(page.getByTestId('notes-tab')).toBeVisible();

    // A link to a tab of an area opens that tab.
    await page.goto(`/areas/${s.factoryIt}/notes`);
    await expect(tab(page, 'notes')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('notes-tab')).toBeVisible();
    // An area opened under the project address moves to its own and keeps the tab.
    await page.goto(`/projects/${s.factoryIt}/log`);
    await expect(page).toHaveURL((url) => url.pathname === `/areas/${s.factoryIt}/log`);
    await expect(tab(page, 'log')).toHaveAttribute('aria-selected', 'true');

    // An address without a tab (the earlier form) opens Overview.
    await page.goto(`/projects/${s.covec}`);
    await expect(page.getByTestId('item-page')).toHaveAttribute('data-tab', 'overview');
    await expect(tab(page, 'overview')).toHaveAttribute('aria-selected', 'true');
    await tab(page, 'tasks').click();
    await tab(page, 'overview').click();
    await expect(page).toHaveURL((url) => url.pathname === `/projects/${s.covec}`);
  });

  test('T-044 C2: every screen shows its name as the path, and the back button has no target on the first page', async ({ page, instance }) => {
    await openApp(page, instance, '/');
    await expect(page.getByTestId('breadcrumb-back')).toBeDisabled();
    await expect(page.getByTestId('breadcrumb-back')).toHaveAccessibleName(en['breadcrumb.back']);
    await expect(page.getByRole('navigation', { name: en['breadcrumb.label'] })).toBeVisible();
    for (const screen of SCREENS) {
      await openScreen(page, screen);
      // T-047: Settings opens its section General, so its path is Settings › General.
      const path = screen.id === 'settings' ? [en[screen.label], en['settings.section.general']] : [en[screen.label]];
      await expect(parts(page), screen.id).toHaveText(path);
      await expect(parts(page).last(), screen.id).toHaveAttribute('aria-current', 'page');
    }
  });

  test('T-044 C2: projects, areas, folders, notes and log entries show their path; each part opens what it names', async ({ page, instance }) => {
    const s = await seeded(instance);
    const projects = [en['nav.projects'], '/projects'] as const;
    const factory = [SEED_FOLDERS.factory, `/projects?folder=${s.factory}`] as const;
    const lines = [SEED_FOLDERS.lines, `/projects?folder=${s.lines}`] as const;
    const covec = [SEED_ITEMS.covec, `/projects/${s.covec}`] as const;

    // On the Log tab: the name part opens Overview, another address than the page's (trap T4).
    await openApp(page, instance, `/projects/${s.covec}/log`);
    await expectPath(page, [projects, factory, lines, covec, [en['project.tab.log']]], 'project');
    // The folder path is in the breadcrumb, not in the header.
    await expect(page.getByTestId('item-folder-path')).toHaveCount(0);

    await page.goto(`/areas/${s.factoryIt}/notes`);
    await expectPath(page, [projects, factory, [SEED_ITEMS.factoryIt, `/areas/${s.factoryIt}`], [en['project.tab.notes']]], 'area');

    // A folder part opens the Projects screen at that folder: its path, and the items in it.
    await page.goto(`/projects?folder=${s.lines}`);
    await expectPath(page, [projects, factory, [SEED_FOLDERS.lines]], 'folder');
    await expect(page.getByTestId('projects-list')).toHaveAttribute('data-folder', s.lines);
    await expect(page.getByTestId('projects-row')).toHaveText([new RegExp(SEED_ITEMS.covec)]);

    const reference = await noteId(instance, s, s.factoryIt, SEED_NOTES.reference);
    await page.goto(`/notes/${reference}`);
    await expectPath(
      page,
      [projects, factory, [SEED_ITEMS.factoryIt, `/areas/${s.factoryIt}`], [en['project.tab.notes'], `/areas/${s.factoryIt}/notes`], [SEED_NOTES.reference]],
      'reference note',
    );

    const log = await noteId(instance, s, s.covec, SEED_NOTES.logNewest, 'log');
    await page.goto(`/notes/${log}`);
    await expectPath(page, [projects, factory, lines, covec, [en['project.tab.log'], `/projects/${s.covec}/log`], [SEED_NOTES.logNewest]], 'log entry');

    // A standalone note and meeting: Projects › folders › title.
    const note = NoteResponse.parse(await post(instance, `/api/w/${s.w}/notes`, { type: 'note', title: 'Irrallinen muistio', folderId: s.lines })).note;
    await page.goto(`/notes/${note.id}`);
    await expectPath(page, [projects, factory, lines, ['Irrallinen muistio']], 'standalone note');
    const meeting = MeetingResponse.parse(await post(instance, `/api/w/${s.w}/meetings/meetings`, { title: 'Irrallinen palaveri', folderId: s.factory })).meeting;
    await page.goto(`/meetings/${meeting.id}`);
    await expectPath(page, [projects, factory, ['Irrallinen palaveri']], 'standalone meeting');
  });

  test('T-044 C3: a note and a meeting of a project: Projects › folders › project › Notes and meetings › title, and that part opens the tab', async ({ page, instance }) => {
    const s = await seeded(instance);
    const install = await noteId(instance, s, s.covec, SEED_NOTES.install);
    const meeting = MeetingResponse.parse(await post(instance, `/api/w/${s.w}/meetings/meetings`, { title: 'Covec-palaveri', containerId: s.covec })).meeting;
    const start = [
      [en['nav.projects'], '/projects'],
      [SEED_FOLDERS.factory, `/projects?folder=${s.factory}`],
      [SEED_FOLDERS.lines, `/projects?folder=${s.lines}`],
      [SEED_ITEMS.covec, `/projects/${s.covec}`],
      [en['project.tab.notes'], `/projects/${s.covec}/notes`],
    ] as const;

    await openApp(page, instance, `/notes/${install}`);
    await expectPath(page, [...start, [SEED_NOTES.install]], 'note of a project');
    await parts(page).nth(4).click();
    await expect(tab(page, 'notes')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('notes-tab')).toBeVisible();

    await page.goto(`/meetings/${meeting.id}`);
    await expectPath(page, [...start, ['Covec-palaveri']], 'meeting of a project');
  });

  test('T-044 C2: meetings, series, people, organizations, sites, journal days, saved views and tags show their path', async ({ page, instance }) => {
    const s = await seeded(instance);
    const detail = SeriesDetailResponse.parse(await json(instance, `/api/w/${s.w}/meetings/series/${s.seriesId}`));
    const newest = detail.meetings.find((m) => m.date === SEED_MEETINGS.dates[2]);
    const people = PeopleResponse.parse(await json(instance, `/api/w/${s.w}/people`));
    const person = people.people.find((p) => p.name === SEED_PEOPLE.supplierContact);
    const organization = people.organizations.find((o) => o.name === SEED_ORGANIZATIONS.supplier);
    const site = SitesResponse.parse(await json(instance, `/api/w/${s.w}/sites/all`)).sites.find((x) => x.name === SEED_SITES.main);
    const view = ViewsResponse.parse(await json(instance, `/api/w/${s.w}/views`)).views.find((v) => v.name === SEED_VIEWS.covecUrgent);
    const tag = TagsResponse.parse(await json(instance, `/api/w/${s.w}/tags`)).tags.find((x) => x.name === SEED_TAGS.urgent);
    if (!newest || !person || !organization || !site || !view || !tag) throw new Error('seed');
    const meetings = [en['nav.meetings'], '/meetings'] as const;
    const series = [SEED_MEETINGS.series, `/meetings/series/${s.seriesId}`] as const;
    const peoplePart = [en['nav.people'], '/people'] as const;
    const tasks = [en['nav.tasks'], '/tasks'] as const;

    await openApp(page, instance, `/meetings/${newest.id}`);
    // A meeting of a series: Meetings › series › date (the newest is also linked to an area).
    await expectPath(page, [meetings, series, [/2026/]], 'meeting of a series');
    await page.goto(`/meetings/series/${s.seriesId}`);
    await expectPath(page, [meetings, [SEED_MEETINGS.series]], 'series');
    await page.goto(`/people/${person.id}`);
    await expectPath(page, [peoplePart, [SEED_PEOPLE.supplierContact]], 'person');
    await page.goto(`/organizations/${organization.id}`);
    await expectPath(page, [peoplePart, [SEED_ORGANIZATIONS.supplier]], 'organization');
    await page.goto(`/sites/${site.id}`);
    await expectPath(page, [[en['nav.siteVisit'], '/site-visit'], [SEED_SITES.main]], 'site');
    await page.goto('/journal/2026-01-14');
    await expectPath(page, [[en['nav.journal'], '/journal'], [/14/]], 'journal of a day');
    await page.goto(`/tasks/views/${view.id}`);
    await expectPath(page, [tasks, [SEED_VIEWS.covecUrgent]], 'saved view');
    await page.goto(`/tasks/tags/${tag.id}`);
    await expectPath(page, [tasks, [SEED_TAGS.urgent]], 'tag');
  });

  test('T-044 C4: back on a note returns to the tab it was opened from; after a reload it opens the part before the last', async ({ page, instance }) => {
    const s = await seeded(instance);
    const back = page.getByTestId('breadcrumb-back');
    // Trap T1: the back button of the breadcrumb, never the browser's Back. Trap T2: not the Overview tab.
    await openApp(page, instance, `/projects/${s.covec}`);
    await tab(page, 'notes').click();
    await page.getByTestId('note-row').filter({ hasText: SEED_NOTES.install }).getByRole('button').click();
    await expect(page.getByTestId('note-page')).toBeVisible();
    await back.click();
    await expect(page).toHaveURL((url) => url.pathname === `/projects/${s.covec}/notes`);
    await expect(tab(page, 'notes')).toHaveAttribute('aria-selected', 'true');

    // Opened from another page than its own tab (the backlinks of the area Tehdas IT), back returns there.
    await page.goto(`/areas/${s.factoryIt}/notes`);
    await page.getByTestId('backlinks').getByTestId('backlink').filter({ hasText: SEED_NOTES.install }).getByRole('button').click();
    await expect(page.getByTestId('note-page')).toBeVisible();
    await back.click();
    await expect(page).toHaveURL((url) => url.pathname === `/areas/${s.factoryIt}/notes`);

    // After a reload of the note page there is no earlier page of the app: the part before the last.
    await page.getByTestId('backlinks').getByTestId('backlink').filter({ hasText: SEED_NOTES.install }).getByRole('button').click();
    await expect(page.getByTestId('note-page')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('note-page')).toBeVisible();
    await expect(parts(page)).toHaveCount(6);
    await back.click();
    await expect(page).toHaveURL((url) => url.pathname === `/projects/${s.covec}/notes`);
    await expect(tab(page, 'notes')).toHaveAttribute('aria-selected', 'true');
  });

  test('T-044 C5: the project or area of an open note, log entry or meeting is marked in the tree and the pinned section; item pages mark their navigation entry', async ({ page, instance }) => {
    const s = await seeded(instance);
    const tree = page.getByTestId('folder-tree');
    const pinned = page.getByTestId('pinned-section');
    const treeRow = (name: string) => tree.getByTestId('tree-item').filter({ hasText: name });
    const marked = (scope: Locator) => scope.locator('[data-testid="tree-item"][data-marked="true"]');

    // Covec-linja is pinned: its pinned row and its tree row (trap T3: the pinned row of a pinned project).
    const install = await noteId(instance, s, s.covec, SEED_NOTES.install);
    await openApp(page, instance, `/notes/${install}`);
    await expect(pinned.getByTestId('tree-item').filter({ hasText: SEED_ITEMS.covec })).toHaveAttribute('data-marked', 'true');
    await expect(marked(pinned)).toHaveCount(1);
    await expect(treeRow(SEED_ITEMS.covec)).toHaveAttribute('data-marked', 'true');
    await expect(marked(tree)).toHaveCount(1);

    const log = await noteId(instance, s, s.covec, SEED_NOTES.logNewest, 'log');
    await page.goto(`/notes/${log}`);
    await expect(treeRow(SEED_ITEMS.covec)).toHaveAttribute('data-marked', 'true');

    // Lämmitys is not pinned (trap T3: the tree row of a project that is not pinned); its meeting marks it, and Meetings.
    const detail = SeriesDetailResponse.parse(await json(instance, `/api/w/${s.w}/meetings/series/${s.seriesId}`));
    const newest = detail.meetings.find((m) => m.date === SEED_MEETINGS.dates[2]);
    if (!newest) throw new Error('seed: meeting');
    await page.goto(`/meetings/${newest.id}`);
    await expect(page.getByTestId('meeting-page')).toBeVisible();
    await expect(pinned.getByTestId('tree-item').filter({ hasText: SEED_ITEMS.heating })).toHaveCount(0);
    await expect(treeRow(SEED_ITEMS.heating)).toHaveAttribute('data-marked', 'true');
    await expect(marked(tree)).toHaveCount(1);
    await expect(marked(pinned)).toHaveCount(0);
    await expect(page.getByTestId('nav-meetings')).toHaveAttribute('data-marked', 'true');

    // A note of a project that is not pinned, not in a folder.
    const energyNote = NoteResponse.parse(await post(instance, `/api/w/${s.w}/notes`, { type: 'note', title: 'Mittarin muistio', containerId: s.energy })).note;
    await page.goto(`/notes/${energyNote.id}`);
    await expect(treeRow(SEED_ITEMS.energy)).toHaveAttribute('data-marked', 'true');
    await expect(marked(tree)).toHaveCount(1);

    // The navigation entry of an item page.
    const people = PeopleResponse.parse(await json(instance, `/api/w/${s.w}/people`));
    const person = people.people.find((p) => p.name === SEED_PEOPLE.supplierContact);
    const organization = people.organizations.find((o) => o.name === SEED_ORGANIZATIONS.supplier);
    const view = ViewsResponse.parse(await json(instance, `/api/w/${s.w}/views`)).views.find((v) => v.name === SEED_VIEWS.covecUrgent);
    const tag = TagsResponse.parse(await json(instance, `/api/w/${s.w}/tags`)).tags.find((x) => x.name === SEED_TAGS.urgent);
    if (!person || !organization || !view || !tag) throw new Error('seed');
    const nav = page.getByRole('navigation', { name: en['nav.label'] });
    const cases = [
      [`/meetings/series/${s.seriesId}`, 'nav-meetings'],
      [`/people/${person.id}`, 'nav-people'],
      [`/organizations/${organization.id}`, 'nav-people'],
      [`/tasks/views/${view.id}`, 'nav-tasks'],
      [`/tasks/tags/${tag.id}`, 'nav-tasks'],
    ] as const;
    for (const [path, entry] of cases) {
      await page.goto(path);
      await expect(nav.getByTestId(entry), path).toHaveAttribute('data-marked', 'true');
      await expect(nav.locator('[data-marked="true"]'), path).toHaveCount(1);
      await expect(marked(tree), path).toHaveCount(0);
    }
  });

  test('T-048 C1: on a project, area, note, meeting and folder page only the last breadcrumb part is the current page', async ({ page, instance }) => {
    const s = await seeded(instance);
    const install = await noteId(instance, s, s.covec, SEED_NOTES.install);
    const meeting = MeetingResponse.parse(await post(instance, `/api/w/${s.w}/meetings/meetings`, { title: 'Covec-palaveri', containerId: s.covec })).meeting;
    // Trap T1: every page has three parts or more, so the first part is never also the last.
    const pages = [
      ['project', `/projects/${s.covec}`, 5],
      ['area', `/areas/${s.factoryIt}/notes`, 4],
      ['note', `/notes/${install}`, 6],
      ['meeting', `/meetings/${meeting.id}`, 6],
      ['folder', `/projects?folder=${s.lines}`, 3],
    ] as const;
    await openApp(page, instance, '/');
    for (const [where, path, count] of pages) {
      await page.goto(path);
      await expect(parts(page), where).toHaveCount(count);
      await expectOnlyLastCurrent(page, where);
      await expect(page.getByTestId('breadcrumb').locator('a[aria-current]'), `${where}: no link is the current page`).toHaveCount(0);
    }
  });

  test('T-044 C6: the title of the browser tab is the name of the page, then Valmu', async ({ page, instance }) => {
    const s = await seeded(instance);
    const install = await noteId(instance, s, s.covec, SEED_NOTES.install);
    const people = PeopleResponse.parse(await json(instance, `/api/w/${s.w}/people`));
    const person = people.people.find((p) => p.name === SEED_PEOPLE.supplierContact);
    if (!person) throw new Error('seed');
    await openApp(page, instance, '/');
    await expect(page).toHaveTitle(`${en['nav.overview']} – Valmu`);
    await page.getByTestId('nav-inbox').click();
    await expect(page).toHaveTitle(`${en['nav.inbox']} – Valmu`);
    await page.goto(`/projects/${s.covec}/log`);
    await expect(page).toHaveTitle(`${SEED_ITEMS.covec} – Valmu`);
    await page.goto(`/notes/${install}`);
    await expect(page).toHaveTitle(`${SEED_NOTES.install} – Valmu`);
    await page.goto(`/people/${person.id}`);
    await expect(page).toHaveTitle(`${SEED_PEOPLE.supplierContact} – Valmu`);
    await setLanguage(page, 'fi');
    await page.getByTestId('nav-tasks').click();
    await expect(page).toHaveTitle(`${MESSAGES.fi['nav.tasks']} – Valmu`);
  });
});
