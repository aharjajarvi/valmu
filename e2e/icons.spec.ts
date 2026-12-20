// T-046 (spec UC30, § 6 "Project", § 6.2 "Icons", `D-074`): one icon per item type wherever the type is
// shown, tabs with an icon and a label, row actions as icon buttons with a name and a tooltip, the
// compact project header with its "more" and status menus and the progress of done tasks, and no
// button without an accessible name on any screen or item page, in Finnish and in English.
import type { Locator, Page } from '@playwright/test';
import type { Language } from '@valmu/i18n';
import {
  AttentionResponse,
  FEATURE_KEYS,
  ItemWriteResponse,
  MeetingResponse,
  NoteListResponse,
  NoteResponse,
  PeopleResponse,
  SeriesDetailResponse,
  SeriesListResponse,
  SitesResponse,
  TagsResponse,
  TaskResponse,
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
import { MESSAGES, openApp as openShell, SCREENS, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

/** The item types of spec UC30, as `ITEM_TYPES` of apps/web/src/containers/labels.tsx, with the keys of their names. */
const TYPE_NAMES = {
  project: 'item.type.project',
  area: 'item.type.area',
  note: 'item.type.note',
  meeting: 'item.type.meeting',
  folder: 'item.type.folder',
} as const;
type ItemType = keyof typeof TYPE_NAMES;
const ITEM_TYPES = Object.keys(TYPE_NAMES) as ItemType[];

async function json(instance: IsolatedInstance, path: string): Promise<unknown> {
  const res = await instance.api(path);
  expect(res.status, path).toBe(200);
  return res.json();
}

async function send(instance: IsolatedInstance, method: string, path: string, body: Record<string, unknown>, status = 201): Promise<unknown> {
  const res = await instance.api(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, `${method} ${path}`).toBe(status);
  return res.json();
}

interface Seeded {
  w: string;
  ids: Record<string, string>;
  version: number;
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = WorkspaceListResponse.parse(await json(instance, '/api/workspaces')).workspaces;
  const workspace = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
  if (!workspace?.settings) throw new Error('seed: workspace');
  const w = workspace.id;
  const tree = TreeResponse.parse(await json(instance, `/api/w/${w}/tree`));
  const ids: Record<string, string> = {};
  for (const [key, name] of Object.entries(SEED_ITEMS)) {
    const id = tree.items.find((i) => i.name === name)?.id;
    if (id) ids[key] = id;
  }
  for (const [key, name] of Object.entries(SEED_FOLDERS)) {
    const id = tree.folders.find((f) => f.name === name)?.id;
    if (id) ids[`folder.${key}`] = id;
  }
  return { w, ids, version: workspace.settings.version };
}

/** The app in `language` on the seeded workspace with every feature, at the seed's day. */
async function openApp(page: Page, instance: IsolatedInstance, path: string, language: Language = 'en'): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-01-15T09:00:00.000Z'));
  await openShell(page, instance, path);
  await setLanguage(page, language);
  await expect(page.locator('html')).toHaveAttribute('lang', language);
}

/** The drawing of a type icon (its SVG paths) after checking that its accessible name is the type's name (trap T3). */
async function drawing(icon: Locator, type: ItemType, where: string): Promise<string> {
  await expect(icon, `${where}: the ${type} icon`).toHaveAttribute('data-marker', type);
  await expect(icon, `${where}: the ${type} icon's name`).toHaveAccessibleName(en[TYPE_NAMES[type]]);
  await expect(icon, `${where}: the ${type} icon is a role img`).toHaveAttribute('role', 'img');
  return icon.locator('svg').evaluate((svg) => svg.innerHTML);
}

/**
 * The buttons of the page that break spec § 6.2 (T-046 C2, C5): a button with no accessible name;
 * an icon-only button without a tooltip; a button with a text label in a form or dialog that also
 * has an icon. Each is described by its test ID, or its HTML when it has none.
 */
async function buttonProblems(page: Page): Promise<string[]> {
  const unnamed = (await page.locator('body').ariaSnapshot())
    .split('\n')
    .filter((line) => /^\s*- button(?=\s*(?:\[|:|$))/.test(line))
    .map((line) => `no accessible name: ${line.trim()}`);
  const others = await page.evaluate(() => {
    const out: string[] = [];
    const nameOf = (b: Element) => b.getAttribute('data-testid') ?? b.outerHTML.slice(0, 160);
    for (const b of Array.from(document.querySelectorAll('button, [role="button"]'))) {
      if (b.getClientRects().length === 0) continue;
      const text = (b.textContent ?? '').trim();
      const icon = b.querySelector('svg') !== null;
      if (icon && text === '' && !b.getAttribute('title')) out.push(`icon-only, no tooltip: ${nameOf(b)}`);
      if (icon && text === '' && !b.getAttribute('aria-label') && !b.getAttribute('aria-labelledby')) out.push(`icon-only, no aria-label: ${nameOf(b)}`);
      if (icon && text !== '' && b.closest('form, dialog, [role="dialog"]') && !b.closest('[role="menu"], [role="listbox"]')) out.push(`labelled button with an icon in a form or dialog: ${nameOf(b)}`);
    }
    return out;
  });
  return [...unnamed, ...others];
}

/** Waits until the page has loaded: the breadcrumb names the page and the number of buttons stays the same for half a second. */
async function settle(page: Page): Promise<void> {
  await expect(page.getByTestId('breadcrumb').getByTestId('breadcrumb-part').last()).toBeVisible();
  let last = -1;
  await expect
    .poll(
      async () => {
        const now = await page.locator('button').count();
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [250, 250, 250, 500, 500], timeout: 15_000 },
    )
    .toBe(true);
}

test.describe('T-046: icons of item types, tabs and row actions, and the compact project header', () => {
  test('T-046 C1: project, area, note, meeting and folder each have their own icon, the same one in the tree, the pins, the Projects screen, the header, the palette and the search', async ({ page, instance }) => {
    const s = await seeded(instance);
    const note = NoteResponse.parse(await send(instance, 'POST', `/api/w/${s.w}/notes`, { type: 'note', title: 'Kuvakemuistio', folderId: null })).note;
    const meeting = MeetingResponse.parse(await send(instance, 'POST', `/api/w/${s.w}/meetings/meetings`, { title: 'Kuvakepalaveri', folderId: null })).meeting;
    expect([note.title, meeting.title]).toEqual(['Kuvakemuistio', 'Kuvakepalaveri']);
    const seen = new Map<ItemType, Map<string, string>>(ITEM_TYPES.map((type) => [type, new Map()]));
    const record = (type: ItemType, where: string, svg: string) => seen.get(type)?.set(where, svg);

    await openApp(page, instance, '/');
    const tree = page.getByTestId('tree');
    record('project', 'tree', await drawing(tree.getByTestId('tree-item').filter({ hasText: SEED_ITEMS.covec }).getByTestId('type-marker'), 'project', 'tree'));
    record('area', 'tree', await drawing(tree.getByTestId('tree-item').filter({ hasText: SEED_ITEMS.factoryIt }).getByTestId('type-marker'), 'area', 'tree'));
    record('note', 'tree', await drawing(tree.getByTestId('tree-entry').filter({ hasText: 'Kuvakemuistio' }).getByTestId('type-marker'), 'note', 'tree'));
    record('meeting', 'tree', await drawing(tree.getByTestId('tree-entry').filter({ hasText: 'Kuvakepalaveri' }).getByTestId('type-marker'), 'meeting', 'tree'));
    record('folder', 'tree', await drawing(tree.getByTestId('tree-folder').filter({ hasText: SEED_FOLDERS.lines }).getByTestId('type-marker'), 'folder', 'tree'));
    const pins = page.getByTestId('pinned-section');
    record('project', 'pins', await drawing(pins.getByTestId('tree-item').filter({ hasText: SEED_ITEMS.covec }).getByTestId('type-marker'), 'project', 'pins'));
    record('area', 'pins', await drawing(pins.getByTestId('tree-item').filter({ hasText: SEED_ITEMS.factoryIt }).getByTestId('type-marker'), 'area', 'pins'));

    await page.getByTestId('nav-projects').click();
    const rows = page.getByTestId('projects-row');
    record('project', 'projects', await drawing(rows.filter({ hasText: SEED_ITEMS.covec }).getByTestId('type-marker'), 'project', 'Projects screen'));
    record('area', 'projects', await drawing(rows.filter({ hasText: SEED_ITEMS.factoryIt }).getByTestId('type-marker'), 'area', 'Projects screen'));
    record('folder', 'projects', await drawing(page.getByTestId('folder-row').filter({ hasText: SEED_FOLDERS.lines }).getByTestId('type-marker').first(), 'folder', 'Projects screen'));

    await page.goto(`/projects/${s.ids['covec']}`);
    record('project', 'header', await drawing(page.getByTestId('item-header').getByTestId('type-marker'), 'project', 'project header'));
    await page.goto(`/areas/${s.ids['factoryIt']}`);
    record('area', 'header', await drawing(page.getByTestId('item-header').getByTestId('type-marker'), 'area', 'area header'));

    // The command palette: a project, an area and a note (found by the search).
    for (const [type, text] of [
      ['project', SEED_ITEMS.covec],
      ['area', SEED_ITEMS.factoryIt],
      ['note', SEED_NOTES.install],
    ] as const) {
      await page.keyboard.press('Control+k');
      await page.getByTestId('palette-input').fill(text);
      const option = page.getByTestId('palette-option').filter({ hasText: text }).and(page.locator(`[data-kind="${type}"]`)).first();
      record(type, 'palette', await drawing(option.getByTestId('type-marker'), type, 'palette'));
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('palette')).toBeHidden();
    }

    // The search results: a project, an area, a note and a meeting.
    await page.goto('/search');
    for (const [type, text] of [
      ['project', SEED_ITEMS.covec],
      ['area', SEED_ITEMS.factoryIt],
      ['note', 'Kuvakemuistio'],
      ['meeting', 'Kuvakepalaveri'],
    ] as const) {
      await page.getByTestId('search-input').fill(text);
      const result = page.locator(`[data-testid="search-result"][data-type="${type}"]`).filter({ hasText: text }).first();
      record(type, 'search', await drawing(result.getByTestId('type-marker'), type, 'search'));
    }

    // Each type has one drawing everywhere, and no two types share one (trap T3).
    const one = new Map<ItemType, string>();
    for (const [type, places] of seen) {
      const drawings = new Set(places.values());
      expect(drawings.size, `${type}: the same drawing in ${[...places.keys()].join(', ')}`).toBe(1);
      one.set(type, [...drawings][0] ?? '');
    }
    expect(new Set(one.values()).size, 'five types, five drawings').toBe(ITEM_TYPES.length);
    expect([...seen.get('project')?.keys() ?? []].sort()).toEqual(['header', 'palette', 'pins', 'projects', 'search', 'tree']);

    // Not by colour alone: every type icon of the tree has the same colour.
    const colours = await tree.getByTestId('type-marker').evaluateAll((els) => [...new Set(els.map((e) => getComputedStyle(e).color))]);
    expect(colours).toHaveLength(1);
  });

  test('T-046 C2: each tab has an icon and its label; row actions are icon buttons with a name and a tooltip in the UI language', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.ids['covec']}`, 'fi');
    const fi = MESSAGES.fi;
    for (const [id, key] of [
      ['overview', 'project.tab.overview'],
      ['tasks', 'project.tab.tasks'],
      ['notes', 'project.tab.notes'],
      ['log', 'project.tab.log'],
      ['files', 'project.tab.files'],
    ] as const) {
      const tab = page.getByTestId(`item-tab-${id}`);
      await expect(tab, id).toHaveText(fi[key]);
      await expect(tab.locator('svg'), `${id}: one icon`).toHaveCount(1);
      await expect(tab.locator('svg'), `${id}: the icon is decoration`).toHaveAttribute('aria-hidden', 'true');
    }
    // The header's icon buttons: name and tooltip in Finnish, and in English after the switch.
    await expect(page.getByTestId('item-pin')).toHaveAccessibleName(fi['project.unpin']);
    await expect(page.getByTestId('item-pin')).toHaveAttribute('title', fi['project.unpin']);
    await expect(page.getByTestId('item-edit')).toHaveAttribute('title', fi['project.edit']);
    await expect(page.getByTestId('item-more')).toHaveAttribute('title', fi['item.more']);
    // Row actions of the Projects screen.
    await page.goto('/projects');
    const lines = page.getByTestId('folder-row').filter({ hasText: SEED_FOLDERS.lines });
    await expect(lines.getByTestId('folder-delete')).toHaveAccessibleName(fi['icon.folder.delete'].replace('{name}', SEED_FOLDERS.lines));
    await expect(lines.getByTestId('folder-delete')).toHaveAttribute('title', fi['icon.folder.delete'].replace('{name}', SEED_FOLDERS.lines));
    await expect(lines.getByTestId('order-up')).toHaveAttribute('title', fi['tree.order.upLabel'].replace('{name}', SEED_FOLDERS.lines));
    expect(await buttonProblems(page)).toEqual([]);
    await setLanguage(page, 'en');
    await expect(lines.getByTestId('folder-delete')).toHaveAttribute('title', en['icon.folder.delete'].replace('{name}', SEED_FOLDERS.lines));
    await page.goto(`/projects/${s.ids['covec']}`);
    await expect(page.getByTestId('item-pin')).toHaveAttribute('title', en['project.unpin']);
    // A labelled button of a form has no icon: the edit form and the create dialog.
    await page.getByTestId('item-edit').click();
    await expect(page.getByTestId('edit-save')).toBeVisible();
    expect(await buttonProblems(page)).toEqual([]);
    await expect(page.getByTestId('edit-save').locator('svg')).toHaveCount(0);
    await page.getByTestId('tree-new').click();
    await expect(page.getByTestId('create-dialog')).toBeVisible();
    expect(await buttonProblems(page)).toEqual([]);
  });

  test('T-046 C3: the header shows type, name, code, the status pill and the signal; pin and edit are icon buttons; "more" and the status menu work with the keyboard; an area has no pill', async ({ page, instance }) => {
    const s = await seeded(instance);
    // A project with an overdue task is flagged (spec § 7).
    const late = ItemWriteResponse.parse(await send(instance, 'POST', `/api/w/${s.w}/items`, { kind: 'project', name: 'Myöhässä', folderId: null })).item;
    await send(instance, 'POST', `/api/w/${s.w}/tasks`, { containerId: late.id, title: 'Myöhästynyt', dueDate: '2026-01-10' });
    const flagged = AttentionResponse.parse(await json(instance, `/api/w/${s.w}/attention`)).flagged.find((r) => r.containerId === late.id);
    if (!flagged) throw new Error('the project with an overdue task is not flagged');
    await openApp(page, instance, `/projects/${flagged.containerId}`);
    const header = page.getByTestId('item-header');
    await expect(header.getByTestId('type-marker')).toHaveAttribute('data-marker', 'project');
    await expect(header.getByTestId('item-name')).toHaveText(flagged.name);
    await expect(header.getByTestId('item-signal')).toHaveAttribute('data-level', flagged.level);
    await expect(header.getByTestId('item-signal').getByTestId('attention-mark')).toBeVisible();
    // The signal is text too, not a mark alone.
    await expect(header.getByTestId('item-signal-text')).toHaveText(en['attention.reason.overdue'].replace('{count}', '1'));
    // Five text buttons are gone: pin, edit and "more" are icon buttons.
    for (const id of ['item-pin', 'item-edit', 'item-more']) {
      await expect(header.getByTestId(id), id).toHaveText('');
      await expect(header.getByTestId(id).locator('svg'), id).toHaveCount(1);
    }
    await expect(page.getByTestId('item-move')).toHaveCount(0);

    // The covec project: its capture code, and the status menu with the keyboard.
    await page.goto(`/projects/${s.ids['covec']}`);
    await expect(header.getByTestId('item-capture-code')).toHaveText('#covec');
    const pill = header.getByTestId('item-status');
    const before = await header.getByTestId('item-status-text').getAttribute('data-status');
    await expect(pill).toHaveAccessibleName(`Status: ${en[`project.status.${before as 'active'}`]}`);
    await pill.focus();
    await page.keyboard.press('Space');
    const menu = page.getByTestId('item-status-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitemradio', { checked: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(pill).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Home');
    await expect(page.getByTestId('item-status-next')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByTestId('item-status-dropped')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByTestId('item-status-done')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(header.getByTestId('item-status-text')).toHaveAttribute('data-status', 'done');
    await expect(header.getByTestId('item-status-text')).toHaveText(en['project.status.done']);
    await expect(pill).toBeFocused();

    // "More" with the keyboard: Space opens, the arrows walk, Esc closes; the rows are move, change to area, trash.
    const more = header.getByTestId('item-more');
    await more.focus();
    await page.keyboard.press('Space');
    const moreMenu = page.getByTestId('item-more-menu');
    await expect(moreMenu.getByRole('menuitem')).toHaveText([en['project.move'], en['project.toArea'], en['project.trash.button']]);
    await expect(page.getByTestId('item-move')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('item-change-kind')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('item-move')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(moreMenu).toBeHidden();
    await expect(more).toBeFocused();
    // A click outside closes it.
    await more.click();
    await expect(moreMenu).toBeVisible();
    await page.getByTestId('item-status-line').click();
    await expect(moreMenu).toBeHidden();
    // Move from the menu works as before.
    await more.click();
    await page.getByTestId('item-move').click();
    await expect(page.getByTestId('item-move-select')).toBeFocused();
    await page.getByTestId('item-move-select').selectOption({ label: SEED_FOLDERS.empty });
    await expect(page.getByTestId('breadcrumb').getByTestId('breadcrumb-part').nth(1)).toHaveText(SEED_FOLDERS.empty);

    // An area: no status pill.
    await page.goto(`/areas/${s.ids['factoryIt']}`);
    await expect(header.getByTestId('item-name')).toHaveText(SEED_ITEMS.factoryIt);
    await expect(header.getByTestId('item-status')).toHaveCount(0);
    await header.getByTestId('item-more').click();
    await expect(page.getByTestId('item-change-kind')).toHaveText(en['project.toProject']);
  });

  test('T-046 C4: the progress bar counts the live top-level tasks that are not dropped; an item with none shows no bar; it follows a change', async ({ page, instance }) => {
    const s = await seeded(instance);
    const create = async (name: string) => ItemWriteResponse.parse(await send(instance, 'POST', `/api/w/${s.w}/items`, { kind: 'project', name, folderId: null })).item;
    const project = await create('Edistyvä projekti');
    const empty = await create('Tehtävätön projekti');
    const task = async (body: Record<string, unknown>) => TaskResponse.parse(await send(instance, 'POST', `/api/w/${s.w}/tasks`, { containerId: project.id, ...body })).task;
    // Trap T2: open, done and dropped tasks, a done subtask and a done task in the trash.
    const open = await task({ title: 'Auki' });
    await task({ title: 'Tehty 1', status: 'done' });
    await task({ title: 'Tehty 2', status: 'done' });
    await task({ title: 'Hylätty', status: 'dropped' });
    await task({ title: 'Alitehtävä', parentTaskId: open.id, status: 'done' });
    const trashed = await task({ title: 'Roskakoriin', status: 'done' });
    await send(instance, 'DELETE', `/api/w/${s.w}/tasks/${trashed.id}`, { expectedVersion: trashed.version }, 200);

    await openApp(page, instance, `/projects/${project.id}`);
    const progress = page.getByTestId('item-progress');
    await expect(progress.getByTestId('item-progress-text')).toHaveText('2 of 3 tasks done');
    const bar = progress.getByRole('progressbar');
    await expect(bar).toHaveAttribute('aria-valuenow', '2');
    await expect(bar).toHaveAttribute('aria-valuemax', '3');
    await expect(bar).toHaveAccessibleName(en['item.progress.label']);
    expect(await progress.getByTestId('item-progress-bar').evaluate((el) => el.style.width)).toBe('67%');

    // Another tab completes the open task: the header follows (live refresh of tasks).
    const current = TaskResponse.parse(await json(instance, `/api/w/${s.w}/tasks/${open.id}`)).task;
    await send(instance, 'PATCH', `/api/w/${s.w}/tasks/${open.id}`, { expectedVersion: current.version, status: 'done' }, 200);
    await expect(progress.getByTestId('item-progress-text')).toHaveText('3 of 3 tasks done');

    await setLanguage(page, 'fi');
    await expect(progress.getByTestId('item-progress-text')).toHaveText('3 / 3 tehtävää tehty');

    await page.goto(`/projects/${empty.id}`);
    await expect(page.getByTestId('item-name')).toHaveText('Tehtävätön projekti');
    await expect(page.getByTestId('item-progress')).toHaveCount(0);
  });

  for (const language of ['fi', 'en'] as const) {
    test(`T-046 C5: no button on any screen or item page is without an accessible name (${language})`, async ({ page, instance }) => {
      test.slow();
      const s = await seeded(instance);
      // Trap T1: every feature on, the one that is off by default too.
      await send(instance, 'PATCH', `/api/w/${s.w}/settings`, { expectedVersion: s.version, features: [...FEATURE_KEYS] }, 200);
      const notes = async (containerId: string, log = false) => NoteListResponse.parse(await json(instance, `/api/w/${s.w}/notes?containerId=${containerId}${log ? '&type=log' : ''}`)).notes;
      const reference = (await notes(s.ids['factoryIt'] ?? '')).find((n) => n.title === SEED_NOTES.reference)?.id;
      const log = (await notes(s.ids['covec'] ?? '', true)).find((n) => n.title === SEED_NOTES.logNewest)?.id;
      const install = (await notes(s.ids['covec'] ?? '')).find((n) => n.title === SEED_NOTES.install)?.id;
      const standaloneNote = NoteResponse.parse(await send(instance, 'POST', `/api/w/${s.w}/notes`, { type: 'note', title: 'Irrallinen', folderId: s.ids['folder.lines'] })).note.id;
      const standaloneMeeting = MeetingResponse.parse(await send(instance, 'POST', `/api/w/${s.w}/meetings/meetings`, { title: 'Irrallinen palaveri', folderId: null })).meeting.id;
      const projectMeeting = MeetingResponse.parse(await send(instance, 'POST', `/api/w/${s.w}/meetings/meetings`, { title: 'Projektin palaveri', containerId: s.ids['covec'] })).meeting.id;
      const seriesId = SeriesListResponse.parse(await json(instance, `/api/w/${s.w}/meetings/series`)).series.find((x) => x.name === SEED_MEETINGS.series)?.id;
      const seriesMeeting = SeriesDetailResponse.parse(await json(instance, `/api/w/${s.w}/meetings/series/${seriesId}`)).meetings.find((m) => m.date === SEED_MEETINGS.dates[2])?.id;
      const people = PeopleResponse.parse(await json(instance, `/api/w/${s.w}/people`));
      const person = people.people.find((p) => p.name === SEED_PEOPLE.supplierContact)?.id;
      const organization = people.organizations.find((o) => o.name === SEED_ORGANIZATIONS.supplier)?.id;
      const site = SitesResponse.parse(await json(instance, `/api/w/${s.w}/sites/all`)).sites.find((x) => x.name === SEED_SITES.main)?.id;
      const view = ViewsResponse.parse(await json(instance, `/api/w/${s.w}/views`)).views.find((v) => v.name === SEED_VIEWS.covecUrgent)?.id;
      const tag = TagsResponse.parse(await json(instance, `/api/w/${s.w}/tags`)).tags.find((x) => x.name === SEED_TAGS.urgent)?.id;
      const found = { reference, log, install, seriesId, seriesMeeting, person, organization, site, view, tag };
      for (const [key, value] of Object.entries(found)) if (!value) throw new Error(`seed: ${key}`);

      // Every screen of the navigation table, then one page of each row of the path table of T-044.
      const pages = [
        ...SCREENS.map((screen) => screen.path),
        ...['', '/tasks', '/notes', '/log', '/files'].map((tab) => `/projects/${s.ids['covec']}${tab}`),
        `/areas/${s.ids['factoryIt']}`,
        `/projects?folder=${s.ids['folder.lines']}`,
        `/notes/${reference}`,
        `/notes/${log}`,
        `/notes/${install}`,
        `/notes/${standaloneNote}`,
        `/meetings/${standaloneMeeting}`,
        `/meetings/${projectMeeting}`,
        `/meetings/${seriesMeeting}`,
        `/meetings/series/${seriesId}`,
        `/people/${person}`,
        `/organizations/${organization}`,
        `/sites/${site}`,
        '/journal/2026-01-14',
        `/tasks/views/${view}`,
        `/tasks/tags/${tag}`,
      ];
      await openApp(page, instance, '/', language);
      const problems: string[] = [];
      for (const path of pages) {
        await page.goto(path);
        await expect(page.locator('html')).toHaveAttribute('lang', language);
        await settle(page);
        for (const problem of await buttonProblems(page)) problems.push(`${path}: ${problem}`);
      }
      expect(problems).toEqual([]);
    });
  }
});
