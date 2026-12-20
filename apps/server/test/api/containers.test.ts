// Projects, areas, the Inbox, folders and pins over HTTP (task T-010 C1–C3; spec UC30, UC11,
// UC15, § 5; § 12.5 "API / integration": every endpoint with valid and invalid input, optimistic
// locking, soft delete, audit log, workspace isolation).
import path from 'node:path';
import {
  type ApiErrorBody,
  type ContainerItem,
  type Folder,
  FolderResponse,
  ItemResponse,
  ItemWriteResponse,
  TaskResponse,
  TreeResponse,
  WorkspaceListResponse,
  WorkspaceResponse,
} from '@valmu/schema';
import { dumpDatabaseFile, isErrorLine, type IsolatedInstance, openEventStream, SEED_FOLDERS, SEED_ITEMS, startIsolatedInstance } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

async function start(workspaces = 2): Promise<IsolatedInstance> {
  const instance = await startIsolatedInstance({ workspaces });
  instances.push(instance);
  return instance;
}

async function workspaceIds(instance: IsolatedInstance): Promise<string[]> {
  const res = await call(instance, 'GET', '/api/workspaces');
  return WorkspaceListResponse.parse(res.body).workspaces.map((w) => w.id);
}

async function firstWorkspace(instance: IsolatedInstance): Promise<string> {
  const [id] = await workspaceIds(instance);
  if (!id) throw new Error('no workspace');
  return id;
}

async function tree(instance: IsolatedInstance, w: string): Promise<TreeResponse> {
  const res = await call(instance, 'GET', `/api/w/${w}/tree`);
  expect(res.status).toBe(200);
  return TreeResponse.parse(res.body);
}

