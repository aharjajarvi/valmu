// The version history over HTTP (task T-027 C4, C6 server side; spec UC23, § 12.5 "Version
// history": restore creates a new version equal to the chosen one and leaves older ones untouched;
// § 6.1 undo and redo of the last action).
//
// Trap T1: a restore that overwrote an old version would pass a test that reads only the newest
// version, so the restore test reads all five versions after the restore and compares the first
// four with what they were before it.
import {
  type ApiErrorBody,
  HistoryResponse,
  InvariantCheckResponse,
  NoteResponse,
  parseWrites,
  RestoreVersionResponse,
  SeriesListResponse,
  type Task,
  TaskResponse,
  TreeResponse,
  UndoResponse,
  WorkspaceListResponse,
  WRITES_HEADER,
  type WriteRef,
} from '@valmu/schema';
import { isErrorLine, type IsolatedInstance, SEED_ITEMS, SEED_MEETINGS, startIsolatedInstance, WORKSPACE_NAMES } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(InvariantCheckResponse.parse((await call(i, 'POST', '/api/invariants/check')).body).violations).toEqual([]);
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

interface Ctx {
  instance: IsolatedInstance;
  w: string;
  inbox: string;
  covec: string;
}

async function setup(): Promise<Ctx> {
  const instance = await startIsolatedInstance({ workspaces: 1 });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seeded workspace missing');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body);
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  if (!covec) throw new Error('no Covec');
  return { instance, w, inbox: tree.inbox.id, covec };
}

