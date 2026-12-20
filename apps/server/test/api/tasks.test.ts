// Tasks over HTTP (task T-011 C1–C3, C7; spec § 5 `Task`, UC25; § 12.5 "API / integration": every
// endpoint with valid and invalid input, optimistic locking, soft delete, audit log, workspace
// isolation; "Tags, subtasks, ordering": a subtask can't get a subtask or leave its parent's
// container, parent completion prompt, manual order, many reorders in one spot).
import path from 'node:path';
import { type ApiErrorBody, type Task, TaskListResponse, TaskResponse, TreeResponse, WorkspaceListResponse } from '@valmu/schema';
import { dumpDatabaseFile, isErrorLine, type IsolatedInstance, openEventStream, SEED_ITEMS, SEED_TASKS, startIsolatedInstance } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

async function start(): Promise<IsolatedInstance> {
  const instance = await startIsolatedInstance({ workspaces: 2 });
  instances.push(instance);
  return instance;
}

interface Ctx {
  instance: IsolatedInstance;
  w: string;
  other: string;
  inbox: string;
  covec: string;
  factoryIt: string;
}

async function setup(): Promise<Ctx> {
  const instance = await start();
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const [w, other] = list.map((x) => x.id);
  if (!w || !other) throw new Error('workspaces');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body);
  const item = (name: string) => {
    const found = tree.items.find((i) => i.name === name);
    if (!found) throw new Error(`no ${name}`);
    return found.id;
  };
  return { instance, w, other, inbox: tree.inbox.id, covec: item(SEED_ITEMS.covec), factoryIt: item(SEED_ITEMS.factoryIt) };
}

async function list(ctx: Ctx, containerId: string): Promise<Task[]> {
  const res = await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tasks?containerId=${containerId}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return TaskListResponse.parse(res.body).tasks;
}

async function create(ctx: Ctx, body: Record<string, unknown>): Promise<Task> {
  const res = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return TaskResponse.parse(res.body).task;
}

