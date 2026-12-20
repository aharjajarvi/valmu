// Sites and locations over HTTP (task T-013 C1, C2, C3; spec UC6, UC32, § 12.5 "API / integration":
// every endpoint with valid and invalid input, optimistic locking, soft delete, audit log, workspace
// isolation; "Feature toggles"). Also T-012 O7 (`+site` in capture) and O10 (no capture code of
// digits only). The seed (packages/testkit/src/seed.ts, `SEED_SITES`) has, in the workspace with
// every default feature: Pohjala (`pj`, the default site of Energiamittaus, with locations),
// Kivilahti (`kl`), Kivikoski (no code), Vanha tehdas (`vt`, archived, with an open task) and a site
// in the trash; the open tasks of Pohjala are in two projects (trap T1).
import path from 'node:path';
import {
  type ApiErrorBody,
  CaptureResponse,
  type ContainerItem,
  FeatureRowsResponse,
  ItemWriteResponse,
  LocationResponse,
  type Site,
  SiteResponse,
  SitesResponse,
  SiteTasksResponse,
  type Task,
  TaskListResponse,
  TaskResponse,
  TrashListResponse,
  TreeResponse,
  WorkspaceListResponse,
  WorkspaceResponse,
} from '@valmu/schema';
import {
  dumpDatabaseFile,
  isErrorLine,
  type IsolatedInstance,
  openEventStream,
  SEED_ITEMS,
  SEED_LOCATIONS,
  SEED_SITE_TASKS,
  SEED_SITES,
  SEED_TASKS,
  startIsolatedInstance,
  WORKSPACE_NAMES,
} from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const NOW = '2026-01-15T09:00:00.000Z';
const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

interface Ctx {
  instance: IsolatedInstance;
  /** The seeded workspace with every default feature (`sites` on). */
  w: string;
  /** A seeded workspace without optional features. */
  plain: string;
  inbox: string;
  covec: string;
  energy: string;
  factoryIt: string;
  site: (name: string) => Promise<Site>;
}

async function setup(env: Record<string, string> = {}): Promise<Ctx> {
  const instance = await startIsolatedInstance({ workspaces: 2, env });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  const plain = list.find((x) => x.settings?.name !== WORKSPACE_NAMES[0])?.id;
  if (!w || !plain) throw new Error('seed: workspaces');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body);
  const item = (name: string) => {
    const found = tree.items.find((i) => i.name === name);
    if (!found) throw new Error(`no ${name}`);
    return found.id;
  };
  const ctx: Ctx = {
    instance,
    w,
    plain,
    inbox: tree.inbox.id,
    covec: item(SEED_ITEMS.covec),
    energy: item(SEED_ITEMS.energy),
    factoryIt: item(SEED_ITEMS.factoryIt),
    site: async (name) => {
      const found = (await all(ctx)).sites.find((s) => s.name === name);
      if (!found) throw new Error(`no site ${name}`);
      return found;
    },
  };
  return ctx;
}

async function all(ctx: Ctx, w = ctx.w) {
  const res = await call(ctx.instance, 'GET', `/api/w/${w}/sites/all`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return SitesResponse.parse(res.body);
}

async function ok<T>(ctx: Ctx, method: string, urlPath: string, body: unknown, parse: { parse(v: unknown): T }, status = 200): Promise<T> {
  const res = await call(ctx.instance, method, `/api/w/${ctx.w}${urlPath}`, body);
  expect(res.status, `${method} ${urlPath}: ${JSON.stringify(res.body)}`).toBe(status);
  return parse.parse(res.body);
}

async function refused(ctx: Ctx, method: string, urlPath: string, body: unknown, w = ctx.w): Promise<[number, string]> {
  const res = await call<ApiErrorBody>(ctx.instance, method, `/api/w/${w}${urlPath}`, body);
  return [res.status, res.body.error];
}

async function tasksOf(ctx: Ctx, containerId: string, w = ctx.w): Promise<Task[]> {
  return TaskListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${w}/tasks?containerId=${containerId}`)).body).tasks;
}

async function task(ctx: Ctx, containerId: string, title: string): Promise<Task> {
  const found = (await tasksOf(ctx, containerId)).find((t) => t.title === title);
  if (!found) throw new Error(`no task ${title}`);
  return found;
}

async function getTask(ctx: Ctx, id: string): Promise<Task> {
  return TaskResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tasks/${id}`)).body).task;
}

async function newTask(ctx: Ctx, body: Record<string, unknown>): Promise<Task> {
  return ok(ctx, 'POST', '/tasks', body, TaskResponse, 201).then((r) => r.task);
}