/** A JSON call that also returns the versions of the `WRITES_HEADER`. */
async function write(ctx: Ctx, method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown; writes: WriteRef[] }> {
  const res = await ctx.instance.api(`/api/w/${ctx.w}${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
  const json: unknown = await res.json();
  return { status: res.status, body: json, writes: parseWrites(res.headers.get(WRITES_HEADER)) };
}

async function history(ctx: Ctx, entity: string, id: string): Promise<HistoryResponse> {
  const res = await call(ctx.instance, 'GET', `/api/w/${ctx.w}/history/${entity}/${id}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return HistoryResponse.parse(res.body);
}

async function task(ctx: Ctx, id: string): Promise<Task> {
  return TaskResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tasks/${id}`)).body).task;
}

async function patchTask(ctx: Ctx, t: Task, patch: Record<string, unknown>) {
  const res = await write(ctx, 'PATCH', `/tasks/${t.id}`, { expectedVersion: t.version, ...patch });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { task: TaskResponse.parse(res.body).task, writes: res.writes };
}

/** A new Inbox task with four versions: create, title, text, due date. */
async function fourVersions(ctx: Ctx): Promise<Task> {
  const created = await write(ctx, 'POST', '/tasks', { containerId: ctx.inbox, title: 'Versio yksi' });
  expect(created.status).toBe(201);
  let t = TaskResponse.parse(created.body).task;
  t = (await patchTask(ctx, t, { title: 'Versio kaksi åäö' })).task;
  t = (await patchTask(ctx, t, { bodyMd: '| a | b |\n|---|---|\n| 1 | 2 |\n' })).task;
  t = (await patchTask(ctx, t, { dueDate: '2026-02-01' })).task;
  return t;
}

describe('history of an item (UC23)', () => {
  it('lists the versions newest first with user, summary code and changed fields', async () => {
    const ctx = await setup();
    const t = await fourVersions(ctx);
    const h = await history(ctx, 'task', t.id);
    expect(h.versions.map((v) => v.versionNo)).toEqual([4, 3, 2, 1]);
    expect(h.versions.map((v) => v.summaryCode)).toEqual(['update:due_date', 'update:body_md', 'update:title', 'create']);
    expect(h.versions[0]?.changes).toEqual({ due_date: { old: null, new: '2026-02-01' } });
    expect(h.versions.every((v) => v.userName === 'Åsa Öhman')).toBe(true);
    expect(h).toMatchObject({ entity: 'task', id: t.id, version: t.version, deleted: false });
    // The owner is "me": the name of the person is given for the value.
    expect(Object.values(h.names)).toContain('Åsa Öhman');
  });

  it('answers 404 for an unknown kind of item or an unknown ID', async () => {
    const ctx = await setup();
    expect((await call<ApiErrorBody>(ctx.instance, 'GET', `/api/w/${ctx.w}/history/folder/${ctx.inbox}`)).status).toBe(404);
    expect((await call<ApiErrorBody>(ctx.instance, 'GET', `/api/w/${ctx.w}/history/task/01KF0E44M0KV7ZPC9NYXPXTX99`)).status).toBe(404);
  });

  it('C4, T1: restoring version 2 of 4 creates version 5 with the content of version 2; versions 1 to 4 are unchanged', async () => {
    const ctx = await setup();
    const t = await fourVersions(ctx);
    const before = (await history(ctx, 'task', t.id)).versions;
    expect(before).toHaveLength(4);
    const res = await write(ctx, 'POST', `/history/task/${t.id}/restore`, { versionNo: 2, expectedVersion: t.version });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(RestoreVersionResponse.parse(res.body)).toMatchObject({ versionNo: 5, skipped: [] });
    const after = (await history(ctx, 'task', t.id)).versions;
    // All five versions, read after the restore: the four old ones exactly as they were.
    expect(after.map((v) => v.versionNo)).toEqual([5, 4, 3, 2, 1]);
    expect(after.slice(1)).toEqual(before);
    expect(after[0]).toMatchObject({
      action: 'update',
      summaryCode: 'revert:2',
      changes: { body_md: { old: '| a | b |\n|---|---|\n| 1 | 2 |\n', new: null }, due_date: { old: '2026-02-01', new: null } },
    });
    const now = await task(ctx, t.id);
    expect(now).toMatchObject({ title: 'Versio kaksi åäö', bodyMd: null, dueDate: null, containerId: ctx.inbox });
    expect(res.writes).toEqual([{ entity: 'task', id: t.id, versionNo: 5 }]);
  });

  it('a restore of the version the item already has writes nothing; an outdated version or an item in the trash is refused', async () => {
    const ctx = await setup();
    const t = await fourVersions(ctx);
    const same = await write(ctx, 'POST', `/history/task/${t.id}/restore`, { versionNo: 4, expectedVersion: t.version });
    expect(RestoreVersionResponse.parse(same.body)).toMatchObject({ versionNo: null, version: t.version });
    const stale = await write(ctx, 'POST', `/history/task/${t.id}/restore`, { versionNo: 2, expectedVersion: t.version - 1 });
    expect([stale.status, (stale.body as ApiErrorBody).error]).toEqual([409, 'version-conflict']);
    const deleted = await write(ctx, 'DELETE', `/tasks/${t.id}`, { expectedVersion: t.version });
    expect(deleted.status).toBe(200);
    const h = await history(ctx, 'task', t.id);
    expect(h.deleted).toBe(true);
    const inTrash = await write(ctx, 'POST', `/history/task/${t.id}/restore`, { versionNo: 2, expectedVersion: h.version });
    expect([inTrash.status, (inTrash.body as ApiErrorBody).error]).toEqual([409, 'deleted']);
    expect((await history(ctx, 'task', t.id)).versions).toHaveLength(5);
  });

  it('a restored version does not merge with the next autosave', async () => {
    const ctx = await setup();
    const t = await fourVersions(ctx);
    const res = RestoreVersionResponse.parse((await write(ctx, 'POST', `/history/task/${t.id}/restore`, { versionNo: 2, expectedVersion: t.version })).body);
    await patchTask(ctx, { ...t, version: res.version }, { title: 'Autosave', merge: true });
    const h = await history(ctx, 'task', t.id);
    expect(h.versions.slice(0, 2).map((v) => v.summaryCode)).toEqual(['update:title', 'revert:2']);
  });

  it('restoring a note text keeps its link rows equal to the links of the text', async () => {
    const ctx = await setup();
    const created = await write(ctx, 'POST', '/notes', { type: 'note', containerId: ctx.covec, title: 'Linkit', bodyMd: `Katso [[project:${ctx.covec}]]` });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    let note = NoteResponse.parse(created.body).note;
    const edited = await write(ctx, 'PATCH', `/notes/${note.id}`, { expectedVersion: note.version, bodyMd: 'Ei linkkejä' });
    note = NoteResponse.parse(edited.body).note;
    const res = await write(ctx, 'POST', `/history/note/${note.id}/restore`, { versionNo: 1, expectedVersion: note.version });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // The restore wrote the note and its link row in one batch.
    expect(res.writes.map((w) => w.entity).sort()).toEqual(['link', 'note']);
    const backlinks = await call<{ links: unknown[] }>(ctx.instance, 'GET', `/api/w/${ctx.w}/notes/${note.id}`);
    expect(NoteResponse.parse(backlinks.body).note.bodyMd).toBe(`Katso [[project:${ctx.covec}]]`);
    // The invariant check of afterEach covers "link rows equal the links of the texts".
  });

  it('a project and a meeting have a history too', async () => {
    const ctx = await setup();
    const project = await history(ctx, 'container', ctx.covec);
    expect(project.versions.at(-1)?.summaryCode).toBe('create');
    expect(project.restorable).toContain('status_line');
    const series = SeriesListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/meetings/series`)).body).series;
    const meetingId = series.find((s) => s.name === SEED_MEETINGS.series)?.latestMeeting?.id;
    if (!meetingId) throw new Error('no seeded meeting');
    const meeting = await history(ctx, 'meeting', meetingId);
    expect(meeting.versions.at(-1)?.summaryCode).toBe('create');
    expect(meeting.restorable).toEqual(['title', 'body_md', 'date', 'attendee_ids_json', 'guest_names_json', 'location']);
  });
});