async function create(instance: IsolatedInstance, w: string, body: Record<string, unknown>): Promise<ContainerItem> {
  const res = await call(instance, 'POST', `/api/w/${w}/items`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return ItemWriteResponse.parse(res.body).item;
}

async function createFolder(instance: IsolatedInstance, w: string, name: string, parentFolderId: string | null = null): Promise<Folder> {
  const res = await call(instance, 'POST', `/api/w/${w}/folders`, { name, parentFolderId });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return FolderResponse.parse(res.body).folder;
}

async function getItem(instance: IsolatedInstance, w: string, id: string): Promise<ItemResponse> {
  const res = await call(instance, 'GET', `/api/w/${w}/items/${id}`);
  expect(res.status).toBe(200);
  return ItemResponse.parse(res.body);
}

function workspaceFile(instance: IsolatedInstance, w: string): string {
  return path.join(instance.dataDir, w, 'data.db');
}

async function health(instance: IsolatedInstance): Promise<{ ok: boolean }> {
  const res = await call<{ invariants: { ok: boolean } }>(instance, 'GET', '/api/health');
  return res.body.invariants;
}

describe('T-046 C4: the item answer counts its live top-level tasks that are not dropped, and the done ones', () => {
  it('a project with open, done and dropped tasks, subtasks and a task in the trash; a project with no task; a task done later', async () => {
    const instance = await start(1);
    const w = await firstWorkspace(instance);
    const project = await create(instance, w, { kind: 'project', name: 'Laskettava' });
    const empty = await create(instance, w, { kind: 'project', name: 'Tyhjä projekti' });
    const other = await create(instance, w, { kind: 'area', name: 'Toinen' });
    const task = async (body: Record<string, unknown>) => {
      const res = await call(instance, 'POST', `/api/w/${w}/tasks`, body);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return TaskResponse.parse(res.body).task;
    };
    const open = await task({ containerId: project.id, title: 'Auki' });
    await task({ containerId: project.id, title: 'Työn alla', status: 'doing' });
    await task({ containerId: project.id, title: 'Tehty 1', status: 'done' });
    await task({ containerId: project.id, title: 'Tehty 2', status: 'done' });
    await task({ containerId: project.id, title: 'Hylätty', status: 'dropped' });
    // Subtasks are not counted, done or open.
    await task({ containerId: project.id, parentTaskId: open.id, title: 'Alitehtävä tehty', status: 'done' });
    await task({ containerId: project.id, parentTaskId: open.id, title: 'Alitehtävä auki' });
    // A done task in the trash is not counted.
    const trashed = await task({ containerId: project.id, title: 'Roskakorissa', status: 'done' });
    expect((await call(instance, 'DELETE', `/api/w/${w}/tasks/${trashed.id}`, { expectedVersion: trashed.version })).status).toBe(200);
    // Another item's tasks are not counted.
    await task({ containerId: other.id, title: 'Toisen tehtävä', status: 'done' });

    expect((await getItem(instance, w, project.id)).taskCounts).toEqual({ done: 2, total: 4 });
    expect((await getItem(instance, w, empty.id)).taskCounts).toEqual({ done: 0, total: 0 });
    expect((await getItem(instance, w, other.id)).taskCounts).toEqual({ done: 1, total: 1 });

    const current = TaskResponse.parse((await call(instance, 'GET', `/api/w/${w}/tasks/${open.id}`)).body).task;
    const done = await call(instance, 'PATCH', `/api/w/${w}/tasks/${open.id}`, { expectedVersion: current.version, status: 'done', openSubtasks: 'keep' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await getItem(instance, w, project.id)).taskCounts).toEqual({ done: 3, total: 4 });
  });
});

describe('C1: every workspace has exactly one Inbox container, and it cannot be deleted', () => {
  it('each of 5 seeded workspaces has one Inbox, and a workspace created through the API gets its own', async () => {
    const instance = await start(5);
    const ids = await workspaceIds(instance);
    expect(ids).toHaveLength(5);
    const inboxes = new Set<string>();
    for (const w of ids) {
      const t = await tree(instance, w);
      expect(t.inbox).toMatchObject({ kind: 'inbox', name: null, folderId: null, deletedAt: null });
      expect(t.items.some((i) => i.kind === 'inbox')).toBe(false);
      inboxes.add(t.inbox.id);
    }
    expect(inboxes.size).toBe(5);

    const created = await call(instance, 'POST', '/api/workspaces', { name: 'Uusi tila åäö' });
    expect(created.status).toBe(201);
    const w = WorkspaceResponse.parse(created.body).workspace.id;
    const t = await tree(instance, w);
    expect(t).toMatchObject({ inbox: { kind: 'inbox', version: 1 }, folders: [], items: [], pins: [] });
    const dump = dumpDatabaseFile(workspaceFile(instance, w));
    expect(dump.tables['container']?.rows).toHaveLength(1);
    // The Inbox has its create row in the audit log, by the user who created the workspace.
    // T-014: the workspace's other first row is the creator's person; its own audit row is checked in people.test.ts.
    const audit = dump.tables['audit_log'];
    const containerRows = audit?.rows.filter((r) => r[audit.columns.indexOf('entity')] === "'container'") ?? [];
    expect(containerRows).toHaveLength(1);
    expect(containerRows[0]?.[audit?.columns.indexOf('action') ?? -1]).toBe("'create'");
    expect(await health(instance)).toMatchObject({ ok: true });
  });

  it('the Inbox refuses rename, type change, move, pin and delete with inbox-protected, and nothing changes', async () => {
    const instance = await start();
    const w = await firstWorkspace(instance);
    const { inbox } = await tree(instance, w);
    const before = dumpDatabaseFile(workspaceFile(instance, w));
    for (const [method, url, body] of [
      ['PATCH', `/api/w/${w}/items/${inbox.id}`, { expectedVersion: inbox.version, name: 'Saapuneet' }],
      ['PATCH', `/api/w/${w}/items/${inbox.id}`, { expectedVersion: inbox.version, kind: 'project' }],
      ['POST', `/api/w/${w}/items/${inbox.id}/move`, { expectedVersion: inbox.version, folderId: null }],
      ['DELETE', `/api/w/${w}/items/${inbox.id}`, { expectedVersion: inbox.version }],
      ['PUT', `/api/w/${w}/pins/${inbox.id}`, undefined],
    ] as const) {
      const res = await call<ApiErrorBody>(instance, method, url, body);
      expect([method, url, res.status, res.body.error]).toEqual([method, url, 409, 'inbox-protected']);
    }
    expect(dumpDatabaseFile(workspaceFile(instance, w))).toEqual(before);
    expect((await getItem(instance, w, inbox.id)).item).toEqual(inbox);
  });
});

describe('C2: a project changed to an area keeps its ID and everything linked to it', () => {
  it('project → area → project: same ID, folder, pin, capture code and history; the status is kept while it is an area', async () => {
    const instance = await start();
    const w = await firstWorkspace(instance);
    const folder = await createFolder(instance, w, 'Kunnossapito');
    const project = await create(instance, w, { kind: 'project', name: 'Paineilma 🛠', folderId: folder.id, captureCode: 'Paine', status: 'waiting' });
    expect(project).toMatchObject({ kind: 'project', status: 'waiting', captureCode: 'paine', folderId: folder.id, version: 1 });
    expect((await call(instance, 'PUT', `/api/w/${w}/pins/${project.id}`)).status).toBe(200);
    const statusLine = await call(instance, 'PATCH', `/api/w/${w}/items/${project.id}`, { expectedVersion: 1, statusLine: 'Kompressori tilattu.' });
    expect(statusLine.status).toBe(200);

    const toArea = await call(instance, 'PATCH', `/api/w/${w}/items/${project.id}`, { expectedVersion: 2, kind: 'area' });
    expect(toArea.status).toBe(200);
    const area = ItemWriteResponse.parse(toArea.body).item;
    expect(area).toMatchObject({
      id: project.id,
      kind: 'area',
      name: 'Paineilma 🛠',
      folderId: folder.id,
      captureCode: 'paine',
      status: 'waiting',
      statusLine: 'Kompressori tilattu.',
      version: 3,
      createdAt: project.createdAt,
    });
    const asArea = await getItem(instance, w, project.id);
    expect(asArea).toMatchObject({ pinned: true, folderPath: [{ id: folder.id, name: 'Kunnossapito' }] });
    const t = await tree(instance, w);
    expect(t.pins.map((p) => p.containerId)).toContain(project.id);
    expect(t.items.filter((i) => i.id === project.id).map((i) => i.kind)).toEqual(['area']);
    // An area has no status to set.
    const refused = await call<ApiErrorBody>(instance, 'PATCH', `/api/w/${w}/items/${project.id}`, { expectedVersion: 3, status: 'active' });
    expect([refused.status, refused.body.error]).toEqual([400, 'invalid-input']);

    const back = await call(instance, 'PATCH', `/api/w/${w}/items/${project.id}`, { expectedVersion: 3, kind: 'project' });
    expect(ItemWriteResponse.parse(back.body).item).toMatchObject({ id: project.id, kind: 'project', status: 'waiting', version: 4 });

    // One history: create, status line, area, project; every version an audit-log row of the same ID.
    const audit = dumpDatabaseFile(workspaceFile(instance, w)).tables['audit_log'];
    if (!audit) throw new Error('no audit_log');
    const col = (name: string) => audit.columns.indexOf(name);
    const rows = audit.rows.filter((r) => r[col('entity_id')] === `'${project.id}'`).map((r) => [r[col('version_no')], r[col('summary_code')]])
      .sort((a, b) => Number(a[0]) - Number(b[0]));
    expect(rows).toEqual([
      ['1', "'create'"],
      ['2', "'update:status_line'"],
      ['3', "'update:kind'"],
      ['4', "'update:kind'"],
    ]);
    expect(await health(instance)).toMatchObject({ ok: true });
  });

  it('an area changed to a project without a status becomes active', async () => {
    const instance = await start();
    const w = await firstWorkspace(instance);
    const area = await create(instance, w, { kind: 'area', name: 'Paloturvallisuus' });
    expect(area.status).toBeNull();
    const res = await call(instance, 'PATCH', `/api/w/${w}/items/${area.id}`, { expectedVersion: 1, kind: 'project' });
    expect(ItemWriteResponse.parse(res.body).item).toMatchObject({ id: area.id, kind: 'project', status: 'active' });
  });
});

describe('C3: a folder that is not empty cannot be deleted; an item moves from one folder to another', () => {
  it('moves an item between folders, refuses to delete a folder with an item or a subfolder, deletes it when empty', async () => {
    const instance = await start();
    const w = await firstWorkspace(instance);
    const a = await createFolder(instance, w, 'Pakkaamo');
    const b = await createFolder(instance, w, 'Pullotus');
    const sub = await createFolder(instance, w, 'Linja 2', b.id);
    const item = await create(instance, w, { kind: 'project', name: 'Etikettilinja', folderId: a.id });

    const notEmpty = await call<ApiErrorBody>(instance, 'DELETE', `/api/w/${w}/folders/${a.id}`, { expectedVersion: a.version });
    expect([notEmpty.status, notEmpty.body.error]).toEqual([409, 'folder-not-empty']);
    const hasSub = await call<ApiErrorBody>(instance, 'DELETE', `/api/w/${w}/folders/${b.id}`, { expectedVersion: b.version });
    expect([hasSub.status, hasSub.body.error]).toEqual([409, 'folder-not-empty']);

    const moved = await call(instance, 'POST', `/api/w/${w}/items/${item.id}/move`, { expectedVersion: item.version, folderId: sub.id });
    expect(moved.status).toBe(200);
    expect(ItemWriteResponse.parse(moved.body).item).toMatchObject({ id: item.id, folderId: sub.id, version: 2 });
    expect((await getItem(instance, w, item.id)).folderPath.map((f) => f.name)).toEqual(['Pullotus', 'Linja 2']);

    const deleted = await call(instance, 'DELETE', `/api/w/${w}/folders/${a.id}`, { expectedVersion: a.version });
    expect(deleted.status).toBe(200);
    expect(FolderResponse.parse(deleted.body).folder.id).toBe(a.id);
    expect((await tree(instance, w)).folders.map((f) => f.id)).not.toContain(a.id);
    // An item cannot go into a folder in the trash.
    const intoTrash = await call<ApiErrorBody>(instance, 'POST', `/api/w/${w}/items/${item.id}/move`, { expectedVersion: 2, folderId: a.id });
    expect([intoTrash.status, intoTrash.body.error]).toEqual([409, 'deleted']);
    // Items in the trash do not keep a folder from being deleted.
    const trashed = await create(instance, w, { kind: 'area', name: 'Vanha', folderId: sub.id });
    expect((await call(instance, 'DELETE', `/api/w/${w}/items/${trashed.id}`, { expectedVersion: 1 })).status).toBe(200);
    expect((await call(instance, 'POST', `/api/w/${w}/items/${item.id}/move`, { expectedVersion: 2, folderId: null })).status).toBe(200);
    expect((await call(instance, 'DELETE', `/api/w/${w}/folders/${sub.id}`, { expectedVersion: sub.version })).status).toBe(200);
    expect(await health(instance)).toMatchObject({ ok: true });
  });

  it('the seeded folders: a folder with a project is refused, the empty one is deleted', async () => {
    const instance = await start();
    const w = await firstWorkspace(instance);
    const t = await tree(instance, w);
    const byName = (name: string) => t.folders.find((f) => f.name === name);
    expect(t.folders.map((f) => f.name)).not.toContain(SEED_FOLDERS.deleted);
    const lines = byName(SEED_FOLDERS.lines);
    const empty = byName(SEED_FOLDERS.empty);
    if (!lines || !empty) throw new Error('seed folders');
    expect((await call<ApiErrorBody>(instance, 'DELETE', `/api/w/${w}/folders/${lines.id}`, { expectedVersion: lines.version })).body.error).toBe('folder-not-empty');
    expect((await call(instance, 'DELETE', `/api/w/${w}/folders/${empty.id}`, { expectedVersion: empty.version })).status).toBe(200);
  });
});

describe('folders and order (spec UC30: created, renamed, moved, reordered and deleted)', () => {
  it('renames and nests folders, refuses a folder inside itself, and reorders items and folders', async () => {
    const instance = await start();
    const w = await firstWorkspace(instance);
    const top = await createFolder(instance, w, 'Projektit');
    const child = await createFolder(instance, w, 'Aktiiviset', top.id);
    const renamed = await call(instance, 'PATCH', `/api/w/${w}/folders/${child.id}`, { expectedVersion: 1, name: 'Käynnissä' });
    expect(FolderResponse.parse(renamed.body).folder).toMatchObject({ name: 'Käynnissä', version: 2 });
    const cycle = await call<ApiErrorBody>(instance, 'POST', `/api/w/${w}/folders/${top.id}/move`, { expectedVersion: 1, parentFolderId: child.id });
    expect([cycle.status, cycle.body.error]).toEqual([400, 'invalid-input']);
    const self = await call<ApiErrorBody>(instance, 'POST', `/api/w/${w}/folders/${top.id}/move`, { expectedVersion: 1, parentFolderId: top.id });
    expect([self.status, self.body.error]).toEqual([400, 'invalid-input']);
    const out = await call(instance, 'POST', `/api/w/${w}/folders/${child.id}/move`, { expectedVersion: 2, parentFolderId: null, afterId: null });
    expect(FolderResponse.parse(out.body).folder).toMatchObject({ parentFolderId: null, version: 3 });
    expect((await tree(instance, w)).folders.filter((f) => f.parentFolderId === null)[0]?.id).toBe(child.id);

    const one = await create(instance, w, { kind: 'project', name: 'Yksi', folderId: top.id });
    const two = await create(instance, w, { kind: 'project', name: 'Kaksi', folderId: top.id });
    const three = await create(instance, w, { kind: 'area', name: 'Kolme', folderId: top.id });
    const order = async () => (await tree(instance, w)).items.filter((i) => i.folderId === top.id).map((i) => i.name);
    expect(await order()).toEqual(['Yksi', 'Kaksi', 'Kolme']);
    await call(instance, 'POST', `/api/w/${w}/items/${three.id}/move`, { expectedVersion: 1, folderId: top.id, afterId: null });
    expect(await order()).toEqual(['Kolme', 'Yksi', 'Kaksi']);
    await call(instance, 'POST', `/api/w/${w}/items/${one.id}/move`, { expectedVersion: 1, folderId: top.id, afterId: two.id });
    expect(await order()).toEqual(['Kolme', 'Kaksi', 'Yksi']);
    const notSibling = await call<ApiErrorBody>(instance, 'POST', `/api/w/${w}/items/${two.id}/move`, { expectedVersion: 1, folderId: null, afterId: one.id });
    expect([notSibling.status, notSibling.body.error]).toEqual([400, 'invalid-input']);
  });
});

describe('projects and areas: input, optimistic locking, capture codes, pins, events, isolation', () => {
  it('refuses invalid input and a stale version, and changes nothing', async () => {
    const instance = await start();
    const w = await firstWorkspace(instance);
    const item = await create(instance, w, { kind: 'project', name: '  Energiamittaus  ' });
    expect(item).toMatchObject({ name: 'Energiamittaus', status: 'active', rank: expect.any(String) });
    const before = dumpDatabaseFile(workspaceFile(instance, w));
    for (const [method, url, body] of [
      ['POST', `/api/w/${w}/items`, { kind: 'inbox', name: 'x' }],
      ['POST', `/api/w/${w}/items`, { kind: 'project', name: '' }],
      ['POST', `/api/w/${w}/items`, { kind: 'project', name: 'x', colour: 'red' }],
      ['POST', `/api/w/${w}/items`, { kind: 'area', name: 'x', status: 'active' }],
      ['POST', `/api/w/${w}/items`, { kind: 'project', name: 'x', captureCode: 'a b' }],
      ['PATCH', `/api/w/${w}/items/${item.id}`, { expectedVersion: 1 }],
      ['PATCH', `/api/w/${w}/items/${item.id}`, { expectedVersion: 1, reviewDate: '20.1.2026' }],
      ['PATCH', `/api/w/${w}/items/${item.id}`, { expectedVersion: 1, statusLine: 'a\nb\nc\nd' }],
      ['PATCH', `/api/w/${w}/items/${item.id}`, { expectedVersion: 1, status: 'paused' }],
      ['POST', `/api/w/${w}/folders`, { name: '\u0007' }],
      ['POST', `/api/w/${w}/items/${item.id}/move`, { folderId: null }],
    ] as const) {
      const res = await call<ApiErrorBody>(instance, method, url, body);
      expect([method, JSON.stringify(body), res.status, res.body.error]).toEqual([method, JSON.stringify(body), 400, 'invalid-input']);
    }
    const missing = await call<ApiErrorBody>(instance, 'POST', `/api/w/${w}/items`, { kind: 'project', name: 'x', folderId: '01KF0E44M0NSXCHFXDER000000' });
    expect([missing.status, missing.body.error]).toEqual([404, 'not-found']);
    expect((await call<ApiErrorBody>(instance, 'GET', `/api/w/${w}/items/01KF0E44M0NSXCHFXDER000000`)).status).toBe(404);
    expect(dumpDatabaseFile(workspaceFile(instance, w))).toEqual(before);

    const renamed = await call(instance, 'PATCH', `/api/w/${w}/items/${item.id}`, { expectedVersion: 1, name: 'Energia' });
    expect(renamed.status).toBe(200);
    const stale = await call<ApiErrorBody>(instance, 'PATCH', `/api/w/${w}/items/${item.id}`, { expectedVersion: 1, name: 'Toinen' });
    expect([stale.status, stale.body.error]).toEqual([409, 'version-conflict']);
    expect(stale.body.current).toMatchObject({ id: item.id, name: 'Energia', version: 2 });
  });

  it('a capture code is unique among projects and areas, whatever its case; the trash included', async () => {
    const instance = await start();
    const w = await firstWorkspace(instance);
    // The seed has `covec` on a project.
    const taken = await call<ApiErrorBody>(instance, 'POST', `/api/w/${w}/items`, { kind: 'area', name: 'Toinen', captureCode: 'COVEC' });
    expect([taken.status, taken.body.error]).toEqual([409, 'capture-code-taken']);
    const old = await create(instance, w, { kind: 'project', name: 'Vanha', captureCode: 'kj' });
    await call(instance, 'DELETE', `/api/w/${w}/items/${old.id}`, { expectedVersion: 1 });
    const other = await create(instance, w, { kind: 'project', name: 'Uusi' });
    const again = await call<ApiErrorBody>(instance, 'PATCH', `/api/w/${w}/items/${other.id}`, { expectedVersion: 1, captureCode: 'KJ' });
    expect([again.status, again.body.error]).toEqual([409, 'capture-code-taken']);
    const own = await call(instance, 'PATCH', `/api/w/${w}/items/${other.id}`, { expectedVersion: 1, captureCode: 'Uusi' });
    expect(ItemWriteResponse.parse(own.body).item.captureCode).toBe('uusi');
  });

  it('pins are per user: pin, unpin and pin again restores the same pin row; the tree lists live pinned items only', async () => {
    const instance = await start();
    const w = await firstWorkspace(instance);
    const seeded = await tree(instance, w);
    const names = (t: TreeResponse) => t.pins.map((p) => t.items.find((i) => i.id === p.containerId)?.name);
    expect(names(seeded)).toEqual([SEED_ITEMS.covec, SEED_ITEMS.factoryIt]);
    const item = await create(instance, w, { kind: 'area', name: 'Tavi' });
    expect((await call(instance, 'PUT', `/api/w/${w}/pins/${item.id}`)).body).toEqual({ pinned: true });
    expect((await call(instance, 'PUT', `/api/w/${w}/pins/${item.id}`)).body).toEqual({ pinned: true });
    const first = (await tree(instance, w)).pins.find((p) => p.containerId === item.id);
    expect(names(await tree(instance, w))).toEqual([SEED_ITEMS.covec, SEED_ITEMS.factoryIt, 'Tavi']);
    expect((await call(instance, 'DELETE', `/api/w/${w}/pins/${item.id}`)).body).toEqual({ pinned: false });
    expect((await getItem(instance, w, item.id)).pinned).toBe(false);
    expect((await call(instance, 'PUT', `/api/w/${w}/pins/${item.id}`)).body).toEqual({ pinned: true });
    expect((await tree(instance, w)).pins.find((p) => p.containerId === item.id)?.id).toBe(first?.id);
    // A pinned item in the trash leaves the pinned list.
    const current = (await getItem(instance, w, item.id)).item;
    await call(instance, 'DELETE', `/api/w/${w}/items/${item.id}`, { expectedVersion: current.version });
    expect(names(await tree(instance, w))).toEqual([SEED_ITEMS.covec, SEED_ITEMS.factoryIt]);
    const deletedPin = await call<ApiErrorBody>(instance, 'PUT', `/api/w/${w}/pins/${item.id}`);
    expect([deletedPin.status, deletedPin.body.error]).toEqual([409, 'deleted']);
    expect(await health(instance)).toMatchObject({ ok: true });
  });

  it('every write publishes its change event with the workspace, and a workspace sees none of another one', async () => {
    const instance = await start();
    const [w, other] = await workspaceIds(instance);
    if (!w || !other) throw new Error('workspaces');
    const stream = await openEventStream(instance);
    try {
      const item = await create(instance, w, { kind: 'project', name: 'Tapahtuma' });
      expect(await stream.next((e) => e.entity === 'container' && e.ids.includes(item.id))).toMatchObject({ op: 'create', workspaceId: w });
      const folder = await createFolder(instance, w, 'Kansio');
      expect(await stream.next((e) => e.entity === 'folder' && e.ids.includes(folder.id))).toMatchObject({ op: 'create', workspaceId: w });
      await call(instance, 'PUT', `/api/w/${w}/pins/${item.id}`);
      expect(await stream.next((e) => e.entity === 'pin')).toMatchObject({ op: 'create', workspaceId: w });
      // Workspace isolation: the item is not found through the other workspace, and not in its tree.
      expect((await call<ApiErrorBody>(instance, 'GET', `/api/w/${other}/items/${item.id}`)).status).toBe(404);
      expect((await call<ApiErrorBody>(instance, 'PATCH', `/api/w/${other}/items/${item.id}`, { expectedVersion: 1, name: 'x' })).status).toBe(404);
      expect((await tree(instance, other)).items.map((i) => i.id)).not.toContain(item.id);
    } finally {
      stream.close();
    }
    const stranger = await call<ApiErrorBody>(instance, 'GET', '/api/w/01KF0E44M0NSXCHWSRKSPACE00/tree');
    expect([stranger.status, stranger.body.error]).toEqual([403, 'not-a-member']);
  });
});
