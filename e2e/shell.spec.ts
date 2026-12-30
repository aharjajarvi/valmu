// T-009 C1: the shell regions are addressable by role or test ID (spec § 6, § 6.3, § 12.8).
// T-043 (`D-074`): the top bar, the navigation of seven entries with icons and two counts, the
// sidebar's parts, the screens that are not built, the empty states, and the date and version.
import type { Locator, Page } from '@playwright/test';
import { HealthResponse, TaskListResponse, TreeResponse, ViewsResponse, WorkspaceListResponse } from '@valmu/schema';
import { type IsolatedInstance, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { appReady, MESSAGES, NAV_SCREENS, openApp, openScreen, SCREENS, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;
const fi = MESSAGES.fi;

/** The controls of the top bar, in their order (T-043 C1). */
const TOP_BAR = ['workspace-header', 'capture-line', 'nav-search', 'theme-button', 'language-button', 'open-shortcuts', 'nav-settings'] as const;

/** Elements that are in the top bar or gone, never in the sidebar (T-043 trap T1). */
const NOT_IN_SIDEBAR = [...TOP_BAR, 'workspace-switcher', 'theme-select', 'language-select', 'today', 'server-version'] as const;

/** The test IDs of the top bar's children that hold a control, in document order. */
async function topBarOrder(page: Page): Promise<string[]> {
  return page.getByTestId('top-bar').evaluate((bar) =>
    Array.from(bar.querySelectorAll('[data-testid]'))
      .map((el) => el.getAttribute('data-testid') ?? '')
      .filter((id, i, all) => all.indexOf(id) === i),
  );
}

async function expectTopBar(page: Page, where: string): Promise<void> {
  const bar = page.getByTestId('top-bar');
  await expect(bar, where).toBeVisible();
  for (const id of TOP_BAR) await expect(bar.getByTestId(id), `${where}: ${id} in the top bar`).toBeVisible();
  const order = (await topBarOrder(page)).filter((id) => (TOP_BAR as readonly string[]).includes(id));
  expect(order, `${where}: order of the top bar`).toEqual([...TOP_BAR]);
  const sidebar = page.getByTestId('sidebar');
  for (const id of NOT_IN_SIDEBAR) await expect(sidebar.getByTestId(id), `${where}: ${id} in the sidebar`).toHaveCount(0);
}

test('T-009 C1: the shell regions are addressable by role and test ID', async ({ page, instance }) => {
  await openApp(page, instance, '/');
  await expect(page.getByRole('complementary', { name: en['shell.sidebar'] })).toBeVisible();
  await expect(page.getByTestId('sidebar')).toBeVisible();
  await expect(page.getByRole('navigation', { name: en['nav.label'] })).toBeVisible();
  await expect(page.getByRole('region', { name: en['shell.topBar'] })).toBeVisible();
  await expect(page.getByRole('region', { name: en['shell.captureLine'] })).toBeVisible();
  await expect(page.getByTestId('capture-line')).toBeVisible();
  await expect(page.getByRole('main')).toBeVisible();
  await expect(page.getByTestId('content')).toBeVisible();
  // The editor dialog is in the page and hidden while it has no content (T-053).
  await expect(page.getByTestId('editor-dialog')).toBeAttached();
  await expect(page.getByTestId('editor-dialog')).toBeHidden();
  for (const slot of ['needs-attention', 'pinned', 'folder-tree', 'tags']) {
    await expect(page.getByTestId('sidebar').getByTestId(slot)).toBeAttached();
  }
  await expect(page.getByTestId('top-bar').getByTestId('workspace-switcher')).toBeAttached();
  await expect(page.getByTestId('product-name')).toHaveText('Valmu');
});

test('T-051 C3: the arrow of the workspace switcher is an icon, not a text character', async ({ page, instance }) => {
  await openApp(page, instance, '/');
  const button = page.getByTestId('workspace-switcher-button');
  const arrow = button.getByTestId('workspace-switcher-arrow');
  await expect(arrow).toBeVisible();
  expect(await arrow.evaluate((el) => el.tagName.toLowerCase())).toBe('svg');
  await expect(arrow).toHaveAttribute('aria-hidden', 'true');
  // The button's only text is the workspace's name.
  await expect(button).toHaveText(WORKSPACE_NAMES[0] ?? '');
  expect(await button.textContent()).toBe(WORKSPACE_NAMES[0] ?? '');
});

test('T-043 C1: on every screen the top bar holds the switcher, capture line, search, theme, language, shortcut help and Settings; the sidebar none of them', async ({ page, instance }) => {
  await openApp(page, instance, '/');
  for (const screen of SCREENS) {
    await openScreen(page, screen);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(en[screen.label]);
    await expectTopBar(page, screen.id);
  }
  // The icon buttons have an accessible name and a tooltip in the UI language.
  const bar = page.getByTestId('top-bar');
  await expect(bar.getByTestId('nav-search')).toHaveAccessibleName(en['nav.search']);
  await expect(bar.getByTestId('nav-search')).toHaveAttribute('title', en['nav.search']);
  await expect(bar.getByTestId('open-shortcuts')).toHaveAccessibleName(en['shortcuts.title']);
  await expect(bar.getByTestId('nav-settings')).toHaveAccessibleName(en['nav.settings']);
  await expect(bar.getByTestId('workspace-header-name')).toHaveText(WORKSPACE_NAMES[0] ?? '');
  // Each control works from the top bar.
  await bar.getByTestId('nav-search').click();
  await expect(page).toHaveURL((url) => url.pathname === '/search');
  await bar.getByTestId('nav-settings').click();
  await expect(page).toHaveURL((url) => url.pathname === '/settings');
  await bar.getByTestId('open-shortcuts').click();
  await expect(page.getByRole('dialog', { name: en['shortcuts.title'] })).toBeVisible();
});

test.describe('T-043 C2', () => {
  test.use({ locale: 'en-US', colorScheme: 'light' });

  test('T-067 C1: the theme button opens a list of system, light and dark, its icon and name state the setting, and the choice is kept after a reload', async ({ page, instance }) => {
    await openApp(page, instance, '/');
    const button = page.getByTestId('top-bar').getByTestId('theme-button');
    const html = page.locator('html');
    const steps = [
      { setting: 'system', label: 'settings.theme.system', icon: 'lucide-monitor', theme: 'light' },
      { setting: 'light', label: 'settings.theme.light', icon: 'lucide-sun', theme: 'light' },
      { setting: 'dark', label: 'settings.theme.dark', icon: 'lucide-moon', theme: 'dark' },
    ] as const;
    const menu = page.getByTestId('theme-menu');
    for (const [i, step] of steps.entries()) {
      if (i > 0) {
        await button.click();
        await expect(menu.getByRole('menuitemradio')).toHaveText(steps.map((s) => en[s.label]));
        await expect(menu.locator('[aria-checked="true"]')).toHaveText(en[steps[i - 1]?.label ?? 'settings.theme.system']);
        await menu.getByTestId(`theme-option-${step.setting}`).click();
        await expect(menu).toHaveCount(0);
      }
      await expect(button).toHaveAttribute('data-setting', step.setting);
      const name = en['shell.theme'].replace('{setting}', en[step.label]);
      await expect(button).toHaveAccessibleName(name);
      await expect(button).toHaveAttribute('title', name);
      await expect(button.locator('svg')).toHaveClass(new RegExp(`\\b${step.icon}\\b`));
      await expect(html).toHaveAttribute('data-theme', step.theme);
    }
    await page.reload();
    await appReady(page);
    await expect(button).toHaveAttribute('data-setting', 'dark');
    await expect(html).toHaveAttribute('data-theme', 'dark');
    // With the keyboard: the list opens on the choice in use, Esc and a click outside close it without a change.
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(menu.getByTestId('theme-option-dark')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(button).toBeFocused();
    await button.click();
    await page.getByRole('main').click({ position: { x: 5, y: 5 } });
    await expect(menu).toHaveCount(0);
    await expect(button).toHaveAttribute('data-setting', 'dark');
    await button.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await expect(button).toHaveAttribute('data-setting', 'system');
    // After a choice the button does not keep the focus, so the keys of a list work at once.
    await expect(button).not.toBeFocused();
    await expect(html).toHaveAttribute('data-theme', 'light');
  });

  test('the language button shows FI or EN, switches the language without a reload, and the choice is kept after a reload', async ({ page, instance }) => {
    await openApp(page, instance, '/tasks');
    const button = page.getByTestId('top-bar').getByTestId('language-button');
    await expect(button).toHaveText('EN');
    await expect(button).toHaveAttribute('data-setting', 'auto');
    await expect(button).toHaveAccessibleName(en['shell.language'].replace('{language}', en['settings.language.en']));
    await page.evaluate(() => {
      (window as unknown as { noReload: boolean }).noReload = true;
    });
    await button.click();
    const menu = page.getByTestId('language-menu');
    await expect(menu.getByRole('menuitemradio')).toHaveText([en['settings.language.auto'], en['settings.language.fi'], en['settings.language.en']]);
    await expect(menu.getByTestId('language-option-auto')).toHaveAttribute('aria-checked', 'true');
    await menu.getByTestId('language-option-fi').click();
    await expect(menu).toHaveCount(0);
    await expect(button).toHaveText('FI');
    await expect(page.locator('html')).toHaveAttribute('lang', 'fi');
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(fi['nav.tasks']);
    await expect(button).toHaveAccessibleName(fi['shell.language'].replace('{language}', fi['settings.language.fi']));
    expect(await page.evaluate(() => (window as unknown as { noReload?: boolean }).noReload)).toBe(true);
    // Esc closes the list without a change.
    await button.click();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    await page.reload();
    await appReady(page);
    await expect(button).toHaveText('FI');
    await expect(button).toHaveAttribute('data-setting', 'fi');
    await setLanguage(page, '');
    await expect(button).toHaveText('EN');
  });
});

interface Seeded {
  w: string;
  inbox: string;
  item(name: string): string;
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seed: workspace');
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  return {
    w,
    inbox: tree.inbox.id,
    item: (name) => tree.items.find((i) => i.name === name)?.id ?? '',
  };
}

async function openInboxTasks(instance: IsolatedInstance, s: Seeded) {
  const tasks = TaskListResponse.parse(await (await instance.api(`/api/w/${s.w}/tasks?containerId=${s.inbox}`)).json()).tasks;
  return tasks.filter((t) => t.status === 'todo' || t.status === 'doing' || t.status === 'waiting');
}

async function flaggedCount(instance: IsolatedInstance, s: Seeded): Promise<number> {
  const body = (await (await instance.api(`/api/w/${s.w}/attention`)).json()) as { flagged: unknown[] };
  return body.flagged.length;
}

test('T-043 C3: the navigation is exactly seven entries with icons; Overview counts the projects that need attention, Inbox its open tasks; a zero is not shown', async ({ page, instance }) => {
  const s = await seeded(instance);
  // Trap T4: a project with two overdue tasks needs attention, so the Overview count is not zero.
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${s.w}/tree`)).json());
  const project = tree.items.find((i) => i.kind === 'project');
  if (!project) throw new Error('seed: a project');
  for (const dueDate of ['2026-01-12', '2026-01-13']) {
    const res = await instance.api(`/api/w/${s.w}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ containerId: project.id, title: `Myöhässä ${dueDate}`, dueDate }),
    });
    expect(res.status).toBe(201);
  }
  await openApp(page, instance, '/');
  const nav = page.getByRole('navigation', { name: en['nav.label'] });
  const entries = nav.getByTestId(/^nav-(?!count-)/);
  await expect(entries).toHaveCount(7);
  expect(NAV_SCREENS.map((x) => x.id)).toEqual(['overview', 'inbox', 'tasks', 'calendar', 'meetings', 'journal', 'people']);
  for (const [i, screen] of NAV_SCREENS.entries()) {
    const link = entries.nth(i);
    await expect(link).toHaveAttribute('data-testid', `nav-${screen.id}`);
    await expect(link.locator('span').first()).toHaveText(en[screen.label]);
    await expect(link.locator('svg.lucide')).toHaveCount(1);
  }
  const attention = await flaggedCount(instance, s);
  expect(attention).toBeGreaterThan(0);
  await expect(page.getByTestId('nav-count-overview')).toHaveText(`${attention}${en['shell.count.attention'].replace('{count}', String(attention))}`);
  const open = await openInboxTasks(instance, s);
  expect(open.length).toBeGreaterThan(0);
  const inboxLabel = en['shell.count.inbox'].replace('{count}', String(open.length));
  await expect(page.getByTestId('nav-count-inbox')).toHaveText(`${open.length}${inboxLabel}`);
  await expect(page.getByTestId('nav-count-inbox')).toHaveAttribute('title', inboxLabel);
  // Only the two entries have a count.
  await expect(nav.getByTestId(/^nav-count-/)).toHaveCount(2);

  // Emptied, the Inbox shows no count (not "0").
  for (let left = await openInboxTasks(instance, s); left.length > 0; left = await openInboxTasks(instance, s)) {
    const top = left.find((t) => t.parentTaskId === null) ?? left[0];
    if (!top) break;
    const del = await instance.api(`/api/w/${s.w}/tasks/${top.id}`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expectedVersion: top.version }) });
    expect(del.status).toBe(200);
  }
  await expect(page.getByTestId('nav-count-inbox')).toHaveCount(0);
  await expect(page.getByTestId('nav-inbox')).toHaveText(en['nav.inbox']);
  await expect(page.getByTestId('nav-count-overview')).toBeVisible();
});

