// People and organizations in the client (task T-014 C2, O3; spec § 6 "People & organizations",
// § 6 Task editor "owner, waiting on", § 6.1 `w` "Set waiting (opens person picker)", § 5 "My
// tasks", "Waiting on others"; § 12.5 "Themes"). The instance is seeded: each workspace has the
// people, organizations and tasks of SEED_PEOPLE, SEED_ORGANIZATIONS and SEED_TASKS.
import type { Page } from '@playwright/test';
import { PeopleResponse, type Task, TaskResponse, TreeResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, SEED_ORGANIZATIONS, SEED_PEOPLE, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

/** Opens the app on the seeded workspace with every feature, in English. */
async function openApp(page: Page, instance: IsolatedInstance, path = '/'): Promise<void> {
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
}

async function workspaceId(instance: IsolatedInstance): Promise<string> {
  const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces: { id: string; settings: { name: string } | null }[] };
  const w = list.workspaces.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
  if (!w) throw new Error('seeded workspace missing');
  return w.id;
}

async function apiPeople(instance: IsolatedInstance): Promise<PeopleResponse> {
  return PeopleResponse.parse(await (await instance.api(`/api/w/${await workspaceId(instance)}/people`)).json());
}

async function apiTask(instance: IsolatedInstance, title: string): Promise<Task> {
  const w = await workspaceId(instance);
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  for (const containerId of [tree.inbox.id, ...tree.items.map((i) => i.id)]) {
    const { tasks } = (await (await instance.api(`/api/w/${w}/tasks?containerId=${containerId}`)).json()) as { tasks: Task[] };
    const found = tasks.find((t) => t.title === title);
    if (found) return TaskResponse.parse({ task: found }).task;
  }
  throw new Error(`no task ${title}`);
}

const personRow = (page: Page, name: string) => page.getByTestId('person-row').filter({ has: page.getByTestId('person-row-name').getByText(name, { exact: true }) });
const taskRow = (page: Page, title: string) => page.getByTestId('task-row').filter({ has: page.getByTestId('task-row-title').getByText(title, { exact: true }) });

test('T-051 C2: the person and organization pages have the breadcrumb as their only way back to People', async ({ page, instance }) => {
  await openApp(page, instance, '/people');
  const people = (url: URL) => url.pathname === '/people';
  const back = page.getByTestId('breadcrumb').getByRole('link', { name: en['nav.people'], exact: true });
  for (const [row, pageId] of [
    [personRow(page, SEED_PEOPLE.supplierContact).getByTestId('person-row-name'), 'person-page'],
    [page.getByTestId('organization-row-name').filter({ hasText: SEED_ORGANIZATIONS.supplier }), 'organization-page'],
  ] as const) {
    await row.click();
    const content = page.getByTestId(pageId);
    await expect(content).toBeVisible();
    await expect(page.getByTestId('people-back')).toHaveCount(0);
    await expect(content.locator('a[href$="/people"]')).toHaveCount(0);
    await back.click();
    await expect(page).toHaveURL(people);
  }
});

