// The trash over HTTP (task T-026 C1, C2, C3 server side, O5, O6, O7; spec UC28; § 12.5 "Trash":
// restore returns an item to its place with history intact, restoring into a deleted project offers
// the two choices, restoring a project restores what was deleted with it and nothing else).
//
// The instance has a fixed clock, so every delete of a test has the same `deleted_at` instant; the
// rule "deleted with it" must not depend on the time (see apps/server/src/trash/trash.ts).
import path from 'node:path';
import {
  type ApiErrorBody,
  type ContainerItem,
  RestoreResponse,
  type Task,
  TaskListResponse,
  TaskResponse,
  type TrashItem,
  TrashListResponse,
  TreeResponse,
  WorkspaceListResponse,
} from '@valmu/schema';
import {
  dumpDatabaseFile,
  isErrorLine,
  type IsolatedInstance,
  openEventStream,
  SEED_FOLDERS,
  SEED_ITEMS,
  SEED_LOCATIONS,
  SEED_MEETINGS,
  SEED_NOTES,
  SEED_ORGANIZATIONS,
  SEED_PEOPLE,
  SEED_SITES,
  SEED_TASKS,
  SEED_ATTACHMENTS,
  SEED_TAGS,
  SEED_VIEWS,
  SEED_CUSTOM_FIELDS,
  SEED_LINKS,
  startIsolatedInstance,
  WORKSPACE_NAMES,
} from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

const NOW = '2026-01-15T09:00:00.000Z';
const OWNER = 'Åsa Öhman';

interface Ctx {
  instance: IsolatedInstance;
  w: string;
  inbox: string;
  covec: string;
  factoryIt: string;
}

async function setup(): Promise<Ctx> {
  const instance = await startIsolatedInstance({ workspaces: 2 });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seeded workspace missing');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body);
  const item = (name: string) => {
    const found = tree.items.find((i) => i.name === name);
    if (!found) throw new Error(`no ${name}`);
    return found.id;
  };
  return { instance, w, inbox: tree.inbox.id, covec: item(SEED_ITEMS.covec), factoryIt: item(SEED_ITEMS.factoryIt) };
}

async function trash(ctx: Ctx, query = ''): Promise<TrashItem[]> {
  const res = await call(ctx.instance, 'GET', `/api/w/${ctx.w}/trash${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return TrashListResponse.parse(res.body).items;
}

async function inTrash(ctx: Ctx, title: string): Promise<TrashItem> {
  const found = (await trash(ctx)).find((i) => i.title === title);
  if (!found) throw new Error(`${title} is not in the trash`);
  return found;
}

async function restore(ctx: Ctx, item: TrashItem, parent?: 'restore' | 'detach'): Promise<RestoreResponse> {
  const res = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/${item.entity}/${item.id}/restore`, { expectedVersion: item.version, ...(parent ? { parent } : {}) });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return RestoreResponse.parse(res.body);
}

async function tasks(ctx: Ctx, containerId: string): Promise<Task[]> {
  const res = await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tasks?containerId=${containerId}`);
  expect(res.status).toBe(200);
  return TaskListResponse.parse(res.body).tasks;
}

async function task(ctx: Ctx, id: string): Promise<Task> {
  return TaskResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tasks/${id}`)).body).task;
}

async function createTask(ctx: Ctx, body: Record<string, unknown>): Promise<Task> {
  const res = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return TaskResponse.parse(res.body).task;
}