async function get(ctx: Ctx, id: string): Promise<Task> {
  const res = await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tasks/${id}`);
  expect(res.status).toBe(200);
  return TaskResponse.parse(res.body).task;
}

async function patch(ctx: Ctx, task: Task, body: Record<string, unknown>): Promise<Task> {
  const res = await call(ctx.instance, 'PATCH', `/api/w/${ctx.w}/tasks/${task.id}`, { expectedVersion: task.version, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return TaskResponse.parse(res.body).task;
}

async function move(ctx: Ctx, task: Task, body: Record<string, unknown>): Promise<Task> {
  const res = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks/${task.id}/move`, { expectedVersion: task.version, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return TaskResponse.parse(res.body).task;
}

const file = (ctx: Ctx) => path.join(ctx.instance.dataDir, ctx.w, 'data.db');
const titles = (tasks: Task[]) => tasks.map((t) => t.title);

async function healthOk(ctx: Ctx): Promise<boolean> {
  return (await call<{ invariants: { ok: boolean } }>(ctx.instance, 'GET', '/api/health')).body.invariants.ok;
}

/** Audit-log rows of one task: [version_no, summary_code]. */
function history(ctx: Ctx, id: string): string[][] {
  const audit = dumpDatabaseFile(file(ctx)).tables['audit_log'];
  if (!audit) throw new Error('no audit_log');
  const col = (name: string) => audit.columns.indexOf(name);
  return audit.rows
    .filter((r) => r[col('entity_id')] === `'${id}'`)
    .map((r) => [String(r[col('version_no')]), String(r[col('summary_code')])])
    .sort((a, b) => Number(a[0]) - Number(b[0]));
}

describe('the seeded tasks and the list', () => {
  it('lists the live tasks of a container in tree order: parents by rank, each followed by its subtasks', async () => {
    const ctx = await setup();
    expect(titles(await list(ctx, ctx.inbox))).toEqual([SEED_TASKS.call, SEED_TASKS.order, SEED_TASKS.report]);
    const covec = await list(ctx, ctx.covec);
    expect(titles(covec)).toEqual([SEED_TASKS.trial, ...SEED_TASKS.trialSubtasks, SEED_TASKS.install, SEED_TASKS.waiting]);
    const trial = covec[0];
    expect(covec.slice(1, 5).every((s) => s.parentTaskId === trial?.id && s.containerId === ctx.covec)).toBe(true);
    expect(covec.find((t) => t.title === SEED_TASKS.install)).toMatchObject({ bodyMd: expect.stringContaining('**sähköt**'), startDate: '2026-01-19', dueDate: '2026-01-30' });
    expect((await list(ctx, ctx.inbox)).find((t) => t.title === SEED_TASKS.report)).toMatchObject({ status: 'done', doneAt: '2026-01-15T09:00:00.000Z' });
    expect(titles(await list(ctx, ctx.factoryIt))).toEqual([SEED_TASKS.backups]);
    const missing = await call<ApiErrorBody>(ctx.instance, 'GET', `/api/w/${ctx.w}/tasks?containerId=01KF0E44M0NSXCHFXDER000000`);
    expect([missing.status, missing.body.error]).toEqual([404, 'not-found']);
    const none = await call<ApiErrorBody>(ctx.instance, 'GET', `/api/w/${ctx.w}/tasks`);
    expect([none.status, none.body.error]).toEqual([400, 'invalid-input']);
    expect(await healthOk(ctx)).toBe(true);
  });
});

describe('C1: a task without a container cannot be stored', () => {
  it('through the API: no container, a missing one, or one in the trash is refused, and nothing is written', async () => {
    const ctx = await setup();
    const trashed = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/items`, { kind: 'project', name: 'Roskiin' });
    const project = (trashed.body as { item: { id: string; version: number } }).item;
    await call(ctx.instance, 'DELETE', `/api/w/${ctx.w}/items/${project.id}`, { expectedVersion: project.version });
    const before = dumpDatabaseFile(file(ctx));
    for (const [body, status, error] of [
      [{ title: 'Ei säiliötä' }, 400, 'invalid-input'],
      [{ title: 'Ei säiliötä', containerId: null }, 400, 'invalid-input'],
      [{ title: 'Ei säiliötä', parentTaskId: null }, 400, 'invalid-input'],
      [{ title: 'Puuttuva', containerId: '01KF0E44M0NSXCHFXDER000000' }, 404, 'not-found'],
      [{ title: 'Roskakorissa', containerId: project.id }, 409, 'deleted'],
    ] as const) {
      const res = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks`, body);
      expect([JSON.stringify(body), res.status, res.body.error]).toEqual([JSON.stringify(body), status, error]);
    }
    const task = await create(ctx, { containerId: ctx.inbox, title: 'Säiliössä' });
    const away = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks/${task.id}/move`, { expectedVersion: 1, containerId: project.id });
    expect([away.status, away.body.error]).toEqual([409, 'deleted']);
    const after = dumpDatabaseFile(file(ctx));
    expect(after.tables['task']?.rows.length).toBe((before.tables['task']?.rows.length ?? 0) + 1);
  });
});

describe('C2: a subtask cannot have a subtask and always has the container of its parent', () => {
  it('refuses a subtask of a subtask and a subtask in another container; a subtask cannot move away alone', async () => {
    const ctx = await setup();
    const parent = await create(ctx, { containerId: ctx.covec, title: 'Pää' });
    const sub = await create(ctx, { parentTaskId: parent.id, title: 'Ali' });
    expect(sub).toMatchObject({ parentTaskId: parent.id, containerId: ctx.covec });
    const before = dumpDatabaseFile(file(ctx));
    const deep = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks`, { parentTaskId: sub.id, title: 'Ali-ali' });
    expect([deep.status, deep.body.error]).toEqual([409, 'subtask-depth']);
    const elsewhere = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks`, { parentTaskId: parent.id, containerId: ctx.inbox, title: 'Muualla' });
    expect([elsewhere.status, elsewhere.body.error]).toEqual([409, 'subtask-container']);
    const leave = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks/${sub.id}/move`, { expectedVersion: sub.version, containerId: ctx.inbox });
    expect([leave.status, leave.body.error]).toEqual([409, 'subtask-container']);
    expect(dumpDatabaseFile(file(ctx))).toEqual(before);
    expect(await healthOk(ctx)).toBe(true);
  });

  it('moving a parent to another container takes its live subtasks along, in their order; a subtask in the trash stays', async () => {
    const ctx = await setup();
    const covec = await list(ctx, ctx.covec);
    const trial = covec.find((t) => t.title === SEED_TASKS.trial);
    if (!trial) throw new Error('seed');
    const moved = await move(ctx, trial, { containerId: ctx.factoryIt });
    expect(moved).toMatchObject({ containerId: ctx.factoryIt, version: trial.version + 1 });
    expect(titles(await list(ctx, ctx.factoryIt))).toEqual([SEED_TASKS.backups, SEED_TASKS.trial, ...SEED_TASKS.trialSubtasks]);
    expect(titles(await list(ctx, ctx.covec))).toEqual([SEED_TASKS.install, SEED_TASKS.waiting]);
    const sub = (await list(ctx, ctx.factoryIt)).find((t) => t.title === SEED_TASKS.trialSubtasks[1]);
    expect(history(ctx, sub?.id ?? '').map((h) => h[1])).toEqual(["'create'", "'update:container_id'"]);
    // Placed first in the target with afterId null, and back.
    const back = await move(ctx, moved, { containerId: ctx.covec, afterId: null });
    expect(back.containerId).toBe(ctx.covec);
    expect(titles(await list(ctx, ctx.covec))).toEqual([SEED_TASKS.trial, ...SEED_TASKS.trialSubtasks, SEED_TASKS.install, SEED_TASKS.waiting]);
    expect(await healthOk(ctx)).toBe(true);
  });
});