test.describe('C2: the screen creates, edits and lists people and organizations', () => {
  test('lists the seeded people and organizations; creates an organization and a person in it and one without; edits; filters; moves to the trash', async ({ page, instance }) => {
    await openApp(page, instance, '/people');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(en['nav.people']);
    const names = page.getByTestId('person-row-name');
    // Live people only, by name; "me" is marked.
    await expect(names).toHaveText([SEED_PEOPLE.contractorContact, SEED_PEOPLE.supplierContact, SEED_PEOPLE.colleague, SEED_PEOPLE.me, SEED_PEOPLE.loner]);
    await expect(personRow(page, SEED_PEOPLE.me)).toContainText(en['person.me']);
    await expect(personRow(page, SEED_PEOPLE.supplierContact).getByTestId('person-row-organization')).toHaveText(SEED_ORGANIZATIONS.supplier);
    await expect(page.getByTestId('organization-row-name')).toHaveText([SEED_ORGANIZATIONS.supplier, SEED_ORGANIZATIONS.team, SEED_ORGANIZATIONS.contractor]);

    // A new organization with a kind.
    await page.getByTestId('organization-new').click();
    await expect(page.getByTestId('organization-name')).toBeFocused();
    await page.keyboard.type('Uusi Konepaja "Ö" Oy');
    await page.getByTestId('organization-kind').selectOption('contractor');
    await page.getByTestId('organization-create').click();
    await expect(page.getByTestId('organization-row-name')).toContainText(['Uusi Konepaja "Ö" Oy']);
    await expect(page.getByTestId('organization-row').filter({ hasText: 'Uusi Konepaja' })).toContainText(en['organization.kind.contractor']);

    // A person in it, with every field.
    await page.getByTestId('person-new').click();
    const form = page.getByTestId('person-create-form');
    await expect(form.getByTestId('person-name')).toBeFocused();
    await page.keyboard.type('Aino Asentaja 🔧');
    await form.getByTestId('person-organization').selectOption({ label: 'Uusi Konepaja "Ö" Oy' });
    await form.getByTestId('person-role').fill('Asentaja');
    await form.getByTestId('person-phone').fill('+358 40 123 4567');
    await form.getByTestId('person-email').fill('aino@example.com');
    await form.getByTestId('person-notes').fill('Rivi yksi\nRivi kaksi');
    await form.getByTestId('person-create').click();
    await expect(form).toBeHidden();
    await expect(personRow(page, 'Aino Asentaja 🔧')).toContainText('Uusi Konepaja "Ö" Oy');
    // A person without an organization, created with the keyboard only.
    await page.getByTestId('person-new').click();
    await page.keyboard.type('Ilman Organisaatiota');
    await page.keyboard.press('Enter');
    await expect(personRow(page, 'Ilman Organisaatiota')).toBeVisible();
    await expect(personRow(page, 'Ilman Organisaatiota').getByTestId('person-row-organization')).toHaveCount(0);

    const stored = await apiPeople(instance);
    const aino = stored.people.find((p) => p.name === 'Aino Asentaja 🔧');
    expect(aino).toMatchObject({ role: 'Asentaja', phone: '+358 40 123 4567', email: 'aino@example.com', notes: 'Rivi yksi\nRivi kaksi' });
    expect(stored.organizations.find((o) => o.id === aino?.organizationId)?.name).toBe('Uusi Konepaja "Ö" Oy');
    expect(stored.people.find((p) => p.name === 'Ilman Organisaatiota')?.organizationId).toBeNull();

    // The filter matches names, organizations and roles.
    await page.getByTestId('people-filter').fill('konepaja');
    await expect(names).toHaveText(['Aino Asentaja 🔧', SEED_PEOPLE.supplierContact]);
    await page.getByTestId('people-filter').fill('');

    // Edit on the person's page; the change survives a reload.
    await personRow(page, 'Aino Asentaja 🔧').getByTestId('person-row-name').click();
    await expect(page.getByTestId('person-heading')).toHaveText('Aino Asentaja 🔧');
    await page.getByTestId('person-role').fill('Työnjohtaja');
    await page.getByTestId('person-organization').selectOption('');
    await page.getByTestId('person-save').click();
    await expect(page.getByTestId('person-saved')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('person-role')).toHaveValue('Työnjohtaja');
    await expect(page.getByTestId('person-organization')).toHaveValue('');

    // To the trash after a confirmation; Cancel has the focus first.
    await page.getByTestId('person-trash').click();
    const confirm = page.getByTestId('person-trash-confirm');
    await expect(confirm).toBeVisible();
    await expect(confirm.getByTestId('person-trash-confirm-cancel')).toBeFocused();
    await confirm.getByTestId('person-trash-confirm-yes').click();
    await expect(page).toHaveURL(/\/people$/);
    await expect(personRow(page, 'Aino Asentaja 🔧')).toHaveCount(0);
    expect((await apiPeople(instance)).people.find((p) => p.name === 'Aino Asentaja 🔧')?.deletedAt).not.toBeNull();

    // "Me" has no trash button.
    await personRow(page, SEED_PEOPLE.me).getByTestId('person-row-name').click();
    await expect(page.getByTestId('person-is-me')).toBeVisible();
    await expect(page.getByTestId('person-trash')).toHaveCount(0);

    // The organization page renames it and lists its people. T-051: the breadcrumb is the way back.
    await page.getByTestId('breadcrumb').getByRole('link', { name: en['nav.people'], exact: true }).click();
    await expect(page).toHaveURL(/\/people$/);
    await page.getByTestId('organization-row-name').filter({ hasText: SEED_ORGANIZATIONS.supplier }).click();
    await expect(page.getByTestId('organization-people')).toContainText(SEED_PEOPLE.supplierContact);
    await page.getByTestId('organization-name').fill('Esimerkki Konepaja Oyj');
    await page.getByTestId('organization-save').click();
    await expect(page.getByTestId('organization-heading')).toHaveText('Esimerkki Konepaja Oyj');
  });

  test.describe('a refused request', () => {
    test.use({ expectedConsoleErrors: /status of 400 \(Bad Request\)/ });

    test('an invalid email is refused by the server; the form keeps the text and says why', async ({ page, instance }) => {
      await openApp(page, instance, '/people');
      await page.getByTestId('person-new').click();
      await page.keyboard.type('Väärä Osoite');
      await page.getByTestId('person-email').fill('ei-osoitetta');
      await page.getByTestId('person-create').click();
      await expect(page.getByTestId('person-error')).toHaveText(en['workspace.error.invalid-input']);
      await expect(page.getByTestId('person-name')).toHaveValue('Väärä Osoite');
      expect((await apiPeople(instance)).people.some((p) => p.name === 'Väärä Osoite')).toBe(false);
    });
  });
});