async function createItem(ctx: Ctx, body: Record<string, unknown>): Promise<ContainerItem> {
  const res = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/items`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body as { item: ContainerItem }).item;
}

async function item(ctx: Ctx, id: string): Promise<ContainerItem> {
  return (await call<{ item: ContainerItem }>(ctx.instance, 'GET', `/api/w/${ctx.w}/items/${id}`)).body.item;
}

async function remove(ctx: Ctx, kind: 'tasks' | 'items' | 'folders', row: { id: string; version: number }): Promise<void> {
  const res = await call(ctx.instance, 'DELETE', `/api/w/${ctx.w}/${kind}/${row.id}`, { expectedVersion: row.version });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

const titles = (rows: { title: string }[]) => rows.map((r) => r.title);
const file = (ctx: Ctx) => path.join(ctx.instance.dataDir, ctx.w, 'data.db');

/** The audit-log rows of one row: [version_no, summary_code]. */
function history(ctx: Ctx, id: string): string[][] {
  const audit = dumpDatabaseFile(file(ctx)).tables['audit_log'];
  if (!audit) throw new Error('no audit_log');
  const col = (name: string) => audit.columns.indexOf(name);
  return audit.rows
    .filter((r) => r[col('entity_id')] === `'${id}'`)
    .map((r) => [String(r[col('version_no')]), String(r[col('summary_code')]).replace(/^'|'$/g, '')])
    .sort((a, b) => Number(a[0]) - Number(b[0]));
}

async function healthOk(ctx: Ctx): Promise<boolean> {
  return (await call<{ invariants: { ok: boolean } }>(ctx.instance, 'GET', '/api/health')).body.invariants.ok;
}

describe('C1: the trash lists deleted items with type, title, origin, who and when; filter by type, search by title', () => {
  it('the seeded trash, then a task and a project deleted through the API', async () => {
    const ctx = await setup();
    const seeded = await trash(ctx);
    const project = seeded.find((i) => i.title === SEED_ITEMS.trashed);
    const parent = seeded.find((i) => i.title === SEED_TASKS.withProject);
    expect(project).toMatchObject({
      entity: 'container',
      type: 'project',
      deletedAt: NOW,
      deletedBy: { name: OWNER },
      origin: { entity: 'folder', type: 'folder', title: SEED_FOLDERS.business, inTrash: false },
      deletedWith: null,
      parentInTrash: null,
    });
    expect(parent).toMatchObject({
      entity: 'task',
      type: 'task',
      origin: { entity: 'container', type: 'project', title: SEED_ITEMS.trashed, inTrash: true },
      deletedWith: { entity: 'container', title: SEED_ITEMS.trashed },
      parentInTrash: { entity: 'container', title: SEED_ITEMS.trashed },
    });
    expect(seeded.find((i) => i.title === SEED_TASKS.withParent)).toMatchObject({
      deletedWith: { entity: 'task', type: 'task', title: SEED_TASKS.withProject, inTrash: true },
      parentInTrash: { entity: 'task', title: SEED_TASKS.withProject },
    });
    expect(seeded.find((i) => i.title === SEED_TASKS.trashedEarlier)).toMatchObject({ deletedWith: null, parentInTrash: { title: SEED_ITEMS.trashed } });
    // A subtask in the trash whose parent is live: a plain restore.
    expect(seeded.find((i) => i.title === SEED_TASKS.trialTrashed)).toMatchObject({ origin: { title: SEED_ITEMS.covec, inTrash: false }, parentInTrash: null });
    expect(seeded.find((i) => i.title === SEED_FOLDERS.deleted)).toMatchObject({ entity: 'folder', type: 'folder', origin: null });
    // Not listed: the Inbox, pins, the area that was deleted and restored.
    expect(titles(seeded)).not.toContain(SEED_ITEMS.heating);
    expect(titles(seeded).sort()).toEqual(
      [
        SEED_ITEMS.trashed,
        SEED_FOLDERS.deleted,
        SEED_TASKS.trashed,
        SEED_TASKS.trialTrashed,
        SEED_TASKS.trashedEarlier,
        SEED_TASKS.withProject,
        SEED_TASKS.withParent,
        SEED_PEOPLE.trashed,
        SEED_ORGANIZATIONS.trashed,
        // T-015: the seeded log entry in the trash.
        SEED_NOTES.logTrashed,
        // T-013: the seeded site in the trash with its location, and a location deleted on its own.
        SEED_SITES.trashed,
        SEED_LOCATIONS.withSite,
        SEED_LOCATIONS.trashed,
        // T-017: the seeded agenda topic in the trash (its outcome is never listed).
        SEED_MEETINGS.trashed,
        // T-016: the seeded attachment in the trash.
        SEED_ATTACHMENTS.trashed,
        // T-019: the seeded tag in the trash (its link is never listed) and the saved view in the trash.
        SEED_TAGS.trashed,
        SEED_VIEWS.trashed,
        // T-023: the seeded custom field in the trash (its value is never listed) and the link in the trash.
        SEED_CUSTOM_FIELDS.trashed,
        SEED_LINKS.trashed,
      ].sort(),
    );

    // A task and a project deleted through the API join the list, with where they were and who deleted them.
    const install = (await tasks(ctx, ctx.covec)).find((t) => t.title === SEED_TASKS.install);
    if (!install) throw new Error('seed');
    await remove(ctx, 'tasks', install);
    const energy = (await createItem(ctx, { kind: 'project', name: 'Roskiin menevä 🗑️' })) as ContainerItem;
    await remove(ctx, 'items', energy);
    const after = await trash(ctx);
    expect(after.find((i) => i.id === install.id)).toMatchObject({
      type: 'task',
      title: SEED_TASKS.install,
      deletedBy: { name: OWNER },
      origin: { type: 'project', title: SEED_ITEMS.covec, inTrash: false },
    });
    expect(after.find((i) => i.id === energy.id)).toMatchObject({ type: 'project', origin: null, deletedBy: { name: OWNER } });

    // Filter by type, search by a part of the title (case-insensitive), both together.
    expect((await trash(ctx, '?type=project')).map((i) => i.type)).toEqual(['project', 'project']);
    expect((await trash(ctx, '?type=folder')).map((i) => i.title)).toEqual([SEED_FOLDERS.deleted]);
    expect(titles(await trash(ctx, '?q=VANHA')).sort()).toEqual([SEED_ITEMS.trashed, SEED_TASKS.trialTrashed].sort());
    expect(titles(await trash(ctx, `?type=task&q=${encodeURIComponent('vanha')}`))).toEqual([SEED_TASKS.trialTrashed]);
    expect(await trash(ctx, '?q=ei%20mit%C3%A4%C3%A4n')).toEqual([]);
    const bad = await call<ApiErrorBody>(ctx.instance, 'GET', `/api/w/${ctx.w}/trash?type=pin`);
    expect([bad.status, bad.body.error]).toEqual([400, 'invalid-input']);
    expect(await healthOk(ctx)).toBe(true);
  });
});

describe('C2 and O6: a project delete takes its tasks along; its restore brings back exactly those', () => {
  it('the seeded project: restoring it brings back the task and subtask deleted with it, not the task deleted on its own before (T1)', async () => {
    const ctx = await setup();
    const project = await inTrash(ctx, SEED_ITEMS.trashed);
    const earlier = await inTrash(ctx, SEED_TASKS.trashedEarlier);
    const parent = await inTrash(ctx, SEED_TASKS.withProject);
    const child = await inTrash(ctx, SEED_TASKS.withParent);
    // The seed deleted `earlier` at the same instant as the project: only the audit row tells them apart.
    expect([earlier.deletedAt, parent.deletedAt, child.deletedAt]).toEqual([project.deletedAt, project.deletedAt, project.deletedAt]);
    expect(history(ctx, earlier.id).at(-1)?.[1]).toBe('delete');
    expect(history(ctx, parent.id).at(-1)?.[1]).toBe(`delete:with:container:${project.id}`);
    expect(history(ctx, child.id).at(-1)?.[1]).toBe(`delete:with:task:${parent.id}`);

    const result = await restore(ctx, project);
    expect(result.restored).toEqual([
      { entity: 'container', id: project.id },
      { entity: 'task', id: parent.id },
      { entity: 'task', id: child.id },
    ]);
    expect(titles(await tasks(ctx, project.id))).toEqual([SEED_TASKS.withProject, SEED_TASKS.withParent]);
    expect((await task(ctx, earlier.id)).deletedAt).toBe(NOW);
    expect(titles(await trash(ctx))).toContain(SEED_TASKS.trashedEarlier);
    expect(titles(await trash(ctx))).not.toContain(SEED_ITEMS.trashed);
    // Back in its folder, in the tree; its history: created, deleted, restored (nothing rewritten).
    expect((await item(ctx, project.id)).folderId).toBe(project.origin?.id);
    expect(TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tree`)).body).items.map((i) => i.name)).toContain(SEED_ITEMS.trashed);
    expect(history(ctx, parent.id)).toEqual([
      ['1', 'create'],
      ['2', `delete:with:container:${project.id}`],
      ['3', 'restore'],
    ]);
    expect(await healthOk(ctx)).toBe(true);
  });

  it('through the API: the delete moves the live tasks in one batch, the restore brings them back; one deleted before stays', async () => {
    const ctx = await setup();
    const project = await createItem(ctx, { kind: 'area', name: 'Kunnossapito' });
    const a = await createTask(ctx, { containerId: project.id, title: 'A', priority: 1, dueDate: '2026-02-01' });
    const a1 = await createTask(ctx, { parentTaskId: a.id, title: 'A1', status: 'done' });
    const b = await createTask(ctx, { containerId: project.id, title: 'B' });
    await remove(ctx, 'tasks', b);

    const stream = await openEventStream(ctx.instance);
    try {
      await remove(ctx, 'items', await item(ctx, project.id));
      // One batch: the container and its two live tasks, each entity in one event.
      const event = await stream.next((e) => e.entity === 'task' && e.op === 'delete');
      expect(event.ids.sort()).toEqual([a.id, a1.id].sort());
    } finally {
      stream.close();
    }
    expect(await tasks(ctx, project.id)).toEqual([]);
    expect((await task(ctx, a.id)).deletedAt).toBe(NOW);
    expect(await healthOk(ctx)).toBe(true);

    const restored = await restore(ctx, await inTrash(ctx, 'Kunnossapito'));
    expect(restored.restored.map((r) => r.id)).toEqual([project.id, a.id, a1.id]);
    // Back as they were: the same values, the subtask under its parent.
    const back = await tasks(ctx, project.id);
    expect(titles(back)).toEqual(['A', 'A1']);
    expect(back[0]).toMatchObject({ priority: 1, dueDate: '2026-02-01', rank: a.rank, version: a.version + 2 });
    expect(back[1]).toMatchObject({ parentTaskId: a.id, status: 'done' });
    expect((await task(ctx, b.id)).deletedAt).toBe(NOW);
    expect(await healthOk(ctx)).toBe(true);
  });

  it('a parent task deleted with its subtasks: its restore brings back those, not a subtask deleted on its own before', async () => {
    const ctx = await setup();
    const trial = (await tasks(ctx, ctx.covec)).find((t) => t.title === SEED_TASKS.trial);
    if (!trial) throw new Error('seed');
    await remove(ctx, 'tasks', trial);
    const result = await restore(ctx, await inTrash(ctx, SEED_TASKS.trial));
    expect(result.restored).toHaveLength(5);
    expect(titles(await tasks(ctx, ctx.covec)).slice(0, 5)).toEqual([SEED_TASKS.trial, ...SEED_TASKS.trialSubtasks]);
    expect(titles(await trash(ctx))).toContain(SEED_TASKS.trialTrashed);
    expect(await healthOk(ctx)).toBe(true);
  });
});