describe('UC25: completion of a parent, deletion with subtasks', () => {
  it('completing a parent with open subtasks asks: refused without a choice, then "keep" or "complete"', async () => {
    const ctx = await setup();
    const trial = (await list(ctx, ctx.covec)).find((t) => t.title === SEED_TASKS.trial);
    if (!trial) throw new Error('seed');
    const before = dumpDatabaseFile(file(ctx));
    const asked = await call<ApiErrorBody>(ctx.instance, 'PATCH', `/api/w/${ctx.w}/tasks/${trial.id}`, { expectedVersion: trial.version, status: 'done' });
    expect([asked.status, asked.body.error]).toEqual([409, 'open-subtasks']);
    expect(dumpDatabaseFile(file(ctx))).toEqual(before);

    const kept = await patch(ctx, trial, { status: 'done', openSubtasks: 'keep' });
    expect(kept).toMatchObject({ status: 'done', doneAt: '2026-01-15T09:00:00.000Z' });
    const subs = () => list(ctx, ctx.covec).then((all) => all.filter((t) => t.parentTaskId === trial.id).map((t) => [t.title, t.status, t.doneAt !== null]));
    expect(await subs()).toEqual([
      [SEED_TASKS.trialSubtasks[0], 'done', true],
      [SEED_TASKS.trialSubtasks[1], 'todo', false],
      [SEED_TASKS.trialSubtasks[2], 'dropped', false],
      [SEED_TASKS.trialSubtasks[3], 'doing', false],
    ]);
    const reopened = await patch(ctx, kept, { status: 'todo' });
    expect(reopened).toMatchObject({ status: 'todo', doneAt: null });
    await patch(ctx, reopened, { status: 'done', openSubtasks: 'complete' });
    // The open ones are done; the dropped one stays dropped.
    expect(await subs()).toEqual([
      [SEED_TASKS.trialSubtasks[0], 'done', true],
      [SEED_TASKS.trialSubtasks[1], 'done', true],
      [SEED_TASKS.trialSubtasks[2], 'dropped', false],
      [SEED_TASKS.trialSubtasks[3], 'done', true],
    ]);
    // A task without open subtasks is completed without a choice.
    const single = await create(ctx, { containerId: ctx.inbox, title: 'Yksin' });
    expect(await patch(ctx, single, { status: 'done' })).toMatchObject({ status: 'done' });
    expect(await healthOk(ctx)).toBe(true);
  });

  it('deleting a parent moves its live subtasks to the trash with it, in one change', async () => {
    const ctx = await setup();
    const trial = (await list(ctx, ctx.covec)).find((t) => t.title === SEED_TASKS.trial);
    if (!trial) throw new Error('seed');
    const stream = await openEventStream(ctx.instance);
    try {
      const res = await call(ctx.instance, 'DELETE', `/api/w/${ctx.w}/tasks/${trial.id}`, { expectedVersion: trial.version });
      expect(res.status).toBe(200);
      expect(TaskResponse.parse(res.body).task.deletedAt).not.toBeNull();
      const event = await stream.next((e) => e.entity === 'task' && e.op === 'delete');
      // One event for the parent and its 4 live subtasks.
      expect(event.ids).toHaveLength(5);
      expect(event.workspaceId).toBe(ctx.w);
    } finally {
      stream.close();
    }
    expect(titles(await list(ctx, ctx.covec))).toEqual([SEED_TASKS.install, SEED_TASKS.waiting]);
    expect((await get(ctx, trial.id)).deletedAt).not.toBeNull();
    const again = await call<ApiErrorBody>(ctx.instance, 'DELETE', `/api/w/${ctx.w}/tasks/${trial.id}`, { expectedVersion: trial.version + 1 });
    expect([again.status, again.body.error]).toEqual([409, 'deleted']);
    const edit = await call<ApiErrorBody>(ctx.instance, 'PATCH', `/api/w/${ctx.w}/tasks/${trial.id}`, { expectedVersion: trial.version + 1, title: 'x' });
    expect([edit.status, edit.body.error]).toEqual([409, 'deleted']);
    expect(await healthOk(ctx)).toBe(true);
  });
});