describe('undo and redo of the last action (spec § 6.1, C5 server side)', () => {
  it('every write answers with the versions it wrote', async () => {
    const ctx = await setup();
    const created = await write(ctx, 'POST', '/tasks', { containerId: ctx.inbox, title: 'Otsikko' });
    const t = TaskResponse.parse(created.body).task;
    expect(created.writes).toEqual([{ entity: 'task', id: t.id, versionNo: 1 }]);
    const read = await ctx.instance.api(`/api/w/${ctx.w}/tasks/${t.id}`);
    expect(read.headers.get(WRITES_HEADER)).toBeNull();
  });

  it('an undo sets the fields back as a new version; the undo of the undo redoes it', async () => {
    const ctx = await setup();
    const t = await fourVersions(ctx);
    const changed = await patchTask(ctx, t, { priority: 1, status: 'doing' });
    const undo = await write(ctx, 'POST', '/history/undo', { writes: changed.writes });
    expect(undo.status, JSON.stringify(undo.body)).toBe(200);
    expect(UndoResponse.parse(undo.body)).toEqual({ items: 1 });
    expect(await task(ctx, t.id)).toMatchObject({ priority: null, status: 'todo' });
    expect((await history(ctx, 'task', t.id)).versions[0]).toMatchObject({ versionNo: 6, summaryCode: 'revert:4' });
    const redo = await write(ctx, 'POST', '/history/undo', { writes: undo.writes });
    expect(redo.status, JSON.stringify(redo.body)).toBe(200);
    expect(await task(ctx, t.id)).toMatchObject({ priority: 1, status: 'doing' });
    expect((await history(ctx, 'task', t.id)).versions.map((v) => v.versionNo)).toEqual([7, 6, 5, 4, 3, 2, 1]);
  });

  it('an undo is refused when the item changed since, and changes nothing', async () => {
    const ctx = await setup();
    const t = await fourVersions(ctx);
    const first = await patchTask(ctx, t, { priority: 2 });
    await patchTask(ctx, first.task, { priority: 3 });
    const undo = await write(ctx, 'POST', '/history/undo', { writes: first.writes });
    expect([undo.status, (undo.body as ApiErrorBody).error]).toEqual([409, 'history-changed']);
    expect((await task(ctx, t.id)).priority).toBe(3);
  });

  it('undoing a create moves the item to the trash; undoing a delete brings the project back with what went along', async () => {
    const ctx = await setup();
    const created = await write(ctx, 'POST', '/tasks', { containerId: ctx.inbox, title: 'Peruttava' });
    const t = TaskResponse.parse(created.body).task;
    expect((await write(ctx, 'POST', '/history/undo', { writes: created.writes })).status).toBe(200);
    expect((await task(ctx, t.id)).deletedAt).not.toBeNull();

    const project = await call<{ item: { version: number } }>(ctx.instance, 'GET', `/api/w/${ctx.w}/items/${ctx.covec}`);
    expect(project.status, JSON.stringify(project.body)).toBe(200);
    const deleted = await write(ctx, 'DELETE', `/items/${ctx.covec}`, { expectedVersion: project.body.item.version });
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect(deleted.writes.length).toBeGreaterThan(1);
    const undo = await write(ctx, 'POST', '/history/undo', { writes: deleted.writes });
    expect(undo.status, JSON.stringify(undo.body)).toBe(200);
    expect((await history(ctx, 'container', ctx.covec)).deleted).toBe(false);
    // The redo moves it to the trash again, each task again "deleted with" the project (T-026).
    expect((await write(ctx, 'POST', '/history/undo', { writes: undo.writes })).status).toBe(200);
    expect((await history(ctx, 'container', ctx.covec)).deleted).toBe(true);
  });

  it('an undo that would break a data rule is refused and rolled back', async () => {
    const ctx = await setup();
    const created = await write(ctx, 'POST', '/tasks', { containerId: ctx.covec, title: 'Projektin tehtävä' });
    expect(created.status).toBe(201);
    const project = await call<{ item: { version: number } }>(ctx.instance, 'GET', `/api/w/${ctx.w}/items/${ctx.covec}`);
    const deleted = await write(ctx, 'DELETE', `/items/${ctx.covec}`, { expectedVersion: project.body.item.version });
    expect(deleted.status).toBe(200);
    // Bringing back only the task, not its project, would leave a live task in a project in the trash.
    const taskWrites = deleted.writes.filter((w) => w.entity === 'task' && w.id === TaskResponse.parse(created.body).task.id);
    expect(taskWrites).toHaveLength(1);
    const undo = await write(ctx, 'POST', '/history/undo', { writes: taskWrites });
    expect([undo.status, (undo.body as ApiErrorBody).error]).toEqual([409, 'history-refused']);
    expect((await task(ctx, TaskResponse.parse(created.body).task.id)).deletedAt).not.toBeNull();
  });
});