async function item(ctx: Ctx, id: string): Promise<ContainerItem> {
  return ItemWriteResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/items/${id}`)).body).item;
}

async function setFeatures(ctx: Ctx, features: string[], w = ctx.w) {
  const current = WorkspaceResponse.parse((await call(ctx.instance, 'GET', `/api/w/${w}/settings`)).body).workspace.settings;
  const res = await call(ctx.instance, 'PATCH', `/api/w/${w}/settings`, { expectedVersion: current?.version, features });
  expect(res.status).toBe(200);
}

const file = (ctx: Ctx) => path.join(ctx.instance.dataDir, ctx.w, 'data.db');
const titles = (tasks: Task[]) => tasks.map((t) => t.title);
const health = async (ctx: Ctx) => (await call<{ invariants: { ok: boolean } }>(ctx.instance, 'GET', '/api/health')).body.invariants.ok;

/** The summary codes of the audit rows of one row, in version order. */
function history(ctx: Ctx, id: string): string[] {
  const audit = dumpDatabaseFile(file(ctx)).tables['audit_log'];
  if (!audit) throw new Error('no audit_log');
  const col = (name: string) => audit.columns.indexOf(name);
  return audit.rows
    .filter((r) => r[col('entity_id')] === `'${id}'`)
    .sort((a, b) => Number(a[col('version_no')]) - Number(b[col('version_no')]))
    .map((r) => String(r[col('summary_code')]).replace(/'/g, ''));
}

describe('sites and locations (T-013)', () => {
  it('lists the live sites in manual order with what uses them, archived ones included, and the locations of each', async () => {
    const ctx = await setup();
    const { sites, locations } = await all(ctx);
    expect(sites.map((s) => s.name)).toEqual([SEED_SITES.main, SEED_SITES.second, SEED_SITES.similar, SEED_SITES.archived]);
    const main = sites[0];
    expect(main).toMatchObject({ captureCode: 'pj', archivedAt: null, usage: { tasks: 3, openTasks: 2, projects: 1, locations: 3 } });
    expect(sites.find((s) => s.name === SEED_SITES.archived)?.archivedAt).toBe(NOW);
    expect(locations.filter((l) => l.siteId === main?.id).map((l) => [l.name, l.archivedAt !== null])).toEqual([
      [SEED_LOCATIONS.first, false],
      [SEED_LOCATIONS.second, false],
      [SEED_LOCATIONS.archived, true],
    ]);
    expect(locations.map((l) => l.name)).not.toContain(SEED_LOCATIONS.trashed);
  });

  it('creates, renames and archives a site through the write path, with history and a change event; refuses bad input and a taken code', async () => {
    const ctx = await setup();
    const stream = await openEventStream(ctx.instance);
    try {
      const created = await ok(ctx, 'POST', '/sites/sites', { name: '  Uusi "Ö" 🏭 ', captureCode: 'UU' }, SiteResponse, 201).then((r) => r.site);
      expect(created).toMatchObject({ name: 'Uusi "Ö" 🏭', captureCode: 'uu', archivedAt: null, version: 1 });
      expect(await stream.next((e) => e.entity === 'site' && e.ids.includes(created.id))).toMatchObject({ op: 'create', workspaceId: ctx.w });
      expect((await all(ctx)).sites.at(-1)?.id).toBe(created.id);
      const renamed = await ok(ctx, 'PATCH', `/sites/sites/${created.id}`, { expectedVersion: 1, name: 'Uusi nimi' }, SiteResponse).then((r) => r.site);
      const archived = await ok(ctx, 'PATCH', `/sites/sites/${created.id}`, { expectedVersion: renamed.version, archived: true }, SiteResponse).then((r) => r.site);
      expect(archived.archivedAt).toBe(NOW);
      const back = await ok(ctx, 'PATCH', `/sites/sites/${created.id}`, { expectedVersion: archived.version, archived: false }, SiteResponse).then((r) => r.site);
      expect(back.archivedAt).toBeNull();
      expect(history(ctx, created.id)).toEqual(['create', 'update:name', 'update:archived_at', 'update:archived_at']);
      expect(await refused(ctx, 'PATCH', `/sites/sites/${created.id}`, { expectedVersion: 1, name: 'x' })).toEqual([409, 'version-conflict']);
      expect(await refused(ctx, 'POST', '/sites/sites', { name: 'Toinen', captureCode: 'PJ' })).toEqual([409, 'capture-code-taken']);
      // The code of a site in the trash stays reserved (like projects and areas, D-030).
      const trashedCode = (await call(ctx.instance, 'POST', `/api/w/${ctx.w}/sites/sites`, { name: 'Roskaan', captureCode: 'rk' })).body as { site: Site };
      await ok(ctx, 'DELETE', `/sites/sites/${trashedCode.site.id}`, { expectedVersion: 1 }, SiteResponse);
      expect(await refused(ctx, 'POST', '/sites/sites', { name: 'Uudestaan', captureCode: 'rk' })).toEqual([409, 'capture-code-taken']);
      for (const body of [{ name: '' }, { name: 'x'.repeat(201) }, { name: 'a\nb' }, { name: 'x', captureCode: 'a b' }, { name: 'x', extra: 1 }, {}]) {
        expect(await refused(ctx, 'POST', '/sites/sites', body), JSON.stringify(body)).toEqual([400, 'invalid-input']);
      }
      expect(await refused(ctx, 'PATCH', '/sites/sites/01KF0E44M0ZZZZZZZZZZZZZZZZ', { expectedVersion: 1, name: 'x' })).toEqual([404, 'not-found']);
      expect(await health(ctx)).toBe(true);
    } finally {
      stream.close();
    }
  });

  it('T-012 O10: a capture code of digits only is refused for projects, areas and sites, with the reason', async () => {
    const ctx = await setup();
    const reason = async (method: string, urlPath: string, body: unknown) => {
      const res = await call<ApiErrorBody>(ctx.instance, method, `/api/w/${ctx.w}${urlPath}`, body);
      expect([res.status, res.body.error], urlPath).toEqual([400, 'invalid-input']);
      return res.body.issues?.map((i) => i.message).join(' ') ?? '';
    };
    expect(await reason('POST', '/items', { kind: 'project', name: 'P', captureCode: '123' })).toMatch(/at least one letter/);
    expect(await reason('POST', '/items', { kind: 'area', name: 'A', captureCode: '2025' })).toMatch(/at least one letter/);
    const covec = await item(ctx, ctx.covec);
    expect(await reason('PATCH', `/items/${ctx.covec}`, { expectedVersion: covec.version, captureCode: '42' })).toMatch(/at least one letter/);
    expect(await reason('POST', '/sites/sites', { name: 'S', captureCode: '7' })).toMatch(/at least one letter/);
    const main = await ctx.site(SEED_SITES.main);
    expect(await reason('PATCH', `/sites/sites/${main.id}`, { expectedVersion: main.version, captureCode: '99' })).toMatch(/at least one letter/);
    // A letter anywhere is enough; digits may follow.
    expect((await call(ctx.instance, 'POST', `/api/w/${ctx.w}/sites/sites`, { name: 'Halli 2', captureCode: 'h2' })).status).toBe(201);
    expect((await call(ctx.instance, 'POST', `/api/w/${ctx.w}/items`, { kind: 'project', name: 'Ä1', captureCode: 'ä1' })).status).toBe(201);
  });

  it('C1: a new task takes the default site of its project; a subtask its parent\'s; the request can name another or none; a task has one site', async () => {
    const ctx = await setup();
    const main = await ctx.site(SEED_SITES.main);
    const second = await ctx.site(SEED_SITES.second);
    const plainTask = await newTask(ctx, { containerId: ctx.energy, title: 'Oletus' });
    expect(plainTask).toMatchObject({ siteId: main.id, needsPresence: false });
    expect(await newTask(ctx, { containerId: ctx.energy, title: 'Ei kohdetta', siteId: null })).toMatchObject({ siteId: null });
    expect(await newTask(ctx, { containerId: ctx.energy, title: 'Toinen', siteId: second.id, needsPresence: true })).toMatchObject({ siteId: second.id, needsPresence: true });
    // Projects without a default site, areas and the Inbox give none.
    expect((await newTask(ctx, { containerId: ctx.covec, title: 'Covec' })).siteId).toBeNull();
    expect((await newTask(ctx, { containerId: ctx.factoryIt, title: 'Alue' })).siteId).toBeNull();
    expect((await newTask(ctx, { containerId: ctx.inbox, title: 'Inbox' })).siteId).toBeNull();
    // A subtask takes its parent's site, not the project's default.
    const parent = await newTask(ctx, { containerId: ctx.energy, title: 'Vanhempi', siteId: second.id });
    expect((await newTask(ctx, { parentTaskId: parent.id, title: 'Lapsi' })).siteId).toBe(second.id);
    // One site per task: another site replaces it.
    const moved = await ok(ctx, 'PATCH', `/tasks/${plainTask.id}`, { expectedVersion: plainTask.version, siteId: second.id, needsPresence: true }, TaskResponse).then((r) => r.task);
    expect(moved).toMatchObject({ siteId: second.id, needsPresence: true });
    expect(history(ctx, plainTask.id).at(-1)).toBe('update:needs_presence,site_id');
    const cleared = await ok(ctx, 'PATCH', `/tasks/${plainTask.id}`, { expectedVersion: moved.version, siteId: null }, TaskResponse).then((r) => r.task);
    expect(cleared.siteId).toBeNull();
    // A project's default site changes only new tasks.
    const energy = await item(ctx, ctx.energy);
    const updated = await ok(ctx, 'PATCH', `/items/${ctx.energy}`, { expectedVersion: energy.version, siteId: second.id }, ItemWriteResponse).then((r) => r.item);
    expect(updated.siteId).toBe(second.id);
    expect((await getTask(ctx, cleared.id)).siteId).toBeNull();
    expect((await newTask(ctx, { containerId: ctx.energy, title: 'Uusi oletus' })).siteId).toBe(second.id);
    // Wrong input: an unknown site, a site in the trash, a default site on an area.
    expect(await refused(ctx, 'POST', '/tasks', { containerId: ctx.energy, title: 'x', siteId: '01KF0E44M0ZZZZZZZZZZZZZZZZ' })).toEqual([404, 'not-found']);
    const trashedSite = (await call(ctx.instance, 'GET', `/api/w/${ctx.w}/trash?type=site`)).body as { items: { id: string }[] };
    expect(await refused(ctx, 'POST', '/tasks', { containerId: ctx.energy, title: 'x', siteId: trashedSite.items[0]?.id })).toEqual([409, 'deleted']);
    const area = await item(ctx, ctx.factoryIt);
    expect(await refused(ctx, 'PATCH', `/items/${ctx.factoryIt}`, { expectedVersion: area.version, siteId: main.id })).toEqual([400, 'invalid-input']);
    expect(await refused(ctx, 'POST', '/tasks', { containerId: ctx.energy, title: 'x', siteId: 'x' })).toEqual([400, 'invalid-input']);
    expect(await health(ctx)).toBe(true);
  });

  it('C3: an archived site is not offered for new work and stays on the tasks that have it; un-archived, it is offered again', async () => {
    const ctx = await setup();
    const archived = await ctx.site(SEED_SITES.archived);
    const onArchived = await task(ctx, ctx.energy, SEED_SITE_TASKS.onArchived);
    expect(onArchived.siteId).toBe(archived.id);
    // It stays: an edit of the task keeps it, and naming it again changes nothing.
    const edited = await ok(ctx, 'PATCH', `/tasks/${onArchived.id}`, { expectedVersion: onArchived.version, title: 'Vanha mittaus 2', siteId: archived.id }, TaskResponse).then((r) => r.task);
    expect(edited.siteId).toBe(archived.id);
    // Refused for another task and as a project's default.
    expect(await refused(ctx, 'POST', '/tasks', { containerId: ctx.covec, title: 'x', siteId: archived.id })).toEqual([409, 'site-archived']);
    const install = await task(ctx, ctx.covec, SEED_TASKS.install);
    expect(await refused(ctx, 'PATCH', `/tasks/${install.id}`, { expectedVersion: install.version, siteId: archived.id })).toEqual([409, 'site-archived']);
    const covec = await item(ctx, ctx.covec);
    expect(await refused(ctx, 'PATCH', `/items/${ctx.covec}`, { expectedVersion: covec.version, siteId: archived.id })).toEqual([409, 'site-archived']);
    // Capture does not resolve it (spec UC32 "Archive hides a site from … capture").
    const line = { text: 'Mittaa +vt', expect: { containerId: ctx.inbox, title: 'Mittaa +vt', priority: null, dueDate: null, owner: null, waitingOn: null, siteId: null } };
    const [captured] = await ok(ctx, 'POST', '/capture', { now: NOW, defaultContainerId: null, lines: [line] }, CaptureResponse, 201).then((r) => r.tasks);
    expect(captured).toMatchObject({ title: 'Mittaa +vt', siteId: null });
    // A project whose default site is archived gives its new tasks none.
    const energy = await item(ctx, ctx.energy);
    await ok(ctx, 'PATCH', `/items/${ctx.energy}`, { expectedVersion: energy.version, siteId: (await ctx.site(SEED_SITES.main)).id }, ItemWriteResponse);
    const main = await ctx.site(SEED_SITES.main);
    await ok(ctx, 'PATCH', `/sites/sites/${main.id}`, { expectedVersion: main.version, archived: true }, SiteResponse);
    expect((await newTask(ctx, { containerId: ctx.energy, title: 'Arkistoitu oletus' })).siteId).toBeNull();
    // Un-archived: offered again.
    await ok(ctx, 'PATCH', `/sites/sites/${archived.id}`, { expectedVersion: archived.version, archived: false }, SiteResponse);
    expect((await newTask(ctx, { containerId: ctx.covec, title: 'Taas', siteId: archived.id })).siteId).toBe(archived.id);
    expect(await health(ctx)).toBe(true);
  });

  it('C2: a site in use cannot be deleted; an unused one goes to the trash with its locations and comes back with them', async () => {
    const ctx = await setup();
    const main = await ctx.site(SEED_SITES.main);
    const before = dumpDatabaseFile(file(ctx));
    expect(await refused(ctx, 'DELETE', `/sites/sites/${main.id}`, { expectedVersion: main.version })).toEqual([409, 'site-in-use']);
    // Only a project uses it: still refused.
    const second = await ctx.site(SEED_SITES.second);
    const readings = await task(ctx, ctx.energy, SEED_SITE_TASKS.readings);
    await ok(ctx, 'PATCH', `/tasks/${readings.id}`, { expectedVersion: readings.version, siteId: null }, TaskResponse);
    const covec = await item(ctx, ctx.covec);
    await ok(ctx, 'PATCH', `/items/${ctx.covec}`, { expectedVersion: covec.version, siteId: second.id }, ItemWriteResponse);
    const used = await ctx.site(SEED_SITES.second);
    expect(used.usage).toMatchObject({ tasks: 0, projects: 1 });
    expect(await refused(ctx, 'DELETE', `/sites/sites/${used.id}`, { expectedVersion: used.version })).toEqual([409, 'site-in-use']);
    expect(dumpDatabaseFile(file(ctx)).tables['site']).toEqual(before.tables['site']);
    // Unused: Kivikoski, with a location.
    const similar = await ctx.site(SEED_SITES.similar);
    const hall = await ok(ctx, 'POST', '/sites/locations', { siteId: similar.id, name: 'Halli' }, LocationResponse, 201).then((r) => r.location);
    await ok(ctx, 'DELETE', `/sites/sites/${similar.id}`, { expectedVersion: (await ctx.site(SEED_SITES.similar)).version }, SiteResponse);
    expect((await all(ctx)).sites.map((s) => s.name)).not.toContain(SEED_SITES.similar);
    expect(history(ctx, hall.id)).toEqual(['create', `delete:with:site:${similar.id}`]);
    const trash = TrashListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/trash`)).body).items;
    const row = trash.find((i) => i.id === similar.id);
    expect(row).toMatchObject({ entity: 'site', type: 'site', title: SEED_SITES.similar, origin: null });
    expect(trash.find((i) => i.id === hall.id)).toMatchObject({ entity: 'location', type: 'location', deletedWith: { entity: 'site', id: similar.id }, parentInTrash: { id: similar.id } });
    // A location whose site is in the trash: "detach" is refused, "restore" brings the site back.
    const hallRow = trash.find((i) => i.id === hall.id);
    expect(await refused(ctx, 'POST', `/trash/location/${hall.id}/restore`, { expectedVersion: hallRow?.version, parent: 'detach' })).toEqual([409, 'parent-in-trash']);
    const restored = await call<{ restored: { id: string }[] }>(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/site/${similar.id}/restore`, { expectedVersion: row?.version });
    expect(restored.status).toBe(200);
    expect(restored.body.restored.map((r) => r.id)).toEqual([similar.id, hall.id]);
    expect((await all(ctx)).locations.map((l) => l.name)).toContain('Halli');
    expect(await health(ctx)).toBe(true);
  });

  it('C2: a merge moves every task, project and location, the trash included, in one batch; the code goes along; the site goes to the trash', async () => {
    const ctx = await setup();
    const main = await ctx.site(SEED_SITES.main);
    const into = await ctx.site(SEED_SITES.similar);
    // A task of Pohjala in the trash, deleted on its own.
    const gone = await newTask(ctx, { containerId: ctx.covec, title: 'Roskiin', siteId: main.id });
    await ok(ctx, 'DELETE', `/tasks/${gone.id}`, { expectedVersion: gone.version }, TaskResponse);
    const stale = await refused(ctx, 'POST', `/sites/sites/${main.id}/merge`, { expectedVersion: main.version + 5, intoId: into.id });
    expect(stale).toEqual([409, 'version-conflict']);
    expect(await refused(ctx, 'POST', `/sites/sites/${main.id}/merge`, { expectedVersion: main.version, intoId: main.id })).toEqual([400, 'invalid-input']);
    const stream = await openEventStream(ctx.instance);
    try {
      const merged = await ok(ctx, 'POST', `/sites/sites/${main.id}/merge`, { expectedVersion: main.version, intoId: into.id }, SiteResponse).then((r) => r.site);
      expect(merged).toMatchObject({ id: into.id, captureCode: 'pj', usage: { tasks: 3, openTasks: 2, projects: 1, locations: 3 } });
      // One batch: one event per entity and operation.
      expect(await stream.next((e) => e.entity === 'task' && e.op === 'update')).toMatchObject({ workspaceId: ctx.w });
    } finally {
      stream.close();
    }
    const after = await all(ctx);
    expect(after.sites.map((s) => s.name)).not.toContain(SEED_SITES.main);
    expect(after.locations.filter((l) => l.siteId === into.id).map((l) => l.name)).toEqual([SEED_LOCATIONS.first, SEED_LOCATIONS.second, SEED_LOCATIONS.archived]);
    for (const title of [SEED_SITE_TASKS.meter, SEED_SITE_TASKS.dropped]) expect((await task(ctx, ctx.energy, title)).siteId).toBe(into.id);
    expect((await task(ctx, ctx.covec, SEED_TASKS.install)).siteId).toBe(into.id);
    expect((await item(ctx, ctx.energy)).siteId).toBe(into.id);
    // The task in the trash moved too and stays in the trash: its restore lands on the merged site.
    const trashed = await getTask(ctx, gone.id);
    expect(trashed).toMatchObject({ siteId: into.id, deletedAt: expect.any(String) });
    expect(history(ctx, gone.id).slice(-3)).toEqual(['restore', 'update:site_id', 'delete']);
    // The merged site is in the trash, without its code.
    expect(history(ctx, main.id).slice(-2)).toEqual(['update:capture_code', 'delete']);
    const trashRows = TrashListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/trash?type=site`)).body).items;
    expect(trashRows.map((i) => i.title)).toContain(SEED_SITES.main);
    // `+pj` names the merged site now.
    const line = { text: 'Mittaa +pj', expect: { containerId: ctx.inbox, title: 'Mittaa', priority: null, dueDate: null, owner: null, waitingOn: null, siteId: into.id } };
    expect((await call(ctx.instance, 'POST', `/api/w/${ctx.w}/capture`, { now: NOW, defaultContainerId: null, lines: [line] })).status).toBe(201);
    expect(await health(ctx)).toBe(true);
  });

  it('a task or project restored while its site is in the trash loses the site, so no live row points to a site in the trash', async () => {
    const ctx = await setup();
    const site = await ok(ctx, 'POST', '/sites/sites', { name: 'Väliaikainen' }, SiteResponse, 201).then((r) => r.site);
    const t = await newTask(ctx, { containerId: ctx.covec, title: 'Väliaikainen tehtävä', siteId: site.id });
    await ok(ctx, 'DELETE', `/tasks/${t.id}`, { expectedVersion: t.version }, TaskResponse);
    await ok(ctx, 'DELETE', `/sites/sites/${site.id}`, { expectedVersion: (await ctx.site('Väliaikainen')).version }, SiteResponse);
    const row = TrashListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/trash?type=task`)).body).items.find((i) => i.id === t.id);
    expect((await call(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/task/${t.id}/restore`, { expectedVersion: row?.version })).status).toBe(200);
    expect((await getTask(ctx, t.id)).siteId).toBeNull();
    expect(history(ctx, t.id).slice(-2)).toEqual(['restore', 'update:site_id']);
    expect(await health(ctx)).toBe(true);
  });

  it('C5, trap T1: the open tasks of a site across projects, each once: needing presence first; done, dropped and other sites left out', async () => {
    const ctx = await setup();
    const main = await ctx.site(SEED_SITES.main);
    const res = await ok(ctx, 'GET', `/sites/sites/${main.id}/tasks`, undefined, SiteTasksResponse);
    expect(titles(res.tasks)).toEqual([SEED_SITE_TASKS.meter, SEED_TASKS.install]);
    expect(new Set(res.tasks.map((t) => t.containerId))).toEqual(new Set([ctx.energy, ctx.covec]));
    expect(res.tasks[0]?.needsPresence).toBe(true);
    const second = await ctx.site(SEED_SITES.second);
    expect(titles((await ok(ctx, 'GET', `/sites/sites/${second.id}/tasks`, undefined, SiteTasksResponse)).tasks)).toEqual([SEED_SITE_TASKS.readings]);
    // A subtask is listed once, by its own site; a task moved to another site leaves the list.
    const parent = await task(ctx, ctx.covec, SEED_TASKS.trial);
    const sub = await newTask(ctx, { parentTaskId: parent.id, title: 'Alitehtävä kohteessa', siteId: main.id });
    const install = await task(ctx, ctx.covec, SEED_TASKS.install);
    await ok(ctx, 'PATCH', `/tasks/${install.id}`, { expectedVersion: install.version, siteId: second.id }, TaskResponse);
    const now = (await ok(ctx, 'GET', `/sites/sites/${main.id}/tasks`, undefined, SiteTasksResponse)).tasks;
    expect(titles(now)).toEqual([SEED_SITE_TASKS.meter, sub.title]);
    expect(await refused(ctx, 'GET', '/sites/sites/01KF0E44M0ZZZZZZZZZZZZZZZZ/tasks', undefined)).toEqual([404, 'not-found']);
  });

  it('locations: add, rename, reorder, archive, merge within the site, delete and restore; a merge across sites is refused', async () => {
    const ctx = await setup();
    const main = await ctx.site(SEED_SITES.main);
    const second = await ctx.site(SEED_SITES.second);
    const ofMain = async () => (await all(ctx)).locations.filter((l) => l.siteId === main.id);
    const added = await ok(ctx, 'POST', '/sites/locations', { siteId: main.id, name: 'Etiketöinti' }, LocationResponse, 201).then((r) => r.location);
    expect((await ofMain()).map((l) => l.name)).toEqual([SEED_LOCATIONS.first, SEED_LOCATIONS.second, SEED_LOCATIONS.archived, 'Etiketöinti']);
    const moved = await ok(ctx, 'POST', `/sites/locations/${added.id}/move`, { expectedVersion: added.version, afterId: null }, LocationResponse).then((r) => r.location);
    expect((await ofMain()).map((l) => l.name)[0]).toBe('Etiketöinti');
    const renamed = await ok(ctx, 'PATCH', `/sites/locations/${added.id}`, { expectedVersion: moved.version, name: 'Etiketöinti 2', archived: true }, LocationResponse).then((r) => r.location);
    expect(renamed).toMatchObject({ name: 'Etiketöinti 2', archivedAt: NOW });
    const first = (await ofMain()).find((l) => l.name === SEED_LOCATIONS.first);
    const other = (await all(ctx)).locations.find((l) => l.siteId === second.id);
    expect(await refused(ctx, 'POST', `/sites/locations/${added.id}/merge`, { expectedVersion: renamed.version, intoId: other?.id })).toEqual([400, 'invalid-input']);
    await ok(ctx, 'POST', `/sites/locations/${added.id}/merge`, { expectedVersion: renamed.version, intoId: first?.id }, LocationResponse);
    expect((await ofMain()).map((l) => l.name)).not.toContain('Etiketöinti 2');
    const second2 = (await ofMain()).find((l) => l.name === SEED_LOCATIONS.second);
    await ok(ctx, 'DELETE', `/sites/locations/${second2?.id}`, { expectedVersion: second2?.version }, LocationResponse);
    const row = TrashListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/trash?type=location`)).body).items.find((i) => i.id === second2?.id);
    expect(row).toMatchObject({ origin: { entity: 'site', title: SEED_SITES.main, inTrash: false }, parentInTrash: null });
    expect((await call(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/location/${second2?.id}/restore`, { expectedVersion: row?.version })).status).toBe(200);
    expect(await refused(ctx, 'POST', '/sites/locations', { siteId: '01KF0E44M0ZZZZZZZZZZZZZZZZ', name: 'x' })).toEqual([404, 'not-found']);
    expect(await health(ctx)).toBe(true);
  });

  it('manual order: the same two sites moved 1000 times right after the first keep a stable order; when no rank fits, every site gets a new rank', async () => {
    const ctx = await setup();
    const names = async () => (await all(ctx)).sites.map((s) => s.name);
    const [first, a, b] = (await all(ctx)).sites;
    if (!first || !a || !b) throw new Error('seed');
    const never = (await all(ctx)).sites.at(-1);
    for (let n = 0; n < 1000; n++) {
      const moving = n % 2 === 0 ? b : a;
      const current = (await all(ctx)).sites.find((s) => s.id === moving.id);
      const res = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/sites/sites/${moving.id}/move`, { expectedVersion: current?.version, afterId: first.id });
      expect(res.status, `move ${n + 1}: ${JSON.stringify(res.body)}`).toBe(200);
    }
    expect(await names()).toEqual([SEED_SITES.main, SEED_SITES.second, SEED_SITES.similar, SEED_SITES.archived]);
    expect(Math.max(...(await all(ctx)).sites.map((s) => s.rank.length))).toBeLessThanOrEqual(128);
    // The site never moved got its new ranks through the write path, one history row each.
    const h = history(ctx, never?.id ?? '');
    expect(h.filter((s) => s === 'update:rank').length).toBeGreaterThan(0);
    expect(await health(ctx)).toBe(true);
  });
});

describe('T-012 O7: +site in capture (spec UC32 "Capture codes")', () => {
  const fields = (ctx: Ctx, f: Record<string, unknown>) => ({ containerId: ctx.inbox, title: '', priority: null, dueDate: null, owner: null, waitingOn: null, siteId: null, ...f });

  it('an exact code, a unique prefix, an ambiguous prefix with a choice, an unknown site that creates nothing, and the default site of the page', async () => {
    const ctx = await setup();
    const main = await ctx.site(SEED_SITES.main);
    const second = await ctx.site(SEED_SITES.second);
    const similar = await ctx.site(SEED_SITES.similar);
    const sitesBefore = (await all(ctx)).sites.length;
    const capture = (lines: unknown[], defaultContainerId: string | null = null) => call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/capture`, { now: NOW, defaultContainerId, lines });
    const res = await capture([
      { text: 'Mittaa +pj', expect: fields(ctx, { title: 'Mittaa', siteId: main.id }) },
      { text: 'Mittaa +kivil', expect: fields(ctx, { title: 'Mittaa', siteId: second.id }) },
      { text: 'Mittaa +kivi', choices: { site: similar.id }, expect: fields(ctx, { title: 'Mittaa', siteId: similar.id }) },
      // C4: unknown: no site is created, the text stays.
      { text: 'Mittaa +xyz', expect: fields(ctx, { title: 'Mittaa +xyz' }) },
    ]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(CaptureResponse.parse(res.body).tasks.map((t) => t.siteId)).toEqual([main.id, second.id, similar.id, null]);
    expect((await all(ctx)).sites.length).toBe(sitesBefore);
    // An ambiguous prefix without a choice creates nothing.
    const ambiguous = await capture([{ text: 'Mittaa +kivi', expect: fields(ctx, { title: 'Mittaa' }) }]);
    expect([ambiguous.status, ambiguous.body.error]).toEqual([409, 'capture-unresolved']);
    // C1 in capture: the open project's default site; a +token wins over it.
    const onPage = await capture(
      [
        { text: 'Sivulta', expect: fields(ctx, { containerId: ctx.energy, title: 'Sivulta', siteId: main.id }) },
        { text: 'Toinen +kl', expect: fields(ctx, { containerId: ctx.energy, title: 'Toinen', siteId: second.id }) },
      ],
      ctx.energy,
    );
    expect(onPage.status, JSON.stringify(onPage.body)).toBe(201);
    // The chips must name the site the server resolves: a missing site is a changed capture.
    const changed = await capture([{ text: 'Sivulta', expect: fields(ctx, { containerId: ctx.energy, title: 'Sivulta' }) }], ctx.energy);
    expect([changed.status, changed.body.error]).toEqual([409, 'capture-changed']);
  });
});