describe('C3: manual order', () => {
  it('reorders within the parent: first, after a sibling, last; a subtask only among its siblings', async () => {
    const ctx = await setup();
    const a = await create(ctx, { containerId: ctx.factoryIt, title: 'A' });
    const b = await create(ctx, { containerId: ctx.factoryIt, title: 'B' });
    const c = await create(ctx, { containerId: ctx.factoryIt, title: 'C', afterId: null });
    expect(titles(await list(ctx, ctx.factoryIt))).toEqual(['C', SEED_TASKS.backups, 'A', 'B']);
    await move(ctx, b, { afterId: c.id });
    expect(titles(await list(ctx, ctx.factoryIt))).toEqual(['C', 'B', SEED_TASKS.backups, 'A']);
    await move(ctx, await get(ctx, c.id), { afterId: a.id });
    expect(titles(await list(ctx, ctx.factoryIt))).toEqual(['B', SEED_TASKS.backups, 'A', 'C']);
    const s1 = await create(ctx, { parentTaskId: a.id, title: 'a1' });
    await create(ctx, { parentTaskId: a.id, title: 'a2' });
    await move(ctx, s1, { afterId: (await list(ctx, ctx.factoryIt)).find((t) => t.title === 'a2')?.id });
    expect(titles(await list(ctx, ctx.factoryIt))).toEqual(['B', SEED_TASKS.backups, 'A', 'a2', 'a1', 'C']);
    // A top-level task is not a sibling of a subtask.
    const wrong = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks/${s1.id}/move`, { expectedVersion: 2, afterId: b.id });
    expect([wrong.status, wrong.body.error]).toEqual([400, 'invalid-input']);
    // The order is stored: another reader gets the same.
    expect(titles(await list(ctx, ctx.factoryIt))).toEqual(['B', SEED_TASKS.backups, 'A', 'a2', 'a1', 'C']);
  });

  it('trap T2: the same two tasks reordered 1 000 times keep a stable order; the ranks of the list are rewritten when no key fits', async () => {
    const ctx = await setup();
    const container = ctx.factoryIt;
    const first = (await list(ctx, container))[0];
    if (!first) throw new Error('seed');
    const x = await create(ctx, { containerId: container, title: 'X' });
    const y = await create(ctx, { containerId: container, title: 'Y' });
    const z = await create(ctx, { containerId: container, title: 'Z' });
    let current = { x, y };
    for (let n = 0; n < 1000; n++) {
      // Swap X and Y: each time the moving one goes before the other, right after the seeded task.
      // Every new key lies between that task's rank and the previous key: about 760 such moves
      // reach the 128-character limit of a rank.
      const moving = n % 2 === 0 ? current.y : current.x;
      const moved = await move(ctx, moving, { afterId: first.id });
      current = n % 2 === 0 ? { x: await get(ctx, x.id), y: moved } : { x: moved, y: await get(ctx, y.id) };
      if (n % 100 === 99 || n === 0) {
        const order = titles(await list(ctx, container));
        expect(order, `after ${n + 1} moves`).toEqual([SEED_TASKS.backups, ...(n % 2 === 0 ? ['Y', 'X'] : ['X', 'Y']), 'Z']);
      }
    }
    const tasks = await list(ctx, container);
    expect(titles(tasks)).toEqual([SEED_TASKS.backups, 'X', 'Y', 'Z']);
    expect(Math.max(...tasks.map((t) => t.rank.length))).toBeLessThanOrEqual(128);
    // The rewrite went through the write path: Z, never moved, got new ranks with history rows.
    const zHistory = history(ctx, z.id);
    expect(zHistory.length).toBeGreaterThan(1);
    expect(zHistory.slice(1).every((h) => h[1] === "'update:rank'")).toBe(true);
    expect(await healthOk(ctx)).toBe(true);
  });
});

describe('editing: values, done_at, the merge rule, optimistic locking and input', () => {
  it('edits every field; done_at follows the status; merge: true joins autosaves into one version', async () => {
    const ctx = await setup();
    // T-015: `sourceRef` names an existing note (the invariant `task-source`).
    const source = await call<{ note: { id: string } }>(ctx.instance, 'POST', `/api/w/${ctx.w}/notes`, { containerId: ctx.inbox, type: 'log' });
    expect(source.status).toBe(201);
    const task = await create(ctx, {
      containerId: ctx.inbox,
      title: '  Tarkista "Ö" 🧪  ',
      bodyMd: '',
      priority: 2,
      dueDate: '2026-01-23',
      startDate: '2026-01-19',
      sourceRef: source.body.note.id,
    });
    expect(task).toMatchObject({ title: 'Tarkista "Ö" 🧪', bodyMd: null, status: 'todo', priority: 2, dueDate: '2026-01-23', doneAt: null, version: 1 });
    const v2 = await patch(ctx, task, { title: 'Tarkista', merge: false });
    const v3 = await patch(ctx, v2, { bodyMd: 'Rivi 1', merge: true });
    const v4 = await patch(ctx, v3, { bodyMd: 'Rivi 1\nRivi 2 åäö', merge: true });
    expect(v4).toMatchObject({ version: 4, bodyMd: 'Rivi 1\nRivi 2 åäö' });
    expect(history(ctx, task.id)).toEqual([
      ['1', "'create'"],
      ['2', "'update:body_md,title'"],
    ]);
    const done = await patch(ctx, v4, { status: 'done', priority: null, dueDate: null });
    expect(done).toMatchObject({ status: 'done', priority: null, dueDate: null, doneAt: '2026-01-15T09:00:00.000Z' });
    const dropped = await patch(ctx, done, { status: 'dropped' });
    expect(dropped).toMatchObject({ status: 'dropped', doneAt: null });
    const cleared = await patch(ctx, dropped, { bodyMd: '' });
    expect(cleared.bodyMd).toBeNull();
    expect(await healthOk(ctx)).toBe(true);
  });

  it('refuses invalid input and a stale version, and changes nothing', async () => {
    const ctx = await setup();
    const task = await create(ctx, { containerId: ctx.inbox, title: 'Kohde' });
    const before = dumpDatabaseFile(file(ctx));
    const url = `/api/w/${ctx.w}/tasks`;
    for (const [method, target, body] of [
      ['POST', url, { containerId: ctx.inbox, title: '' }],
      ['POST', url, { containerId: ctx.inbox, title: 'x'.repeat(501) }],
      ['POST', url, { containerId: ctx.inbox, title: 'kaksi\nriviä' }],
      ['POST', url, { containerId: ctx.inbox, title: 'x', priority: 4 }],
      ['POST', url, { containerId: ctx.inbox, title: 'x', status: 'paused' }],
      ['POST', url, { containerId: ctx.inbox, title: 'x', dueDate: '23.1.2026' }],
      ['POST', url, { containerId: ctx.inbox, title: 'x', colour: 'red' }],
      ['POST', url, { containerId: 'not-an-id', title: 'x' }],
      ['POST', url, { containerId: ctx.inbox, title: 'x', afterId: '01KF0E44M0NSXCHFXDER000000' }],
      ['PATCH', `${url}/${task.id}`, { expectedVersion: 1 }],
      ['PATCH', `${url}/${task.id}`, { expectedVersion: 1, merge: true }],
      ['PATCH', `${url}/${task.id}`, { expectedVersion: 1, priority: 0 }],
      ['PATCH', `${url}/${task.id}`, { expectedVersion: 1, openSubtasks: 'maybe', status: 'done' }],
      ['PATCH', `${url}/${task.id}`, { expectedVersion: 1, containerId: ctx.covec }],
      ['POST', `${url}/${task.id}/move`, { expectedVersion: 1 }],
      ['POST', `${url}/${task.id}/move`, { containerId: ctx.covec }],
      ['DELETE', `${url}/${task.id}`, {}],
    ] as const) {
      const res = await call<ApiErrorBody>(ctx.instance, method, target, body);
      expect([method, JSON.stringify(body), res.status, res.body.error]).toEqual([method, JSON.stringify(body), 400, 'invalid-input']);
    }
    expect((await call(ctx.instance, 'GET', `${url}/01KF0E44M0NSXCHFXDER000000`)).status).toBe(404);
    expect(dumpDatabaseFile(file(ctx))).toEqual(before);

    const renamed = await patch(ctx, task, { title: 'Uusi nimi' });
    const stale = await call<ApiErrorBody>(ctx.instance, 'PATCH', `${url}/${task.id}`, { expectedVersion: 1, title: 'Vanhan päällä' });
    expect([stale.status, stale.body.error]).toEqual([409, 'version-conflict']);
    expect(stale.body.current).toMatchObject({ id: task.id, title: 'Uusi nimi', version: renamed.version });
    const staleMove = await call<ApiErrorBody>(ctx.instance, 'POST', `${url}/${task.id}/move`, { expectedVersion: 1, containerId: ctx.covec });
    expect([staleMove.status, staleMove.body.error]).toEqual([409, 'version-conflict']);
    expect((await get(ctx, task.id)).containerId).toBe(ctx.inbox);
  });

  it('every write publishes a task event of its workspace; another workspace sees none of its tasks', async () => {
    const ctx = await setup();
    const stream = await openEventStream(ctx.instance);
    try {
      const task = await create(ctx, { containerId: ctx.inbox, title: 'Tapahtuma' });
      expect(await stream.next((e) => e.entity === 'task' && e.ids.includes(task.id))).toMatchObject({ op: 'create', workspaceId: ctx.w });
      await patch(ctx, task, { priority: 1 });
      expect(await stream.next((e) => e.entity === 'task' && e.op === 'update')).toMatchObject({ ids: [task.id], workspaceId: ctx.w });
      expect((await call(ctx.instance, 'GET', `/api/w/${ctx.other}/tasks/${task.id}`)).status).toBe(404);
      expect((await call(ctx.instance, 'PATCH', `/api/w/${ctx.other}/tasks/${task.id}`, { expectedVersion: 2, title: 'x' })).status).toBe(404);
      expect((await call(ctx.instance, 'GET', `/api/w/${ctx.other}/tasks?containerId=${ctx.inbox}`)).status).toBe(404);
      const intoOther = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.other}/tasks`, { containerId: ctx.inbox, title: 'x' });
      expect([intoOther.status, intoOther.body.error]).toEqual([404, 'not-found']);
    } finally {
      stream.close();
    }
    const stranger = await call<ApiErrorBody>(ctx.instance, 'GET', `/api/w/01KF0E44M0NSXCHWSRKSPACE00/tasks?containerId=${ctx.inbox}`);
    expect([stranger.status, stranger.body.error]).toEqual([403, 'not-a-member']);
  });
});
