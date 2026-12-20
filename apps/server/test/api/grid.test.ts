// The Tasks screen over HTTP (task T-019 C2, C6; spec § 6 "Tasks": "multi-select bulk edit", UC23
// "Field changes made through the grid or bulk actions are one version per action", § 3.3 "An edit
// based on an outdated row is rejected by optimistic locking"; § 12.5 "Feature toggles"): the grid's
// tasks and the bulk edit, which is all or nothing.
import path from 'node:path';
import {
  type ApiErrorBody,
  BulkStale,
  BulkTaskResponse,
  CaptureResponse,
  GridTasksResponse,
  SitesResponse,
  TagsResponse,
  type Task,
  TaskResponse,
  TreeResponse,
  WorkspaceListResponse,
} from '@valmu/schema';
import { isErrorLine, type IsolatedInstance, openEventStream, SEED_ITEMS, SEED_SITES, SEED_TAGS, SEED_TASKS, startIsolatedInstance, WORKSPACE_NAMES } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/index.ts';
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
  w: string;
  /** A seeded workspace without optional features (`sites` off). */
  plain: string;
  dir: string;
  inbox: string;
  covec: string;
}

async function setup(): Promise<Ctx> {
  const instance = await startIsolatedInstance({ workspaces: 2 });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
  const plain = list.find((x) => x.settings?.name !== WORKSPACE_NAMES[0]);
  if (!w || !plain) throw new Error('seed: workspaces');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w.id}/tree`)).body);
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  if (!covec) throw new Error('seed: covec');
  return { instance, w: w.id, plain: plain.id, dir: w.dir, inbox: tree.inbox.id, covec };
}

async function ok<T>(ctx: Ctx, method: string, p: string, body: unknown, schema: { parse(v: unknown): T }, status = 200, workspace = ctx.w): Promise<T> {
  const r = await call(ctx.instance, method, `/api/w/${workspace}${p}`, body);
  expect(r.status, `${method} ${p}: ${JSON.stringify(r.body)}`).toBe(status);
  return schema.parse(r.body);
}

async function refused(ctx: Ctx, method: string, p: string, body?: unknown, workspace = ctx.w): Promise<{ status: number; body: ApiErrorBody }> {
  const r = await call<ApiErrorBody>(ctx.instance, method, `/api/w/${workspace}${p}`, body);
  return { status: r.status, body: r.body };
}

function db(ctx: Ctx) {
  return openDatabase(path.join(ctx.instance.dataDir, ctx.dir, 'data.db'), { readOnly: true });
}

const grid = async (ctx: Ctx) => (await ok(ctx, 'GET', '/grid/tasks', undefined, GridTasksResponse)).tasks;
const byTitle = (tasks: readonly Task[], title: string): Task => {
  const t = tasks.find((x) => x.title === title);
  if (!t) throw new Error(`no task ${title}`);
  return t;
};
const selection = (tasks: readonly Task[]) => tasks.map((t) => ({ id: t.id, expectedVersion: t.version }));

/** Creates `n` tasks in the Inbox with one capture request. */
async function fifty(ctx: Ctx, n = 50): Promise<Task[]> {
  const lines = Array.from({ length: n }, (_, i) => {
    const title = `Massa ${String(i + 1).padStart(2, '0')} åäö`;
    return { text: title, expect: { containerId: ctx.inbox, title, priority: null, dueDate: null, owner: null, waitingOn: null, siteId: null, tagIds: [] } };
  });
  return (await ok(ctx, 'POST', '/capture', { now: NOW, defaultContainerId: null, lines }, CaptureResponse, 201)).tasks;
}

describe('the grid of the Tasks screen (T-019)', () => {
  it('lists every live task of the workspace in a live project, area or the Inbox, subtasks included; nothing in the trash', async () => {
    const ctx = await setup();
    const tasks = await grid(ctx);
    const titles = tasks.map((t) => t.title);
    for (const t of [SEED_TASKS.call, SEED_TASKS.install, SEED_TASKS.trial, ...SEED_TASKS.trialSubtasks.slice(0, 2), SEED_TASKS.backups]) expect(titles, t).toContain(t);
    for (const t of [SEED_TASKS.trashed, SEED_TASKS.trialTrashed, SEED_TASKS.withProject, SEED_TASKS.withParent, SEED_TASKS.trashedEarlier]) expect(titles, t).not.toContain(t);
    expect(tasks.every((t) => t.deletedAt === null)).toBe(true);
    const d = db(ctx);
    try {
      const live = d.prepare('SELECT count(*) FROM task t JOIN container c ON c.id = t.container_id WHERE t.deleted_at IS NULL AND c.deleted_at IS NULL').pluck().get();
      expect(tasks.length).toBe(live);
    } finally {
      d.close();
    }
  });
});

describe('bulk edit (T-019 C2): one action, one version per task, all or nothing', () => {
  it('C2: a bulk edit of 50 selected tasks is one action in one transaction and one version per task', async () => {
    const ctx = await setup();
    const tasks = await fifty(ctx);
    const { tags } = await ok(ctx, 'GET', '/tags', undefined, TagsResponse);
    const urgent = tags.find((t) => t.name === SEED_TAGS.urgent);
    if (!urgent) throw new Error('no tag');
    const stream = await openEventStream(ctx.instance);
    try {
      const result = await ok(
        ctx,
        'POST',
        '/tasks/bulk',
        { tasks: selection(tasks), set: { status: 'doing', priority: 1, dueDate: '2026-02-01', ownerPersonId: null }, addTagIds: [urgent.id] },
        BulkTaskResponse,
      );
      expect(result.tasks.length).toBe(50);
      for (const [i, t] of result.tasks.entries()) {
        expect(t, t.title).toMatchObject({ id: tasks[i]?.id, status: 'doing', priority: 1, dueDate: '2026-02-01', ownerPersonId: null, version: 2 });
      }
      // One change event for the whole action: the server publishes the batch's events after its one commit.
      const event = await stream.next((e) => e.entity === 'task' && e.op === 'update');
      expect(event.ids.length).toBe(50);
    } finally {
      stream.close();
    }
    const d = db(ctx);
    try {
      for (const t of tasks) {
        const history = d.prepare("SELECT action, summary_code, at FROM audit_log WHERE entity = 'task' AND entity_id = ? ORDER BY version_no").all(t.id) as {
          action: string;
          summary_code: string;
          at: string;
        }[];
        // The capture's create, then exactly one version for the bulk edit.
        expect(history.map((h) => h.summary_code), t.title).toEqual(['create', 'update:due_date,owner_person_id,priority,status']);
        const links = d.prepare("SELECT count(*) FROM tag_link WHERE entity_id = ? AND tag_id = ? AND deleted_at IS NULL").pluck().get(t.id, urgent.id);
        expect(links).toBe(1);
      }
    } finally {
      d.close();
    }
    // The same values again change nothing and write nothing.
    const again = await grid(ctx);
    const unchanged = await ok(ctx, 'POST', '/tasks/bulk', { tasks: selection(again.filter((t) => tasks.some((x) => x.id === t.id))), set: { priority: 1 } }, BulkTaskResponse);
    expect(unchanged.tasks.every((t) => t.version === 2)).toBe(true);
  });

  it('a task changed elsewhere since the selection was read: 409 bulk-stale with its current row, and nothing is written', async () => {
    const ctx = await setup();
    const tasks = await fifty(ctx, 5);
    const [first, second] = tasks;
    if (!first || !second) throw new Error('no tasks');
    await ok(ctx, 'PATCH', `/tasks/${second.id}`, { expectedVersion: second.version, title: 'Muutettu toisaalla' }, TaskResponse);
    const before = (() => {
      const d = db(ctx);
      try {
        return d.prepare('SELECT id, version, priority FROM task ORDER BY id').all();
      } finally {
        d.close();
      }
    })();
    const r = await refused(ctx, 'POST', '/tasks/bulk', { tasks: selection(tasks), set: { priority: 3 } });
    expect([r.status, r.body.error]).toEqual([409, 'bulk-stale']);
    const stale = BulkStale.parse(r.body.current);
    expect(stale.tasks.map((t) => [t.id, t.title, t.version])).toEqual([[second.id, 'Muutettu toisaalla', 2]]);
    expect(stale.missing).toEqual([]);
    const d = db(ctx);
    try {
      expect(d.prepare('SELECT id, version, priority FROM task ORDER BY id').all()).toEqual(before);
    } finally {
      d.close();
    }
    // A task in the trash and an unknown ID are stale too.
    await ok(ctx, 'DELETE', `/tasks/${first.id}`, { expectedVersion: first.version }, TaskResponse);
    const deleted = (await ok(ctx, 'GET', `/tasks/${first.id}`, undefined, TaskResponse)).task;
    const gone = '01KF0E44M0T000000000000ZZZ';
    const r2 = await refused(ctx, 'POST', '/tasks/bulk', { tasks: [{ id: deleted.id, expectedVersion: deleted.version }, { id: gone, expectedVersion: 1 }], set: { priority: 3 } });
    expect([r2.status, r2.body.error]).toEqual([409, 'bulk-stale']);
    const stale2 = BulkStale.parse(r2.body.current);
    expect([stale2.tasks.map((t) => t.id), stale2.missing]).toEqual([[first.id], [gone]]);
  });

  it('completing a parent whose open subtasks are not selected asks what happens to them (UC25)', async () => {
    const ctx = await setup();
    const tasks = await grid(ctx);
    const trial = byTitle(tasks, SEED_TASKS.trial);
    const r = await refused(ctx, 'POST', '/tasks/bulk', { tasks: selection([trial]), set: { status: 'done' } });
    expect([r.status, r.body.error]).toEqual([409, 'open-subtasks']);
    const kept = await ok(ctx, 'POST', '/tasks/bulk', { tasks: selection([trial]), set: { status: 'done' }, openSubtasks: 'keep' }, BulkTaskResponse);
    expect(kept.tasks[0]).toMatchObject({ status: 'done' });
    const after = await grid(ctx);
    const open = after.filter((t) => t.parentTaskId === trial.id && ['todo', 'doing', 'waiting'].includes(t.status));
    expect(open.length).toBe(2);
    // Selecting the parent with its open subtasks needs no choice.
    const parent = byTitle(after, SEED_TASKS.trial);
    const reopened = await ok(ctx, 'POST', '/tasks/bulk', { tasks: selection([parent]), set: { status: 'todo' } }, BulkTaskResponse);
    const both = [...reopened.tasks, ...open];
    const done = await ok(ctx, 'POST', '/tasks/bulk', { tasks: selection(both), set: { status: 'done' } }, BulkTaskResponse);
    expect(done.tasks.every((t) => t.status === 'done' && t.doneAt === NOW)).toBe(true);
  });

  it('waiting from a bulk edit keeps the owner and starts the wait; another status clears it', async () => {
    const ctx = await setup();
    const tasks = await fifty(ctx, 2);
    const waiting = await ok(ctx, 'POST', '/tasks/bulk', { tasks: selection(tasks), set: { status: 'waiting' } }, BulkTaskResponse);
    expect(waiting.tasks.map((t) => [t.status, t.waitingSince])).toEqual([
      ['waiting', NOW],
      ['waiting', NOW],
    ]);
    const back = await ok(ctx, 'POST', '/tasks/bulk', { tasks: selection(waiting.tasks), set: { status: 'todo' } }, BulkTaskResponse);
    expect(back.tasks.map((t) => [t.status, t.waitingSince])).toEqual([
      ['todo', null],
      ['todo', null],
    ]);
  });

  it('tags are added and removed in the same action; invalid requests are refused and change nothing', async () => {
    const ctx = await setup();
    const tasks = await grid(ctx);
    const install = byTitle(tasks, SEED_TASKS.install);
    const waiting = byTitle(tasks, SEED_TASKS.waiting);
    const { tags } = await ok(ctx, 'GET', '/tags', undefined, TagsResponse);
    const tag = (name: string) => tags.find((t) => t.name === name)?.id ?? '';
    await ok(ctx, 'POST', '/tasks/bulk', { tasks: selection([install, waiting]), addTagIds: [tag(SEED_TAGS.budget)], removeTagIds: [tag(SEED_TAGS.safety)] }, BulkTaskResponse);
    const links = (await ok(ctx, 'GET', '/tags', undefined, TagsResponse)).links;
    const of = (id: string) => links.filter((l) => l.entityId === id).map((l) => l.tagId).sort();
    expect(of(install.id)).toEqual([tag(SEED_TAGS.urgent), tag(SEED_TAGS.budget)].sort());
    expect(of(waiting.id)).toEqual([tag(SEED_TAGS.budget)]);
    const sel = selection([byTitle(await grid(ctx), SEED_TASKS.order)]);
    const cases: [unknown, number, string][] = [
      [{ tasks: sel }, 400, 'invalid-input'],
      [{ tasks: sel, set: {} }, 400, 'invalid-input'],
      [{ tasks: [], set: { priority: 1 } }, 400, 'invalid-input'],
      [{ tasks: [...sel, ...sel], set: { priority: 1 } }, 400, 'invalid-input'],
      [{ tasks: sel, set: { priority: 4 } }, 400, 'invalid-input'],
      [{ tasks: sel, set: { dueDate: '15.1.2026' } }, 400, 'invalid-input'],
      [{ tasks: sel, addTagIds: [tag(SEED_TAGS.urgent)], removeTagIds: [tag(SEED_TAGS.urgent)] }, 400, 'invalid-input'],
      [{ tasks: sel, set: { ownerPersonId: '01KF0E44M0P000000000000ZZZ' } }, 404, 'not-found'],
      [{ tasks: sel, addTagIds: ['01KF0E44M0G000000000000ZZZ'] }, 404, 'not-found'],
    ];
    for (const [body, status, error] of cases) {
      const r = await refused(ctx, 'POST', '/tasks/bulk', body);
      expect([r.status, r.body.error], JSON.stringify(body)).toEqual([status, error]);
    }
  });

  it('feature toggles: a site in a bulk edit needs the feature `sites`; an archived site is refused', async () => {
    const ctx = await setup();
    const sites = await ok(ctx, 'GET', '/sites/all', undefined, SitesResponse);
    const main = sites.sites.find((s) => s.name === SEED_SITES.main);
    const archived = sites.sites.find((s) => s.name === SEED_SITES.archived);
    if (!main || !archived) throw new Error('no sites');
    const tasks = await grid(ctx);
    const order = byTitle(tasks, SEED_TASKS.order);
    const set = await ok(ctx, 'POST', '/tasks/bulk', { tasks: selection([order]), set: { siteId: main.id } }, BulkTaskResponse);
    expect(set.tasks[0]?.siteId).toBe(main.id);
    const r = await refused(ctx, 'POST', '/tasks/bulk', { tasks: selection(set.tasks), set: { siteId: archived.id } });
    expect([r.status, r.body.error]).toEqual([409, 'site-archived']);
    // The workspace without the feature: refused, and the core fields still work.
    const plainTasks = await ok(ctx, 'GET', '/grid/tasks', undefined, GridTasksResponse, 200, ctx.plain);
    const one = plainTasks.tasks.find((t) => t.title === SEED_TASKS.order);
    if (!one) throw new Error('no task');
    const off = await refused(ctx, 'POST', '/tasks/bulk', { tasks: selection([one]), set: { siteId: null } }, ctx.plain);
    expect([off.status, off.body.error, off.body.feature]).toEqual([403, 'feature-disabled', 'sites']);
    await ok(ctx, 'POST', '/tasks/bulk', { tasks: selection([one]), set: { priority: 2 } }, BulkTaskResponse, 200, ctx.plain);
  });

  it('workspace isolation: a task of another workspace is missing in a bulk edit there, and nothing is written', async () => {
    const ctx = await setup();
    const tasks = await grid(ctx);
    const order = byTitle(tasks, SEED_TASKS.order);
    const r = await refused(ctx, 'POST', '/tasks/bulk', { tasks: selection([order]), set: { priority: 2 } }, ctx.plain);
    expect([r.status, r.body.error]).toEqual([409, 'bulk-stale']);
    expect(BulkStale.parse(r.body.current).missing).toEqual([order.id]);
  });
});