describe('C3 (server): restoring a task whose project is in the trash offers two choices, and each works', () => {
  it('without a choice: 409 parent-in-trash and nothing changes; "restore both" brings the project back with what was deleted with it', async () => {
    const ctx = await setup();
    const earlier = await inTrash(ctx, SEED_TASKS.trashedEarlier);
    const before = dumpDatabaseFile(file(ctx));
    const refused = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/task/${earlier.id}/restore`, { expectedVersion: earlier.version });
    expect([refused.status, refused.body.error]).toEqual([409, 'parent-in-trash']);
    expect(dumpDatabaseFile(file(ctx))).toEqual(before);

    const project = await inTrash(ctx, SEED_ITEMS.trashed);
    const parent = await inTrash(ctx, SEED_TASKS.withProject);
    const child = await inTrash(ctx, SEED_TASKS.withParent);
    const result = await restore(ctx, earlier, 'restore');
    // The task first, then the project and what was deleted with the project.
    expect(result.restored.map((r) => r.id)).toEqual([earlier.id, project.id, parent.id, child.id]);
    expect((await item(ctx, project.id)).deletedAt).toBeNull();
    expect(titles(await tasks(ctx, project.id))).toEqual([SEED_TASKS.trashedEarlier, SEED_TASKS.withProject, SEED_TASKS.withParent]);
    expect(await healthOk(ctx)).toBe(true);
  });

  it('"restore into the Inbox": the task goes last into the Inbox and the project stays in the trash; a subtask whose parent is in the trash becomes a top-level task there', async () => {
    const ctx = await setup();
    const earlier = await inTrash(ctx, SEED_TASKS.trashedEarlier);
    const project = await inTrash(ctx, SEED_ITEMS.trashed);
    const result = await restore(ctx, earlier, 'detach');
    expect(result.restored).toEqual([{ entity: 'task', id: earlier.id }]);
    expect(titles(await tasks(ctx, ctx.inbox))).toEqual([SEED_TASKS.call, SEED_TASKS.order, SEED_TASKS.report, SEED_TASKS.trashedEarlier]);
    expect((await item(ctx, project.id)).deletedAt).toBe(NOW);

    // The subtask deleted with its parent: its place is the parent task, which is in the trash.
    const child = await inTrash(ctx, SEED_TASKS.withParent);
    const refused = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/task/${child.id}/restore`, { expectedVersion: child.version });
    expect([refused.status, refused.body.error]).toEqual([409, 'parent-in-trash']);
    await restore(ctx, child, 'detach');
    expect(await task(ctx, child.id)).toMatchObject({ containerId: ctx.inbox, parentTaskId: null, deletedAt: null });
    expect(titles(await tasks(ctx, ctx.inbox)).at(-1)).toBe(SEED_TASKS.withParent);
    // The history keeps every step: create, delete, restore, the move into the Inbox.
    expect(history(ctx, earlier.id).map((h) => h[1])).toEqual(['create', 'delete', 'restore', 'update:container_id,rank']);
    expect(await healthOk(ctx)).toBe(true);
  });

  it('a restored parent task: its subtask deleted with it follows it into the Inbox', async () => {
    const ctx = await setup();
    await restore(ctx, await inTrash(ctx, SEED_TASKS.withProject), 'detach');
    const parent = (await tasks(ctx, ctx.inbox)).find((t) => t.title === SEED_TASKS.withProject);
    const child = (await tasks(ctx, ctx.inbox)).find((t) => t.title === SEED_TASKS.withParent);
    expect(child).toMatchObject({ parentTaskId: parent?.id, containerId: ctx.inbox });
    // The project restored later brings back nothing more: its task left with the restore into the Inbox.
    const result = await restore(ctx, await inTrash(ctx, SEED_ITEMS.trashed));
    expect(result.restored).toHaveLength(1);
    expect(await healthOk(ctx)).toBe(true);
  });
});