test.describe('O3: owner and "waiting on" in the editor and with w in lists; my tasks and waiting on others', () => {
  test('w opens the person picker; choosing a person makes the task waiting and keeps its owner; the Overview lists move', async ({ page, instance }) => {
    await openApp(page, instance, '/');
    // The Overview: my tasks (by due date) and waiting on others.
    await expect(page.getByTestId('my-tasks-list-title').first()).toHaveText(SEED_TASKS.call);
    await expect(page.getByTestId('waiting-tasks-list-title')).toHaveText([SEED_TASKS.waiting]);
    await expect(page.getByTestId('waiting-tasks-list-row')).toContainText(SEED_PEOPLE.supplierContact);
    const ownerBefore = (await apiTask(instance, SEED_TASKS.call)).ownerPersonId;

    await page.keyboard.press('g');
    await page.keyboard.press('i');
    await expect(page).toHaveURL(/\/inbox$/);
    await page.keyboard.press('j');
    await expect(taskRow(page, SEED_TASKS.call)).toHaveAttribute('data-selected', 'true');
    await page.keyboard.press('w');
    const picker = page.getByTestId('task-waiting-picker');
    await expect(picker).toBeFocused();
    await expect(picker).toHaveValue('');
    await expect(page.getByTestId('task-waiting-picker-options')).toBeVisible();
    await page.keyboard.type('lissu');
    await expect(page.getByTestId('task-waiting-picker-option')).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(taskRow(page, SEED_TASKS.call)).toHaveAttribute('data-status', 'waiting');
    await expect(taskRow(page, SEED_TASKS.call).getByTestId('task-row-waiting')).toContainText(SEED_PEOPLE.contractorContact);
    await expect(page.getByTestId('task-waiting-since')).toBeVisible();
    await expect(picker).toHaveValue(SEED_PEOPLE.contractorContact);
    const after = await apiTask(instance, SEED_TASKS.call);
    expect(after).toMatchObject({ status: 'waiting', ownerPersonId: ownerBefore });

    // The owner picker: another owner; the waiting-on stays.
    await page.getByTestId('task-owner-picker').click();
    await page.keyboard.type('matti');
    await page.keyboard.press('Enter');
    const people = await apiPeople(instance);
    const matti = people.people.find((p) => p.name === SEED_PEOPLE.supplierContact);
    await expect.poll(async () => (await apiTask(instance, SEED_TASKS.call)).ownerPersonId).toBe(matti?.id);
    expect((await apiTask(instance, SEED_TASKS.call)).waitingPersonId).toBe(people.people.find((p) => p.name === SEED_PEOPLE.contractorContact)?.id);
    await page.keyboard.press('Escape');

    // The Overview follows: the call is no longer my task, and it waits on others after the seeded one.
    await page.keyboard.press('g');
    await page.keyboard.press('o');
    await expect(page.getByTestId('waiting-tasks-list-title')).toHaveText([SEED_TASKS.waiting, SEED_TASKS.call]);
    await expect(page.getByTestId('my-tasks-list-title')).not.toContainText([SEED_TASKS.call]);

    // The person's page lists the tasks they own and those that wait on them.
    await page.getByTestId('nav-people').click();
    await personRow(page, SEED_PEOPLE.supplierContact).getByTestId('person-row-name').click();
    await expect(page.getByTestId('person-owned-list-title')).toHaveText([SEED_TASKS.call, SEED_TASKS.backups]);
    await expect(page.getByTestId('person-waiting-list-title')).toHaveText([SEED_TASKS.waiting]);
  });

  test('the editor waits on an organization and clears who with None; a status change clears it too', async ({ page, instance }) => {
    await openApp(page, instance);
    await page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: SEED_ITEMS.covec }).click();
    await page.getByTestId('item-tab-tasks').click();
    await taskRow(page, SEED_TASKS.install).getByTestId('task-row-title').click();
    const picker = page.getByTestId('task-waiting-picker');
    await picker.click();
    await page.keyboard.type('sähkö');
    // The organization itself, not its person whose detail names it.
    await page.getByTestId('task-waiting-picker-option').filter({ has: page.getByText(SEED_ORGANIZATIONS.contractor, { exact: true }) }).click();
    await expect(taskRow(page, SEED_TASKS.install)).toHaveAttribute('data-status', 'waiting');
    await expect(taskRow(page, SEED_TASKS.install).getByTestId('task-row-waiting')).toContainText(SEED_ORGANIZATIONS.contractor);
    const contractor = (await apiPeople(instance)).organizations.find((o) => o.name === SEED_ORGANIZATIONS.contractor);
    await expect.poll(async () => (await apiTask(instance, SEED_TASKS.install)).waitingOrganizationId).toBe(contractor?.id);

    await picker.click();
    await page.getByTestId('task-waiting-picker-option').filter({ hasText: en['person.picker.none'] }).click();
    await expect(taskRow(page, SEED_TASKS.install).getByTestId('task-row-waiting')).toHaveCount(0);
    await expect(taskRow(page, SEED_TASKS.install)).toHaveAttribute('data-status', 'waiting');
    await page.getByTestId('task-status-doing').click();
    await expect(taskRow(page, SEED_TASKS.install)).toHaveAttribute('data-status', 'doing');
    await expect(page.getByTestId('task-waiting-since')).toHaveCount(0);
    await expect.poll(async () => (await apiTask(instance, SEED_TASKS.install)).waitingSince).toBeNull();
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`§ 12.5 Themes: the People screen, a person's page and the open pickers in ${scheme}: contrast at least 4.5:1, only token colours`, async ({ page, instance }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, instance, '/people');
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await page.getByTestId('person-new').click();
    await expect(page.getByTestId('person-create-form')).toBeVisible();
    const check = async (where: string, min: number) => {
      await page.mouse.move(0, 0);
      const result = await audit(page);
      expect(result.textElements, `${where}: text measured`).toBeGreaterThan(min);
      expect(result.lowContrast, `${scheme} ${where}: low contrast`).toEqual([]);
      expect(result.hardCoded, `${scheme} ${where}: colours outside the tokens`).toEqual([]);
    };
    await check('people screen', 30);
    await personRow(page, SEED_PEOPLE.supplierContact).getByTestId('person-row-name').click();
    await expect(page.getByTestId('person-owned-list-title')).toHaveText([SEED_TASKS.backups]);
    await page.getByTestId('person-trash').click();
    await check('person page with the trash confirmation', 20);
    await page.getByTestId('person-trash-confirm-cancel').click();
    await page.getByTestId('person-owned-list-title').click();
    await page.getByTestId('task-waiting-picker').click();
    await expect(page.getByTestId('task-waiting-picker-options')).toBeVisible();
    await check('editor with the person picker', 40);
  });
}