test('T-043 C4: pinned views under Tasks, Trash at the foot, the heading "Projects" opens the Projects screen, the filter button, and the tag list closed until opened', async ({ page, instance }) => {
  await openApp(page, instance, '/');
  const sidebar = page.getByTestId('sidebar');
  // Pinned views are inside the entry of Tasks, right under its link.
  const tasksEntry = page.getByRole('navigation', { name: en['nav.label'] }).getByRole('listitem').filter({ has: page.getByTestId('nav-tasks') });
  await expect(tasksEntry.getByTestId('pinned-view').first()).toBeVisible();
  const viewBox = await tasksEntry.getByTestId('pinned-view').first().boundingBox();
  const tasksBox = await page.getByTestId('nav-tasks').boundingBox();
  const calendarBox = await page.getByTestId('nav-calendar').boundingBox();
  expect(viewBox && tasksBox && calendarBox && viewBox.y > tasksBox.y && viewBox.y < calendarBox.y).toBe(true);

  // Trash is the last element of the sidebar, below the tree and the tag list.
  const lastTestId = await sidebar.evaluate((el) => Array.from(el.querySelectorAll('[data-testid]')).at(-1)?.getAttribute('data-testid'));
  expect(lastTestId).toBe('nav-trash');
  const trashBox = await sidebar.getByTestId('nav-trash').boundingBox();
  const tagsBox = await sidebar.getByTestId('sidebar-tags').boundingBox();
  expect(trashBox && tagsBox && trashBox.y > tagsBox.y).toBe(true);
  await sidebar.getByTestId('nav-trash').click();
  await expect(page).toHaveURL((url) => url.pathname === '/trash');

  // The heading "Projects" opens the Projects screen.
  const heading = sidebar.getByRole('heading', { name: new RegExp(`^${en['nav.projects']}`) });
  await expect(heading.getByTestId('nav-projects')).toBeVisible();
  await heading.getByTestId('nav-projects').click();
  await expect(page).toHaveURL((url) => url.pathname === '/projects');
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(en['nav.projects']);

  // The name and type filters open from the filter button and stay open while a filter is set.
  const toggle = sidebar.getByTestId('tree-filter-toggle');
  await expect(toggle).toHaveAccessibleName(en['shell.treeFilters']);
  await expect(sidebar.getByTestId('tree-filters')).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(sidebar.getByTestId('tree-filter')).toBeVisible();
  await expect(sidebar.getByTestId('type-filter')).toBeVisible();
  await sidebar.getByTestId('type-filter-area').click();
  await toggle.click();
  await expect(sidebar.getByTestId('tree-filters')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await sidebar.getByTestId('type-filter-all').click();
  await sidebar.getByTestId('tree-filter').fill('zzz');
  await toggle.click();
  await expect(sidebar.getByTestId('tree-filters')).toBeVisible();
  await sidebar.getByTestId('tree-filter').fill('');
  await toggle.click();
  await expect(sidebar.getByTestId('tree-filters')).toHaveCount(0);

  // The tag list is closed until the user opens it; the choice is kept after a reload.
  const tagsToggle = sidebar.getByTestId('sidebar-tags-toggle');
  await expect(tagsToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(sidebar.getByTestId('sidebar-tag')).toHaveCount(0);
  await tagsToggle.click();
  await expect(sidebar.getByTestId('sidebar-tag').first()).toBeVisible();
  await page.reload();
  await appReady(page);
  await expect(sidebar.getByTestId('sidebar-tag').first()).toBeVisible();
  await expect(tagsToggle).toHaveAttribute('aria-expanded', 'true');
  await tagsToggle.click();
  await expect(sidebar.getByTestId('sidebar-tag')).toHaveCount(0);
  await page.reload();
  await appReady(page);
  await expect(tagsToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(sidebar.getByTestId('sidebar-tag')).toHaveCount(0);
});

const NOT_BUILT = SCREENS.filter((s) => !s.built);

test('T-043 C5: Gantt, Time journal, Ideas & investments, Proposals and Daily summary have no entry and no "go to" shortcut; each address says that the feature is not in this version', async ({ page, instance }) => {
  // Trap T2: `openApp` opens the seeded workspace that has every feature on.
  expect(NOT_BUILT.map((x) => x.id)).toEqual(['gantt', 'time', 'ideas', 'proposals', 'summary']);
  await openApp(page, instance, '/settings');
  const features = (await (await instance.api(`/api/w/${(await seeded(instance)).w}/settings`)).json()) as { workspace: { settings: { features: string[] } } };
  for (const f of ['schedule', 'time-journal', 'ideas', 'investment-plan', 'reminders']) expect(features.workspace.settings.features).toContain(f);

  for (const screen of NOT_BUILT) await expect(page.getByTestId(`nav-${screen.id}`)).toHaveCount(0);
  // No "go to" key: `g h` (Time journal) and `g s` (Daily summary) stay on the page.
  for (const key of ['h', 's']) {
    await page.keyboard.press('g');
    await page.keyboard.press(key);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(en['nav.settings']);
    expect(new URL(page.url()).pathname).toBe('/settings');
  }
  // A built screen's key still works.
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await expect(page).toHaveURL((url) => url.pathname === '/tasks');
  // Not in the help overlay.
  await page.keyboard.press('?');
  const help = page.getByRole('dialog', { name: en['shortcuts.title'] });
  await expect(help.getByTestId('shortcut-goto.tasks')).toBeVisible();
  for (const id of ['goto.time', 'goto.summary']) await expect(help.getByTestId(`shortcut-${id}`)).toHaveCount(0);
  for (const label of NOT_BUILT.map((x) => en[x.label])) await expect(help).not.toContainText(label);
  await page.keyboard.press('Escape');
  // Not in the command palette's screens.
  await page.keyboard.press('Control+k');
  const input = page.getByTestId('palette-input');
  const screenOptions = page.getByTestId('palette-option').and(page.locator('[data-kind="screen"]'));
  await input.fill(en['nav.calendar']);
  await expect(screenOptions).toContainText([en['nav.calendar']]);
  for (const screen of NOT_BUILT) {
    await input.fill(en[screen.label]);
    await expect(screenOptions).toHaveCount(0);
  }
  await page.keyboard.press('Escape');

  for (const screen of NOT_BUILT) {
    await page.goto(screen.path);
    await appReady(page);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(en[screen.label]);
    await expect(page.getByTestId('not-in-version')).toHaveText(en['shell.notInVersion']);
    await expect(page.getByTestId('feature-off')).toHaveCount(0);
  }
});

/** Checks one empty state: its heading, its sentence, and its action when it has one. */
async function expectEmpty(place: Locator, heading: string, text: string, action?: Locator): Promise<void> {
  await expect(place).toBeVisible();
  await expect(place).toHaveAttribute('data-empty-state', '');
  await expect(place.getByRole('heading')).toHaveText(heading);
  await expect(place.getByTestId('empty-state-text')).toHaveText(text);
  if (action) await expect(action).toBeVisible();
}

test.describe('T-043 C6: empty states', () => {
  // Trap T3: a new workspace without seed rows (the first start, preset `everything`), and a project created in the test.
  test.use({ instanceOptions: { empty: true } });

  test('every built screen and every project tab without rows shows a heading, a sentence and its create action', async ({ page, instance }) => {
    await page.goto('/');
    await page.getByLabel(en['firstStart.nameLabel']).fill('Tyhjä');
    await page.getByTestId('first-start-create').click();
    await appReady(page);
    const main = page.getByRole('main');
    const capture = page.getByTestId('capture-input');

    await page.getByTestId('nav-inbox').click();
    const inbox = main.getByTestId('task-empty');
    await expectEmpty(inbox, en['empty.inbox.heading'], en['empty.inbox.text'], inbox.getByTestId('empty-capture'));
    await inbox.getByTestId('empty-capture').click();
    await expect(capture).toBeFocused();

    await page.getByTestId('nav-tasks').click();
    const grid = main.getByTestId('grid-empty');
    await expectEmpty(grid, en['empty.tasks.heading'], en['empty.tasks.text'], grid.getByTestId('empty-capture'));
    await grid.getByTestId('empty-capture').click();
    await expect(capture).toBeFocused();
    // One task; the built-in view "Waiting on others" lets none through: "No task matches the filter", with "Clear the filter".
    await capture.fill('Ensimmäinen tehtävä');
    await capture.press('Enter');
    await expect(main.getByTestId('grid-empty')).toHaveCount(0);
    const w = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces[0]?.id ?? '';
    const views = ViewsResponse.parse(await (await instance.api(`/api/w/${w}/views`)).json()).views;
    const waiting = views.find((v) => v.builtinKey === 'waiting');
    if (!waiting) throw new Error('the built-in view "waiting"');
    await page.goto(`/tasks/views/${waiting.id}`);
    await appReady(page);
    await expectEmpty(grid, en['empty.tasksFilter.heading'], en['empty.tasksFilter.text'], grid.getByTestId('empty-clear-filter'));
    await grid.getByTestId('empty-clear-filter').click();
    await expect(main.getByTestId('grid-empty')).toHaveCount(0);
    await expect(page.getByTestId('grid-count')).toContainText('1');

    await page.getByTestId('nav-meetings').click();
    const meetings = main.getByTestId('series-empty');
    await expectEmpty(meetings, en['empty.meetings.heading'], en['empty.meetings.text'], meetings.getByTestId('empty-series-new'));
    await meetings.getByTestId('empty-series-new').click();
    await expect(main.getByTestId('series-new-name')).toBeFocused();

    await page.getByTestId('nav-people').click();
    const people = main.getByTestId('people-empty');
    await expectEmpty(people, en['empty.people.heading'], en['empty.people.text'], people.getByTestId('empty-person-new'));

    await page.getByTestId('nav-trash').click();
    await expectEmpty(main.getByTestId('trash-empty'), en['empty.trash.heading'], en['empty.trash.text']);

    await page.getByTestId('nav-search').click();
    await expectEmpty(main.getByTestId('search-empty'), en['empty.search.heading'], en['empty.search.text']);

    await page.getByTestId('nav-overview').click();
    await page.getByTestId('overview-sites-open').click();
    const sites = main.getByTestId('site-visit-empty');
    await expectEmpty(sites, en['empty.sites.heading'], en['empty.sites.text'], sites.getByTestId('site-visit-settings'));
    await expect(sites.getByTestId('site-visit-settings')).toHaveAttribute('href', '/settings/sites');

    await page.getByTestId('nav-projects').click();
    const projects = main.getByTestId('projects-empty');
    await expectEmpty(projects, en['empty.projects.heading'], en['empty.projects.text'], projects.getByTestId('empty-project-new'));
    await projects.getByTestId('empty-project-new').click();
    const form = page.getByTestId('create-dialog');
    await expect(form.getByTestId('create-name')).toBeFocused();
    await form.getByTestId('create-name').fill('Tyhjä projekti');
    await form.getByTestId('create-submit').click();
    await expect(page.getByTestId('item-name')).toHaveText('Tyhjä projekti');

    // The tabs of the new project.
    await page.getByTestId('item-tab-tasks').click();
    const tasks = main.getByTestId('task-empty');
    await expectEmpty(tasks, en['empty.tabTasks.heading'], en['empty.tabTasks.text'], tasks.getByTestId('empty-task-new'));
    await page.getByTestId('item-tab-notes').click();
    const notes = main.getByTestId('notes-empty');
    await expectEmpty(notes, en['empty.tabNotes.heading'], en['empty.tabNotes.text'], notes.getByTestId('empty-note-new'));
    await page.getByTestId('item-tab-log').click();
    const log = main.getByTestId('log-empty');
    await expectEmpty(log, en['empty.tabLog.heading'], en['empty.tabLog.text'], log.getByTestId('empty-log-new'));
    await page.getByTestId('item-tab-files').click();
    const files = main.getByTestId('files-empty');
    await expectEmpty(files, en['empty.tabFiles.heading'], en['empty.tabFiles.text'], files.getByTestId('empty-files-add'));
    // The tab's create action works from the empty state.
    await page.getByTestId('item-tab-log').click();
    await log.getByTestId('empty-log-new').click();
    await expect(main.getByTestId('log-entry')).toHaveCount(1);
    await expect(main.getByTestId('log-empty')).toHaveCount(0);
  });
});

test('T-043 C7: no Site visit entry; the Overview widget heading opens it; date and ISO week on the Overview heading line; the version only in Settings → Status', async ({ page, instance }) => {
  await openApp(page, instance, '/');
  await expect(page.getByTestId('nav-site-visit')).toHaveCount(0);
  // The isolated instance's fixed clock is 2026-01-15T09:00:00Z: ISO week 3.
  const heading = page.getByRole('main').getByRole('heading', { level: 1, name: en['nav.overview'] });
  const line = heading.locator('xpath=..');
  await expect(line.getByTestId('today')).toHaveText('15 Jan 2026 · week 3');
  await expect(page.getByTestId('sidebar').getByTestId('today')).toHaveCount(0);

  const widget = page.getByTestId('overview-sites');
  await expect(widget.getByRole('heading').getByTestId('overview-sites-open')).toHaveText(en['overview.sites.title']);
  await widget.getByTestId('overview-sites-open').click();
  await expect(page).toHaveURL((url) => url.pathname === '/site-visit');
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(en['nav.siteVisit']);

  const health = HealthResponse.parse(await (await instance.api('/api/health')).json());
  for (const region of ['sidebar', 'top-bar']) await expect(page.getByTestId(region)).not.toContainText(health.version);
  await expect(page.getByTestId('server-version')).toHaveCount(0);
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-nav-status').click();
  await expect(page.getByTestId('status-app-version')).toContainText(health.version);
});