describe('O5: a project or area whose folder is in the trash', () => {
  it('without a choice 409; "restore both" brings the folder chain back; "top level" leaves the folder in the trash', async () => {
    const ctx = await setup();
    const make = async (name: string, parentFolderId: string | null) => {
      const res = await call<{ folder: { id: string; version: number } }>(ctx.instance, 'POST', `/api/w/${ctx.w}/folders`, { name, parentFolderId });
      expect(res.status).toBe(201);
      return res.body.folder;
    };
    const outer = await make('Ulompi', null);
    const inner = await make('Sisempi', outer.id);
    const p = await createItem(ctx, { kind: 'project', name: 'Kansiossa', folderId: inner.id });
    const q = await createItem(ctx, { kind: 'project', name: 'Toinen kansiossa', folderId: inner.id });
    await remove(ctx, 'items', p);
    await remove(ctx, 'items', q);
    // T-010 (D-030): a folder whose content is in the trash can be deleted.
    await remove(ctx, 'folders', inner);
    await remove(ctx, 'folders', outer);
    const listed = await inTrash(ctx, 'Kansiossa');
    expect(listed.parentInTrash).toMatchObject({ entity: 'folder', title: 'Sisempi' });
    const refused = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/container/${p.id}/restore`, { expectedVersion: listed.version });
    expect([refused.status, refused.body.error]).toEqual([409, 'parent-in-trash']);

    const both = await restore(ctx, listed, 'restore');
    expect(both.restored).toEqual([
      { entity: 'container', id: p.id },
      { entity: 'folder', id: outer.id },
      { entity: 'folder', id: inner.id },
    ]);
    const tree = TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tree`)).body);
    expect(tree.folders.find((f) => f.id === inner.id)?.parentFolderId).toBe(outer.id);
    expect(tree.items.find((i) => i.id === p.id)?.folderId).toBe(inner.id);
    // The other project of the folder stays in the trash: it was not deleted with the folder.
    expect(tree.items.map((i) => i.id)).not.toContain(q.id);

    // Top level: the folder stays in the trash.
    await remove(ctx, 'items', await item(ctx, p.id));
    const folderNow = tree.folders.find((f) => f.id === inner.id);
    if (!folderNow) throw new Error('folder');
    await remove(ctx, 'folders', folderNow);
    await restore(ctx, await inTrash(ctx, 'Toinen kansiossa'), 'detach');
    const after = TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tree`)).body);
    expect(after.items.find((i) => i.id === q.id)).toMatchObject({ folderId: null });
    expect(after.items.filter((i) => i.folderId === null).at(-1)?.id).toBe(q.id);
    expect(after.folders.map((f) => f.id)).not.toContain(inner.id);
    // A folder whose parent folder is in the trash gets the same choice.
    const outerNow = after.folders.find((f) => f.id === outer.id);
    if (!outerNow) throw new Error('folder');
    await remove(ctx, 'folders', outerNow);
    const innerListed = await inTrash(ctx, 'Sisempi');
    expect(innerListed.parentInTrash).toMatchObject({ entity: 'folder', id: outer.id });
    await restore(ctx, innerListed, 'detach');
    expect(TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tree`)).body).folders.find((f) => f.id === inner.id)?.parentFolderId).toBeNull();
    expect(await healthOk(ctx)).toBe(true);
  });
});