describe('feature toggles: the feature sites (spec § 3.1, § 12.5 "Feature toggles")', () => {
  it('disabled: every site route answers feature-disabled, the site fields of tasks and projects are refused, capture reads +pj as text, the trash hides site rows', async () => {
    const ctx = await setup();
    const main = await ctx.site(SEED_SITES.main);
    const { locations } = await all(ctx);
    const location = locations[0];
    const trashed = TrashListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/trash?type=site`)).body).items[0];
    await setFeatures(ctx, []);
    const routes: [string, string, unknown][] = [
      ['GET', '/sites/all', undefined],
      ['POST', '/sites/sites', { name: 'x' }],
      ['GET', `/sites/sites/${main.id}/tasks`, undefined],
      ['PATCH', `/sites/sites/${main.id}`, { expectedVersion: 1, name: 'x' }],
      ['POST', `/sites/sites/${main.id}/move`, { expectedVersion: 1, afterId: null }],
      ['POST', `/sites/sites/${main.id}/merge`, { expectedVersion: 1, intoId: main.id }],
      ['DELETE', `/sites/sites/${main.id}`, { expectedVersion: 1 }],
      ['POST', '/sites/locations', { siteId: main.id, name: 'x' }],
      ['PATCH', `/sites/locations/${location?.id}`, { expectedVersion: 1, name: 'x' }],
      ['POST', `/sites/locations/${location?.id}/move`, { expectedVersion: 1, afterId: null }],
      ['POST', `/sites/locations/${location?.id}/merge`, { expectedVersion: 1, intoId: main.id }],
      ['DELETE', `/sites/locations/${location?.id}`, { expectedVersion: 1 }],
    ];
    for (const [method, urlPath, body] of routes) {
      const res = await call<ApiErrorBody>(ctx.instance, method, `/api/w/${ctx.w}${urlPath}`, body);
      expect([method, urlPath, res.status, res.body.error, res.body.feature]).toEqual([method, urlPath, 403, 'feature-disabled', 'sites']);
    }
    // The core routes stay, without their site fields.
    expect(await refused(ctx, 'POST', '/tasks', { containerId: ctx.energy, title: 'x', siteId: main.id })).toEqual([403, 'feature-disabled']);
    expect(await refused(ctx, 'POST', '/tasks', { containerId: ctx.energy, title: 'x', needsPresence: true })).toEqual([403, 'feature-disabled']);
    const install = await task(ctx, ctx.covec, SEED_TASKS.install);
    expect(await refused(ctx, 'PATCH', `/tasks/${install.id}`, { expectedVersion: install.version, siteId: null })).toEqual([403, 'feature-disabled']);
    const energy = await item(ctx, ctx.energy);
    expect(await refused(ctx, 'PATCH', `/items/${ctx.energy}`, { expectedVersion: energy.version, siteId: null })).toEqual([403, 'feature-disabled']);
    // A new task gets no default site; the existing ones keep theirs.
    expect((await newTask(ctx, { containerId: ctx.energy, title: 'Ilman kohteita' })).siteId).toBeNull();
    expect((await task(ctx, ctx.covec, SEED_TASKS.install)).siteId).toBe(main.id);
    // `+pj` is plain text (spec § 3.1 "capture tokens (e.g. `+site`)").
    const line = { text: 'Mittaa +pj', expect: { containerId: ctx.inbox, title: 'Mittaa +pj', priority: null, dueDate: null, owner: null, waitingOn: null, siteId: null } };
    const [captured] = await ok(ctx, 'POST', '/capture', { now: NOW, defaultContainerId: null, lines: [line] }, CaptureResponse, 201).then((r) => r.tasks);
    expect(captured).toMatchObject({ title: 'Mittaa +pj', siteId: null });
    // The trash lists no site or location and restores none.
    const list = TrashListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/trash`)).body).items;
    expect(list.filter((i) => i.entity === 'site' || i.entity === 'location')).toEqual([]);
    expect(await refused(ctx, 'POST', `/trash/site/${trashed?.id}/restore`, { expectedVersion: trashed?.version })).toEqual([403, 'feature-disabled']);
    // The "switch off" question counts the rows that stay.
    const rows = FeatureRowsResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/feature-rows`)).body).rows;
    expect(rows.sites).toBe(8);
  });

  it('C4 of T-007: switching the feature off and on keeps every row: the canonical dump is unchanged', async () => {
    const ctx = await setup();
    const contentDump = () => {
      const { workspace_settings: _settings, ...tables } = dumpDatabaseFile(file(ctx)).tables;
      return tables;
    };
    const before = contentDump();
    expect(before['site']?.rows.length).toBe(5);
    await setFeatures(ctx, []);
    // Reading with the feature off writes nothing.
    await call(ctx.instance, 'GET', `/api/w/${ctx.w}/trash`);
    await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tasks?containerId=${ctx.energy}`);
    expect(contentDump()).toEqual(before);
    const all = (await call(ctx.instance, 'GET', '/api/features')).body as { features: { key: string }[] };
    await setFeatures(
      ctx,
      all.features.map((f) => f.key).filter((k) => k !== 'mcp'),
    );
    expect(contentDump()).toEqual(before);
    expect((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/sites/all`)).status).toBe(200);
  });

  it('a workspace without the feature has its own seeded sites, unreachable; a non-member reaches no site route', async () => {
    const ctx = await setup();
    expect(await refused(ctx, 'GET', '/sites/all', undefined, ctx.plain)).toEqual([403, 'feature-disabled']);
    expect(await refused(ctx, 'GET', '/sites/all', undefined, '01KF0E44M0NSXCHWSRKSPACE00')).toEqual([403, 'not-a-member']);
    // Enabled there, it shows that workspace's own rows, not the other's.
    await setFeatures(ctx, ['sites'], ctx.plain);
    const mine = (await all(ctx)).sites.map((s) => s.id);
    const theirs = (await all(ctx, ctx.plain)).sites.map((s) => s.id);
    expect(theirs.length).toBe(4);
    expect(theirs.filter((id) => mine.includes(id))).toEqual([]);
  });
});

describe('T-037: the fixes of the acceptance day on the server (O2, O3, O6)', () => {
  const fields = (ctx: Ctx, f: Record<string, unknown>) => ({ containerId: ctx.inbox, title: '', priority: null, dueDate: null, owner: null, waitingOn: null, siteId: null, ...f });

  it('C2: a task marked done from a site list is one versioned change; a stale row is refused and changes nothing', async () => {
    const ctx = await setup();
    const main = await ctx.site(SEED_SITES.main);
    const listed = (await ok(ctx, 'GET', `/sites/sites/${main.id}/tasks`, undefined, SiteTasksResponse)).tasks;
    const row = listed.find((t) => t.title === SEED_SITE_TASKS.meter);
    if (!row) throw new Error('the seeded site task');
    const before = history(ctx, row.id);
    // The write of the site page is the task list's: PATCH tasks/:id with the version of the row shown.
    const done = await ok(ctx, 'PATCH', `/tasks/${row.id}`, { expectedVersion: row.version, merge: false, status: 'done' }, TaskResponse);
    expect(done.task).toMatchObject({ status: 'done', version: row.version + 1 });
    expect(history(ctx, row.id)).toEqual([...before, 'update:done_at,status']);
    expect(titles((await ok(ctx, 'GET', `/sites/sites/${main.id}/tasks`, undefined, SiteTasksResponse)).tasks)).not.toContain(SEED_SITE_TASKS.meter);
    // The same row again, as a second tab still shows it: refused, nothing written.
    expect(await refused(ctx, 'PATCH', `/tasks/${row.id}`, { expectedVersion: row.version, merge: false, status: 'todo' })).toEqual([409, 'version-conflict']);
    expect(history(ctx, row.id)).toEqual([...before, 'update:done_at,status']);
    expect((await getTask(ctx, row.id)).status).toBe('done');
  });

  it('C3, trap T2: a prefix of a site code resolves in capture only when one code has it; two codes with the prefix create nothing', async () => {
    const ctx = await setup();
    const a = (await ok(ctx, 'POST', '/sites/sites', { name: 'Ensimmäinen', captureCode: 'kjab' }, SiteResponse, 201)).site;
    const b = (await ok(ctx, 'POST', '/sites/sites', { name: 'Toinen', captureCode: 'kjcd' }, SiteResponse, 201)).site;
    const capture = (lines: unknown[]) => call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/capture`, { now: NOW, defaultContainerId: null, lines });
    const before = (await tasksOf(ctx, ctx.inbox)).length;
    const shared = await capture([{ text: 'Mittaa +kj', expect: fields(ctx, { title: 'Mittaa' }) }]);
    expect([shared.status, shared.body.error]).toEqual([409, 'capture-unresolved']);
    expect((await tasksOf(ctx, ctx.inbox)).length).toBe(before);
    const res = await capture([
      { text: 'Mittaa +kja', expect: fields(ctx, { title: 'Mittaa', siteId: a.id }) },
      { text: 'Mittaa +kj', choices: { site: b.id }, expect: fields(ctx, { title: 'Mittaa', siteId: b.id }) },
    ]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(CaptureResponse.parse(res.body).tasks.map((t) => t.siteId)).toEqual([a.id, b.id]);
  });

  it('C6: capture on a site page takes that site, before the project default; a +token wins; an archived site or the feature off gives none', async () => {
    const ctx = await setup();
    const main = await ctx.site(SEED_SITES.main);
    const second = await ctx.site(SEED_SITES.second);
    const archived = await ctx.site(SEED_SITES.archived);
    const capture = (lines: unknown[], defaultSiteId: string | null) =>
      call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/capture`, { now: NOW, defaultContainerId: null, defaultSiteId, lines });
    const res = await capture(
      [
        { text: 'Kohteessa', expect: fields(ctx, { title: 'Kohteessa', siteId: second.id }) },
        { text: 'Muualla +pj', expect: fields(ctx, { title: 'Muualla', siteId: main.id }) },
        // The project's default site is `main`; the page's site comes first.
        { text: 'Projektiin #energiamittaus', expect: fields(ctx, { containerId: ctx.energy, title: 'Projektiin', siteId: second.id }) },
      ],
      second.id,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(CaptureResponse.parse(res.body).tasks.map((t) => [t.title, t.siteId])).toEqual([
      ['Kohteessa', second.id],
      ['Muualla', main.id],
      ['Projektiin', second.id],
    ]);
    // Chips without the page site are a changed capture: the server resolves the same default.
    const changed = await capture([{ text: 'Kohteessa', expect: fields(ctx, { title: 'Kohteessa' }) }], second.id);
    expect([changed.status, changed.body.error]).toEqual([409, 'capture-changed']);
    // An archived site is not picked: no site.
    const old = await capture([{ text: 'Vanhaan', expect: fields(ctx, { title: 'Vanhaan' }) }], archived.id);
    expect(old.status, JSON.stringify(old.body)).toBe(201);
    expect(CaptureResponse.parse(old.body).tasks[0]?.siteId).toBeNull();
    // The feature off: the page site is ignored, like `+pj`.
    await setFeatures(ctx, []);
    const off = await capture([{ text: 'Ilman', expect: fields(ctx, { title: 'Ilman' }) }], second.id);
    expect(off.status, JSON.stringify(off.body)).toBe(201);
    expect(CaptureResponse.parse(off.body).tasks[0]?.siteId).toBeNull();
  });
});
