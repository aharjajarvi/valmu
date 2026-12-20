// Saved views over HTTP (task T-019 C3, C4, C6; spec UC26, § 12.5 "Saved views": "Built-in views
// reset to default. A filter on a deleted project, tag or person shows the warning"). The seed
// (`SEED_VIEWS`) has the five built-in views, a pinned view of Covec-linja with the tag `kiire`, a
// view whose filter names the project in the trash, and a view in the trash.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type ApiErrorBody,
  BUILTIN_VIEW_KEYS,
  builtinDefinition,
  emptyDefinition,
  PeopleResponse,
  type SavedView,
  TagsResponse,
  TrashListResponse,
  TreeResponse,
  type ViewDefinition,
  ViewResponse,
  ViewsResponse,
  WorkspaceListResponse,
  WorkspaceResponse,
} from '@valmu/schema';
import {
  DEFAULT_TEST_CLOCK,
  isErrorLine,
  type IsolatedInstance,
  SEED_ITEMS,
  SEED_PEOPLE,
  SEED_TAGS,
  SEED_VIEWS,
  seedDataDirectory,
  startIsolatedInstance,
  WORKSPACE_NAMES,
} from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/index.ts';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

interface Ctx {
  instance: IsolatedInstance;
  w: string;
  dir: string;
  covec: string;
  trashedProject: string;
}