describe('O7: a subtask whose parent moved while the subtask was in the trash', () => {
  it('comes back into the parent current container', async () => {
    const ctx = await setup();
    const covec = await tasks(ctx, ctx.covec);
    const trial = covec.find((t) => t.title === SEED_TASKS.trial);
    const sensors = covec.find((t) => t.title === SEED_TASKS.trialSubtasks[1]);
    if (!trial || !sensors) throw new Error('seed');
    await remove(ctx, 'tasks', sensors);
    const moved = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks/${trial.id}/move`, { expectedVersion: trial.version, containerId: ctx.factoryIt });
    expect(moved.status).toBe(200);
    expect((await task(ctx, sensors.id)).containerId).toBe(ctx.covec);
    const result = await restore(ctx, await inTrash(ctx, SEED_TASKS.trialSubtasks[1]));
    expect(result.restored).toEqual([{ entity: 'task', id: sensors.id }]);
    expect(await task(ctx, sensors.id)).toMatchObject({ containerId: ctx.factoryIt, parentTaskId: trial.id, deletedAt: null });
    expect(titles(await tasks(ctx, ctx.factoryIt))).toContain(SEED_TASKS.trialSubtasks[1]);
    expect(await healthOk(ctx)).toBe(true);
  });
});

describe('people and organizations (T-014, D-035)', () => {
  it('are listed with their organization; a person comes back without its organization, which keeps its people', async () => {
    const ctx = await setup();
    const person = await inTrash(ctx, SEED_PEOPLE.trashed);
    const org = await inTrash(ctx, SEED_ORGANIZATIONS.trashed);
    expect(person).toMatchObject({
      entity: 'person',
      type: 'person',
      deletedBy: { name: OWNER },
      origin: { entity: 'organization', type: 'organization', title: SEED_ORGANIZATIONS.trashed, inTrash: true },
      deletedWith: null,
      // D-035: a live person may be in an organization in the trash, so no choice is needed.
      parentInTrash: null,
    });
    expect(org).toMatchObject({ entity: 'organization', type: 'organization', origin: null, parentInTrash: null });
    expect(titles(await trash(ctx, '?type=person'))).toEqual([SEED_PEOPLE.trashed]);
    expect(titles(await trash(ctx, '?type=organization'))).toEqual([SEED_ORGANIZATIONS.trashed]);

    expect((await restore(ctx, person)).restored).toEqual([{ entity: 'person', id: person.id }]);
    const people = (await call<{ people: { id: string; deletedAt: string | null; organizationId: string | null }[]; organizations: { id: string; deletedAt: string | null }[] }>(
      ctx.instance,
      'GET',
      `/api/w/${ctx.w}/people`,
    )).body;
    expect(people.people.find((p) => p.id === person.id)).toMatchObject({ deletedAt: null, organizationId: org.id });
    expect(people.organizations.find((o) => o.id === org.id)?.deletedAt).toBe(NOW);
    expect((await restore(ctx, org)).restored).toEqual([{ entity: 'organization', id: org.id }]);
    expect(titles(await trash(ctx)).filter((t) => t === SEED_PEOPLE.trashed || t === SEED_ORGANIZATIONS.trashed)).toEqual([]);
    expect(history(ctx, person.id).map((h) => h[1])).toEqual(['create', 'delete', 'restore']);
    expect(await healthOk(ctx)).toBe(true);
  });
});

describe('refusals', () => {
  it('an unknown table or row, a live item, a stale version and a bad body are refused and change nothing', async () => {
    const ctx = await setup();
    const before = dumpDatabaseFile(file(ctx));
    const trashed = await inTrash(ctx, SEED_TASKS.trashed);
    const live = (await tasks(ctx, ctx.inbox))[0];
    if (!live) throw new Error('seed');
    const cases: [string, unknown, number, string][] = [
      [`pin/${trashed.id}`, { expectedVersion: 1 }, 404, 'not-found'],
      [`task/01KF0E44M0NOSUCHTASK000000`, { expectedVersion: 1 }, 404, 'not-found'],
      [`container/${ctx.inbox}`, { expectedVersion: 1 }, 404, 'not-found'],
      [`task/${live.id}`, { expectedVersion: live.version }, 409, 'not-deleted'],
      [`task/${trashed.id}`, { expectedVersion: trashed.version - 1 }, 409, 'version-conflict'],
      [`task/${trashed.id}`, { expectedVersion: trashed.version, parent: 'both' }, 400, 'invalid-input'],
      [`task/${trashed.id}`, { expectedVersion: trashed.version, extra: 1 }, 400, 'invalid-input'],
    ];
    for (const [target, body, status, error] of cases) {
      const res = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/${target}/restore`, body);
      expect([target, res.status, res.body.error]).toEqual([target, status, error]);
    }
    expect(dumpDatabaseFile(file(ctx))).toEqual(before);
    // A plain restore of a task whose project is live: back in its place, with its history.
    const result = await restore(ctx, trashed);
    expect(result.restored).toEqual([{ entity: 'task', id: trashed.id }]);
    expect(titles(await tasks(ctx, ctx.covec)).at(-1)).toBe(SEED_TASKS.trashed);
    expect(history(ctx, trashed.id).map((h) => h[1])).toEqual(['create', 'delete', 'restore']);
  });
});