async function setup(dataDir?: string): Promise<Ctx> {
  const instance = await startIsolatedInstance(dataDir ? { dataDir } : { workspaces: 2 });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
  if (!w) throw new Error('seed: workspace');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w.id}/tree`)).body);
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  const db = openDatabase(path.join(instance.dataDir, w.dir, 'data.db'), { readOnly: true });
  const trashedProject = db.prepare('SELECT id FROM container WHERE name = ?').pluck().get(SEED_ITEMS.trashed) as string | undefined;
  db.close();
  if (!covec || !trashedProject) throw new Error('seed: items');
  return { instance, w: w.id, dir: w.dir, covec, trashedProject };
}

async function ok<T>(ctx: Ctx, method: string, p: string, body: unknown, schema: { parse(v: unknown): T }, status = 200): Promise<T> {
  const r = await call(ctx.instance, method, `/api/w/${ctx.w}${p}`, body);
  expect(r.status, `${method} ${p}: ${JSON.stringify(r.body)}`).toBe(status);
  return schema.parse(r.body);
}

async function refused(ctx: Ctx, method: string, p: string, body?: unknown): Promise<[number, string]> {
  const r = await call<ApiErrorBody>(ctx.instance, method, `/api/w/${ctx.w}${p}`, body);
  return [r.status, r.body.error];
}

const views = async (ctx: Ctx) => (await ok(ctx, 'GET', '/views', undefined, ViewsResponse)).views;

async function viewNamed(ctx: Ctx, name: string): Promise<SavedView> {
  const found = (await views(ctx)).find((v) => v.name === name);
  if (!found) throw new Error(`no view ${name}`);
  return found;
}

async function builtin(ctx: Ctx, key: string): Promise<SavedView> {
  const found = (await views(ctx)).find((v) => v.builtinKey === key);
  if (!found) throw new Error(`no view ${key}`);
  return found;
}

function auditOf(ctx: Ctx, id: string): string[] {
  const db = openDatabase(path.join(ctx.instance.dataDir, ctx.dir, 'data.db'), { readOnly: true });
  try {
    return db.prepare("SELECT summary_code FROM audit_log WHERE entity = 'saved_view' AND entity_id = ? ORDER BY version_no").pluck().all(id) as string[];
  } finally {
    db.close();
  }
}

describe('saved views (T-019, spec UC26)', () => {
  it('lists the five built-in views first, by key and without a name of their own, then the user’s views; the view in the trash is not listed', async () => {
    const ctx = await setup();
    const list = await views(ctx);
    expect(list.slice(0, 5).map((v) => [v.builtinKey, v.name, v.shared])).toEqual(BUILTIN_VIEW_KEYS.map((k) => [k, null, true]));
    for (const v of list.slice(0, 5)) expect(v.definition, v.builtinKey ?? '').toEqual(builtinDefinition(v.builtinKey ?? 'my-tasks'));
    expect(list.slice(5).map((v) => v.name)).toEqual([SEED_VIEWS.covecUrgent, SEED_VIEWS.stale]);
    const pinned = list.find((v) => v.name === SEED_VIEWS.covecUrgent);
    expect(pinned).toMatchObject({ pinned: true, builtinKey: null, shared: false, warnings: [] });
    expect(pinned?.definition.group).toBe('owner');
  });

  it('C4: a filter that names a project in the trash, a deleted tag or a deleted person shows a warning for each', async () => {
    const ctx = await setup();
    expect((await viewNamed(ctx, SEED_VIEWS.stale)).warnings).toEqual([{ kind: 'container', id: ctx.trashedProject }]);
    const { tags } = await ok(ctx, 'GET', '/tags', undefined, TagsResponse);
    const urgent = tags.find((t) => t.name === SEED_TAGS.urgent);
    if (!urgent) throw new Error('no tag');
    await ok(ctx, 'DELETE', `/tags/${urgent.id}`, { expectedVersion: urgent.version }, { parse: (v: unknown) => v });
    expect((await viewNamed(ctx, SEED_VIEWS.covecUrgent)).warnings).toEqual([{ kind: 'tag', id: urgent.id }]);
    // A person in the trash, and an ID that names nothing in this workspace.
    const people = await ok(ctx, 'GET', '/people', undefined, PeopleResponse);
    const gone = people.people.find((p) => p.name === SEED_PEOPLE.trashed);
    if (!gone) throw new Error('no person in the trash');
    const definition: ViewDefinition = { ...emptyDefinition(), filters: { ownerIds: [null, gone.id], containerIds: [ctx.covec, '01KF0E44M0C000000000000ZZZ'] } };
    const created = await ok(ctx, 'POST', '/views', { name: 'Varoitus', definition }, ViewResponse, 201).then((r) => r.view);
    expect(created.warnings).toEqual([
      { kind: 'container', id: '01KF0E44M0C000000000000ZZZ' },
      { kind: 'person', id: gone.id },
    ]);
  });

  it('saves, renames and pins a view, one history version per save (UC23 "one version per action")', async () => {
    const ctx = await setup();
    const definition: ViewDefinition = {
      filters: { text: 'åäö', statuses: ['todo'], priorities: [1, null], due: 'this-week', siteIds: [null] },
      sort: [
        { column: 'priority', dir: 'asc' },
        { column: 'title', dir: 'desc' },
      ],
      group: 'site',
      columns: [{ id: 'title', width: 320 }, { id: 'site' }, { id: 'tags', hidden: true }],
      mode: 'tree',
    };
    const created = await ok(ctx, 'POST', '/views', { name: '  Viikon "Ö" 🗓 ', definition }, ViewResponse, 201).then((r) => r.view);
    expect(created).toMatchObject({ name: 'Viikon "Ö" 🗓', builtinKey: null, pinned: false, shared: false, version: 1, definition });
    expect((await views(ctx)).at(-1)?.id).toBe(created.id);
    const saved = await ok(ctx, 'PATCH', `/views/${created.id}`, { expectedVersion: 1, definition: { ...definition, group: 'none' } }, ViewResponse).then((r) => r.view);
    // The whole setup is stored: filters, sort, grouping, columns with their widths, mode.
    expect(saved.definition).toEqual({ ...definition, group: 'none' });
    expect((await views(ctx)).find((v) => v.id === created.id)?.definition).toEqual({ ...definition, group: 'none' });
    const again = await ok(ctx, 'PATCH', `/views/${created.id}`, { expectedVersion: saved.version, definition: { ...definition, group: 'tag' } }, ViewResponse).then((r) => r.view);
    const renamed = await ok(ctx, 'PATCH', `/views/${created.id}`, { expectedVersion: again.version, name: 'Viikko', pinned: true }, ViewResponse).then((r) => r.view);
    expect(renamed).toMatchObject({ name: 'Viikko', pinned: true, version: 4 });
    expect(auditOf(ctx, created.id)).toEqual(['create', 'update:definition_json', 'update:definition_json', 'update:name,pinned']);
    expect(await refused(ctx, 'PATCH', `/views/${created.id}`, { expectedVersion: 1, name: 'x' })).toEqual([409, 'version-conflict']);
    for (const body of [
      { expectedVersion: 4 },
      { expectedVersion: 4, name: '' },
      { expectedVersion: 4, definition: { ...definition, mode: 'kanban' } },
      { expectedVersion: 4, definition: { ...definition, group: 'asset' } },
      { expectedVersion: 4, definition: { ...definition, columns: [{ id: 'title' }, { id: 'title' }] } },
      { expectedVersion: 4, definition: { ...definition, sort: [{ column: 'tags', dir: 'asc' }] } },
      { expectedVersion: 4, definition: { ...definition, filters: { ownerIds: ['x'] } } },
    ]) {
      expect(await refused(ctx, 'PATCH', `/views/${created.id}`, body), JSON.stringify(body)).toEqual([400, 'invalid-input']);
    }
  });

  it('a built-in view can be changed, renamed and reset to its default; it is never deleted', async () => {
    const ctx = await setup();
    const mine = await builtin(ctx, 'my-tasks');
    const changed = await ok(
      ctx,
      'PATCH',
      `/views/${mine.id}`,
      { expectedVersion: mine.version, name: 'Minun', pinned: true, definition: { ...mine.definition, group: 'container' } },
      ViewResponse,
    ).then((r) => r.view);
    expect(changed).toMatchObject({ name: 'Minun', builtinKey: 'my-tasks', pinned: true });
    expect(await refused(ctx, 'DELETE', `/views/${mine.id}`, { expectedVersion: changed.version })).toEqual([409, 'view-builtin']);
    const reset = await ok(ctx, 'POST', `/views/${mine.id}/reset`, { expectedVersion: changed.version }, ViewResponse).then((r) => r.view);
    expect(reset).toMatchObject({ name: null, builtinKey: 'my-tasks', pinned: true, definition: builtinDefinition('my-tasks') });
    const custom = await viewNamed(ctx, SEED_VIEWS.stale);
    expect(await refused(ctx, 'POST', `/views/${custom.id}/reset`, { expectedVersion: custom.version })).toEqual([400, 'invalid-input']);
  });

  it('a view of the user goes to the trash and comes back from it', async () => {
    const ctx = await setup();
    const stale = await viewNamed(ctx, SEED_VIEWS.stale);
    const deleted = await ok(ctx, 'DELETE', `/views/${stale.id}`, { expectedVersion: stale.version }, ViewResponse).then((r) => r.view);
    expect((await views(ctx)).map((v) => v.id)).not.toContain(stale.id);
    expect(await refused(ctx, 'PATCH', `/views/${stale.id}`, { expectedVersion: deleted.version, name: 'x' })).toEqual([409, 'deleted']);
    const trash = await ok(ctx, 'GET', '/trash?type=view', undefined, TrashListResponse);
    expect(trash.items.map((i) => i.title).sort()).toEqual([SEED_VIEWS.stale, SEED_VIEWS.trashed].sort());
    await ok(ctx, 'POST', `/trash/saved_view/${stale.id}/restore`, { expectedVersion: deleted.version }, { parse: (v: unknown) => v });
    expect((await viewNamed(ctx, SEED_VIEWS.stale)).id).toBe(stale.id);
  });

  it('a new workspace gets the five built-in views; a workspace file without them gets them at the next start', async () => {
    // A data directory of this test: an instance removes the directory it made itself when it stops.
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'valmu-test-'));
    try {
      seedDataDirectory(dataDir, { seed: 1, clock: DEFAULT_TEST_CLOCK, workspaces: 2 });
      const ctx = await setup(dataDir);
      const created = await call(ctx.instance, 'POST', '/api/workspaces', { name: 'Uusi åäö', accentColour: '#3b6ea5' });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const id = WorkspaceResponse.parse(created.body).workspace.id;
      const list = ViewsResponse.parse((await call(ctx.instance, 'GET', `/api/w/${id}/views`)).body).views;
      expect(list.map((v) => v.builtinKey)).toEqual([...BUILTIN_VIEW_KEYS]);

      // A file of an earlier version: no saved views and no history of them.
      await ctx.instance.stop();
      instances.splice(instances.indexOf(ctx.instance), 1);
      const db = openDatabase(path.join(dataDir, ctx.dir, 'data.db'));
      db.exec("DELETE FROM saved_view; DELETE FROM audit_log WHERE entity = 'saved_view';");
      db.close();
      const restarted = await setup(dataDir);
      expect(restarted.instance.log.some((l) => l.text.includes('built-in views created'))).toBe(true);
      expect((await views(restarted)).map((v) => v.builtinKey)).toEqual([...BUILTIN_VIEW_KEYS]);
      const health = await restarted.instance.api('/api/health').then((r) => r.json() as Promise<{ invariants: { ok: boolean } }>);
      expect(health.invariants.ok).toBe(true);
      await restarted.instance.stop();
      instances.splice(instances.indexOf(restarted.instance), 1);
    } finally {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
