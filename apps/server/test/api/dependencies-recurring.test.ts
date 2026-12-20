// Task dependencies and recurring tasks over HTTP (task T-022 C1, C2, C4, C5, C6; spec § 7 "Next 5",
// "Unblock", "Recurrence", UC11, § 12.5 "API / integration", "Feature toggles"). The seed
// (`SEED_RECURRING`) has two templates of the area ATEX with past occurrences, the dependency
// "`SEED_TASKS.report` (done) blocks `SEED_TASKS.backups`" and a removed one. The first workspace has
// every optional feature on and the time zone Europe/Helsinki; the clock is 2026-01-15 09:00 UTC.
//
// Trap T2 (the generator test passes because the clock does not advance): the generator tests move the
// injected clock with `POST /api/test/clock`, check through `GET /api/health` that the server's clock
// reads the new time, tick the scheduler day by day, then jump ten days, then restart the server ten
// days later still (downtime), and count every occurrence.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  addDays,
  type ApiErrorBody,
  calendarDate,
  DependencyResponse,
  DependencyStatesResponse,
  type FeatureKey,
  OverviewResponse,
  RecurringTemplateResponse,
  RecurringTemplatesResponse,
  RestoreResponse,
  type Task,
  TaskDependenciesResponse,
  TaskListResponse,
  TaskResponse,
  TrashListResponse,
  TreeResponse,
  WorkspaceListResponse,
  WorkspaceResponse,
} from '@valmu/schema';
import {
  DEFAULT_TEST_CLOCK,
  type InstanceOptions,
  isErrorLine,
  type IsolatedInstance,
  SEED_ITEMS,
  SEED_RECURRING,
  SEED_TASKS,
  seedDataDirectory,
  startIsolatedInstance,
  WORKSPACE_NAMES,
} from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/index.ts';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];
const folders: string[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Ctx {
  instance: IsolatedInstance;
  w: string;
  other: string;
  dir: string;
  inbox: string;
  covec: string;
  atex: string;
}

async function setup(options: InstanceOptions = {}): Promise<Ctx> {
  const instance = await startIsolatedInstance({ workspaces: 2, ...options, env: { VALMU_TEST_ROUTES: '1', ...options.env } });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
  const other = list.find((x) => x.settings?.name !== WORKSPACE_NAMES[0]);
  if (!w || !other) throw new Error('seed: workspaces');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w.id}/tree`)).body);
  const item = (name: string) => {
    const id = tree.items.find((i) => i.name === name)?.id;
    if (!id) throw new Error(`seed: ${name}`);
    return id;
  };
  return { instance, w: w.id, other: other.id, dir: w.dir, inbox: tree.inbox.id, covec: item(SEED_ITEMS.covec), atex: item(SEED_ITEMS.atex) };
}

async function ok<T>(ctx: Ctx, method: string, p: string, body: unknown, schema: { parse(v: unknown): T }, status = 200, workspace = ctx.w): Promise<T> {
  const r = await call(ctx.instance, method, `/api/w/${workspace}${p}`, body);
  expect(r.status, `${method} ${p}: ${JSON.stringify(r.body)}`).toBe(status);
  return schema.parse(r.body);
}

async function refused(ctx: Ctx, method: string, p: string, body?: unknown, workspace = ctx.w): Promise<[number, string]> {
  const r = await call<ApiErrorBody>(ctx.instance, method, `/api/w/${workspace}${p}`, body);
  return [r.status, r.body.error];
}

function rows<T>(ctx: Ctx, sql: string, ...params: unknown[]): T[] {
  const db = openDatabase(path.join(ctx.instance.dataDir, ctx.dir, 'data.db'), { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

/** Runs the invariant check of every database (spec § 12.3) and expects it to pass. */
async function invariantsHold(instance: IsolatedInstance): Promise<void> {
  expect((await call(instance, 'POST', '/api/invariants/check')).status).toBe(200);
  expect((await call<{ invariants: { ok: boolean } }>(instance, 'GET', '/api/health')).body.invariants.ok).toBe(true);
}

const taskId = (ctx: Ctx, title: string): string => rows<{ id: string }>(ctx, 'SELECT id FROM task WHERE title = ? AND deleted_at IS NULL', title)[0]?.id ?? '';

const newTask = async (ctx: Ctx, body: Record<string, unknown>): Promise<Task> => (await ok(ctx, 'POST', '/tasks', body, TaskResponse, 201)).task;
const getTask = async (ctx: Ctx, id: string): Promise<Task> => (await ok(ctx, 'GET', `/tasks/${id}`, undefined, TaskResponse)).task;
const setStatus = async (ctx: Ctx, id: string, status: Task['status']): Promise<Task> => {
  const t = await getTask(ctx, id);
  return (await ok(ctx, 'PATCH', `/tasks/${id}`, { expectedVersion: t.version, status }, TaskResponse)).task;
};

const D = '/task-dependencies';
const addDependency = (ctx: Ctx, taskId: string, blockerTaskId: string, status = 201) => ok(ctx, 'POST', `${D}/dependencies`, { taskId, blockerTaskId }, DependencyResponse, status);
const dependenciesOf = (ctx: Ctx, id: string) => ok(ctx, 'GET', `${D}/tasks/${id}`, undefined, TaskDependenciesResponse);
const states = async (ctx: Ctx, containerId?: string) => (await ok(ctx, 'GET', `${D}/states${containerId ? `?containerId=${containerId}` : ''}`, undefined, DependencyStatesResponse)).states;
const overview = async (ctx: Ctx) => ok(ctx, 'GET', '/overview', undefined, OverviewResponse);

async function setFeatures(ctx: Ctx, workspaceId: string, change: (features: FeatureKey[]) => FeatureKey[]) {
  const current = WorkspaceResponse.parse((await call(ctx.instance, 'GET', `/api/w/${workspaceId}/settings`)).body).workspace.settings;
  const res = await call(ctx.instance, 'PATCH', `/api/w/${workspaceId}/settings`, { expectedVersion: current?.version, features: change(current?.features ?? []) });
  expect(res.status).toBe(200);
}

describe('T-022 C1: a dependency cycle is refused', () => {
  it('a direct and an indirect cycle and a task blocking itself are refused and write nothing; a pair given twice is one row; a removed pair comes back', async () => {
    const ctx = await setup();
    const [a, b, c] = [await newTask(ctx, { containerId: ctx.covec, title: 'A "Ö"' }), await newTask(ctx, { containerId: ctx.covec, title: 'B' }), await newTask(ctx, { containerId: ctx.inbox, title: 'C' })];
    // a blocks b, b blocks c.
    const ab = (await addDependency(ctx, b.id, a.id)).dependency;
    expect(ab).toMatchObject({ taskId: b.id, blockerTaskId: a.id, version: 1, deletedAt: null });
    await addDependency(ctx, c.id, b.id);
    const before = rows(ctx, 'SELECT * FROM task_dependency ORDER BY id');
    expect(await refused(ctx, 'POST', `${D}/dependencies`, { taskId: a.id, blockerTaskId: b.id })).toEqual([409, 'dependency-cycle']);
    expect(await refused(ctx, 'POST', `${D}/dependencies`, { taskId: a.id, blockerTaskId: c.id })).toEqual([409, 'dependency-cycle']);
    expect(await refused(ctx, 'POST', `${D}/dependencies`, { taskId: a.id, blockerTaskId: a.id })).toEqual([400, 'invalid-input']);
    expect(rows(ctx, 'SELECT * FROM task_dependency ORDER BY id')).toEqual(before);
    // The same pair again is the same row (200, no new version).
    expect((await addDependency(ctx, b.id, a.id, 200)).dependency).toMatchObject({ id: ab.id, version: 1 });
    // Removed, the pair comes back as the same row; a removed dependency does not count for a cycle.
    const removed = (await ok(ctx, 'DELETE', `${D}/dependencies/${ab.id}`, { expectedVersion: ab.version }, DependencyResponse)).dependency;
    expect(removed.deletedAt).not.toBeNull();
    expect(await refused(ctx, 'DELETE', `${D}/dependencies/${ab.id}`, { expectedVersion: ab.version })).toEqual([409, 'version-conflict']);
    const reverse = (await addDependency(ctx, a.id, c.id)).dependency;
    expect(await refused(ctx, 'POST', `${D}/dependencies`, { taskId: b.id, blockerTaskId: a.id })).toEqual([409, 'dependency-cycle']);
    await ok(ctx, 'DELETE', `${D}/dependencies/${reverse.id}`, { expectedVersion: reverse.version }, DependencyResponse);
    expect((await addDependency(ctx, b.id, a.id, 200)).dependency).toMatchObject({ id: ab.id, deletedAt: null, version: 3 });
    expect(rows<{ action: string }>(ctx, "SELECT action FROM audit_log WHERE entity = 'task_dependency' AND entity_id = ? ORDER BY version_no", ab.id).map((r) => r.action)).toEqual([
      'create',
      'delete',
      'restore',
    ]);
    // A task in the trash, a task of no workspace, and a task of another workspace are refused.
    const trashed = taskId(ctx, SEED_TASKS.trial);
    const t = await getTask(ctx, trashed);
    await ok(ctx, 'DELETE', `/tasks/${trashed}`, { expectedVersion: t.version }, TaskResponse);
    expect(await refused(ctx, 'POST', `${D}/dependencies`, { taskId: a.id, blockerTaskId: trashed })).toEqual([409, 'deleted']);
    expect(await refused(ctx, 'POST', `${D}/dependencies`, { taskId: a.id, blockerTaskId: '01KF0E44M0T0000000000000Z9' })).toEqual([404, 'not-found']);
    await setFeatures(ctx, ctx.other, (f) => [...f, 'task-dependencies']);
    expect(await refused(ctx, 'POST', `${D}/dependencies`, { taskId: a.id, blockerTaskId: b.id }, ctx.other)).toEqual([404, 'not-found']);
    expect(await refused(ctx, 'GET', `${D}/tasks/${a.id}`, undefined, ctx.other)).toEqual([404, 'not-found']);
    // The editor's view: the blockers and the tasks blocked, with the other task.
    const view = await dependenciesOf(ctx, b.id);
    expect([view.state, view.blockers.map((x) => x.task.title), view.blocking.map((x) => x.task.title)]).toEqual(['blocked', ['A "Ö"'], ['C']]);
    await invariantsHold(ctx.instance);
  });
});

describe('T-022 C2: completing a blocker marks the blocked task "now unblocked"; an open blocker keeps it out of Next 5', () => {
  it('blocked, then now unblocked when the blocker is done, then no badge once started; Next 5 follows', async () => {
    const ctx = await setup();
    const blocker = await newTask(ctx, { containerId: ctx.inbox, title: 'Tilaa osat' });
    const blocked = await newTask(ctx, { containerId: ctx.inbox, title: 'Asenna osat', dueDate: '2026-01-15' });
    const inNext = async () => (await overview(ctx)).next.find((n) => n.task.id === blocked.id)?.reason ?? null;
    expect(await inNext()).toEqual({ kind: 'due-soon', days: 0 });
    await addDependency(ctx, blocked.id, blocker.id);
    expect((await states(ctx, ctx.inbox))[blocked.id]).toBe('blocked');
    expect(await inNext()).toBeNull();
    // A blocker that is waiting or doing is still open.
    await setStatus(ctx, blocker.id, 'doing');
    expect(await inNext()).toBeNull();
    await setStatus(ctx, blocker.id, 'done');
    expect((await states(ctx, ctx.inbox))[blocked.id]).toBe('unblocked');
    expect((await dependenciesOf(ctx, blocked.id)).state).toBe('unblocked');
    expect(await inNext()).toEqual({ kind: 'due-soon', days: 0 });
    // Reopened, the blocker blocks again; done again, the badge comes back; started, it goes.
    await setStatus(ctx, blocker.id, 'todo');
    expect((await states(ctx))[blocked.id]).toBe('blocked');
    await setStatus(ctx, blocker.id, 'dropped');
    expect((await states(ctx))[blocked.id]).toBe('unblocked');
    await setStatus(ctx, blocked.id, 'doing');
    expect((await states(ctx))[blocked.id]).toBeUndefined();
    // A blocker in the trash neither blocks nor unblocks.
    const second = await newTask(ctx, { containerId: ctx.inbox, title: 'Toinen' });
    const third = await newTask(ctx, { containerId: ctx.inbox, title: 'Kolmas', dueDate: '2026-01-16' });
    await addDependency(ctx, third.id, second.id);
    expect((await states(ctx))[third.id]).toBe('blocked');
    await ok(ctx, 'DELETE', `/tasks/${second.id}`, { expectedVersion: second.version }, TaskResponse);
    expect((await states(ctx))[third.id]).toBeUndefined();
    // The seed: `backups` is blocked by the done `report`, so it is now unblocked; its owner is not "me", so it is not in Next 5.
    expect((await states(ctx))[taskId(ctx, SEED_TASKS.backups)]).toBe('unblocked');
    expect((await overview(ctx)).next.map((n) => n.task.title)).not.toContain(SEED_TASKS.backups);
  });

  it('a task with no date or priority that is now unblocked is surfaced in Next 5 with that reason', async () => {
    const ctx = await setup();
    // Make room in Next 5: the seeded candidates of "me" get done until none is left.
    for (let i = 0; i < 5; i++) {
      const next = (await overview(ctx)).next;
      if (next.length === 0) break;
      for (const n of next) await setStatus(ctx, n.task.id, 'done');
    }
    const blocker = await newTask(ctx, { containerId: ctx.covec, title: 'Esivalmistelu' });
    const blocked = await newTask(ctx, { containerId: ctx.covec, title: 'Jatkotyö' });
    await addDependency(ctx, blocked.id, blocker.id);
    expect((await overview(ctx)).next.map((n) => n.task.id)).not.toContain(blocked.id);
    await setStatus(ctx, blocker.id, 'done');
    expect((await overview(ctx)).next.find((n) => n.task.id === blocked.id)?.reason).toEqual({ kind: 'now-unblocked' });
  });
});

const R = '/recurring-tasks';
const createTemplate = (ctx: Ctx, body: Record<string, unknown>, status = 201) => ok(ctx, 'POST', `${R}/templates`, body, RecurringTemplateResponse, status);
const occurrences = async (ctx: Ctx, templateId: string) => (await ok(ctx, 'GET', `${R}/templates/${templateId}/occurrences`, undefined, TaskListResponse)).tasks;
/** Every task of a template, in the trash or not: occurrence date → count. */
const occurrenceCounts = (ctx: Ctx, templateId: string): Record<string, number> =>
  Object.fromEntries(
    rows<{ d: string; n: number }>(ctx, 'SELECT occurrence_date AS d, count(*) AS n FROM task WHERE recurring_template_id = ? GROUP BY 1 ORDER BY 1', templateId).map((r) => [r.d, r.n]),
  );

/** Sets the server's clock and checks it took (trap T2). */
async function setClock(ctx: Ctx, iso: string): Promise<void> {
  const res = await call<{ now: string }>(ctx.instance, 'POST', '/api/test/clock', { now: iso });
  expect(res.status).toBe(200);
  expect((await call<{ now: string }>(ctx.instance, 'GET', '/api/health')).body.now).toBe(iso);
}

async function tick(ctx: Ctx): Promise<string[]> {
  return (await call<{ ran: string[] }>(ctx.instance, 'POST', '/api/test/recurring/tick')).body.ran;
}

function dates(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

describe('T-022 C4: the generator creates each occurrence exactly once, run twice, day by day, and after ten days of downtime (trap T2)', () => {
  it('a daily template with 2 lead days: created at once, nothing on a second run, one more each day, the missed ten days after a jump and after a restart', async () => {
    // A data directory of the test's own, so the server can stop and start again on it.
    const dataDir = mkdtempSync(path.join(tmpdir(), 'valmu-test-recurring-'));
    folders.push(dataDir);
    seedDataDirectory(dataDir, { seed: 1, clock: DEFAULT_TEST_CLOCK });
    const ctx = await setup({ dataDir });
    const { template, created } = await createTemplate(ctx, { containerId: ctx.covec, title: 'Päivittäinen kierros åäö', rrule: 'FREQ=DAILY', leadDays: 2 });
    expect(template).toMatchObject({ startsOn: '2026-01-15', generateFrom: '2026-01-15', leadDays: 2, skipHolidays: false, version: 1 });
    expect(created).toBe(3);
    expect(occurrenceCounts(ctx, template.id)).toEqual(Object.fromEntries(dates('2026-01-15', '2026-01-17').map((d) => [d, 1])));
    const first = await occurrences(ctx, template.id);
    expect(first.map((t) => [t.title, t.dueDate, t.occurrenceDate, t.status, t.recurringTemplateId])).toEqual(
      dates('2026-01-15', '2026-01-17').map((d) => ['Päivittäinen kierros åäö', d, d, 'todo', template.id]),
    );
    // Run twice at the same time: nothing new.
    for (let i = 0; i < 2; i++) expect((await call<{ created: Record<string, Record<string, number>> }>(ctx.instance, 'POST', '/api/test/recurring/run')).body.created[ctx.w]).toEqual({});
    expect(await tick(ctx)).toContain(`recurring:${ctx.w}`);
    expect(await tick(ctx)).toEqual([]);
    // Day by day: the clock moves, the nightly job is due again, one more occurrence each day.
    for (const day of ['2026-01-16', '2026-01-17', '2026-01-18']) {
      await setClock(ctx, `${day}T01:30:00.000Z`);
      expect(await tick(ctx)).toContain(`recurring:${ctx.w}`);
      expect(await tick(ctx)).toEqual([]);
      expect(Object.keys(occurrenceCounts(ctx, template.id)).at(-1)).toBe(addDays(calendarDate(day), 2));
    }
    expect(occurrenceCounts(ctx, template.id)).toEqual(Object.fromEntries(dates('2026-01-15', '2026-01-20').map((d) => [d, 1])));
    // Ten days later: every missed occurrence, once.
    await setClock(ctx, '2026-01-28T01:30:00.000Z');
    expect(await tick(ctx)).toContain(`recurring:${ctx.w}`);
    expect(occurrenceCounts(ctx, template.id)).toEqual(Object.fromEntries(dates('2026-01-15', '2026-01-30').map((d) => [d, 1])));
    // The server stopped for ten more days: the first tick after the start catches up, once.
    expect(ctx.instance.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await ctx.instance.stop();
    instances.splice(instances.indexOf(ctx.instance), 1);
    const later = await startIsolatedInstance({ dataDir, clock: '2026-02-07T07:00:00.000Z', env: { VALMU_TEST_ROUTES: '1' } });
    instances.push(later);
    const ctx2 = { ...ctx, instance: later };
    expect(await tick(ctx2)).toContain(`recurring:${ctx.w}`);
    expect(await tick(ctx2)).toEqual([]);
    expect(occurrenceCounts(ctx2, template.id)).toEqual(Object.fromEntries(dates('2026-01-15', '2026-02-09').map((d) => [d, 1])));
    // The template itself got no new version from any run.
    expect((await ok(ctx2, 'GET', `${R}/templates/${template.id}`, undefined, RecurringTemplateResponse)).template.version).toBe(1);
    await invariantsHold(later);
  });

  it('the first working day skips New Year’s Day 2027 (a Friday) and the weekend; a template in UTC-8 counts days in the workspace time zone', async () => {
    const ctx = await setup({ clock: '2026-12-28T09:00:00.000Z' });
    const { template, created } = await createTemplate(ctx, {
      containerId: ctx.atex,
      title: 'Kuukauden alku',
      rrule: 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1',
      skipHolidays: true,
      timeOfDay: '10:00',
      leadDays: 10,
    });
    expect([created, Object.keys(occurrenceCounts(ctx, template.id))]).toEqual([1, ['2027-01-04']]);
    // The seeded template of ATEX was due 2027-01-04 too (first working day, 7 days ahead); the generator made it with this request's run only for this template.
    const seeded = rows<{ id: string }>(ctx, 'SELECT id FROM recurring_template WHERE title = ?', SEED_RECURRING.inspection)[0]?.id ?? '';
    expect(Object.keys(occurrenceCounts(ctx, seeded))).toEqual([...SEED_RECURRING.inspectionOccurrences]);
    // The other workspace is in Los Angeles: at 2026-12-28 05:00 UTC it is still the 27th there.
    await setFeatures(ctx, ctx.other, (f) => [...f, 'recurring-tasks']);
    const otherTree = TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.other}/tree`)).body);
    const project = otherTree.items.find((i) => i.name === SEED_ITEMS.covec)?.id ?? '';
    await setClock(ctx, '2026-12-28T05:00:00.000Z');
    const la = await ok(ctx, 'POST', `${R}/templates`, { containerId: project, title: 'LA', rrule: 'FREQ=DAILY', leadDays: 0 }, RecurringTemplateResponse, 201, ctx.other);
    expect([la.template.startsOn, la.created]).toEqual(['2026-12-27', 1]);
  });
});

describe('T-022 C5: completing or dropping an occurrence does not change the next one', () => {
  it('done, dropped and deleted occurrences stay as they are; the next ones are created as new to-do tasks; the template keeps its version', async () => {
    const ctx = await setup();
    const { template } = await createTemplate(ctx, { containerId: ctx.covec, title: 'Viikkopalaveri', rrule: 'FREQ=WEEKLY;BYDAY=MO,TH', leadDays: 7 });
    const first = await occurrences(ctx, template.id);
    expect(first.map((t) => t.occurrenceDate)).toEqual(['2026-01-15', '2026-01-19', '2026-01-22']);
    const [thu, mon, thu2] = first as [Task, Task, Task];
    await setStatus(ctx, thu.id, 'done');
    await setStatus(ctx, mon.id, 'dropped');
    const t2 = await getTask(ctx, thu2.id);
    await ok(ctx, 'DELETE', `/tasks/${thu2.id}`, { expectedVersion: t2.version }, TaskResponse);
    // A changed due date of an occurrence stays its own.
    await setClock(ctx, '2026-01-20T08:00:00.000Z');
    await tick(ctx);
    const after = rows<{ occurrence_date: string; status: string; deleted: number }>(
      ctx,
      'SELECT occurrence_date, status, deleted_at IS NOT NULL AS deleted FROM task WHERE recurring_template_id = ? ORDER BY occurrence_date',
      template.id,
    );
    expect(after).toEqual([
      { occurrence_date: '2026-01-15', status: 'done', deleted: 0 },
      { occurrence_date: '2026-01-19', status: 'dropped', deleted: 0 },
      { occurrence_date: '2026-01-22', status: 'todo', deleted: 1 },
      { occurrence_date: '2026-01-26', status: 'todo', deleted: 0 },
    ]);
    expect((await ok(ctx, 'GET', `${R}/templates/${template.id}`, undefined, RecurringTemplateResponse)).template.version).toBe(1);
    // Deleting the template leaves its tasks; it is in the trash and comes back from there.
    const deleted = (await ok(ctx, 'DELETE', `${R}/templates/${template.id}`, { expectedVersion: 1 }, RecurringTemplateResponse)).template;
    expect(deleted.deletedAt).not.toBeNull();
    expect((await occurrences(ctx, template.id)).map((t) => t.occurrenceDate)).toEqual(['2026-01-15', '2026-01-19', '2026-01-26']);
    await setClock(ctx, '2026-01-27T08:00:00.000Z');
    await tick(ctx);
    expect(Object.keys(occurrenceCounts(ctx, template.id))).toEqual(['2026-01-15', '2026-01-19', '2026-01-22', '2026-01-26']);
    const trash = TrashListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/trash?type=recurring-template`)).body).items;
    expect(trash.map((i) => [i.entity, i.type, i.title])).toEqual([['recurring_template', 'recurring-template', 'Viikkopalaveri']]);
    const restored = RestoreResponse.parse((await call(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/recurring_template/${template.id}/restore`, { expectedVersion: deleted.version })).body);
    expect(restored.restored).toEqual([{ entity: 'recurring_template', id: template.id }]);
    // Tonight's job ran already (the template was in the trash then); the generator run makes it up now.
    expect(await tick(ctx)).toEqual([]);
    await call(ctx.instance, 'POST', '/api/test/recurring/run');
    expect(Object.keys(occurrenceCounts(ctx, template.id))).toEqual(['2026-01-15', '2026-01-19', '2026-01-22', '2026-01-26', '2026-01-29', '2026-02-02']);
  });

  it('a changed rule counts from today: no occurrence in the past; the editor fields are checked', async () => {
    const ctx = await setup();
    const { template } = await createTemplate(ctx, { containerId: ctx.atex, title: 'Varmistus', rrule: 'FREQ=MONTHLY;BYMONTHDAY=1', startsOn: '2025-06-01', leadDays: 0 });
    expect([template.startsOn, template.generateFrom]).toEqual(['2025-06-01', '2026-01-15']);
    expect(Object.keys(occurrenceCounts(ctx, template.id))).toEqual([]);
    const changed = await ok(ctx, 'PATCH', `${R}/templates/${template.id}`, { expectedVersion: 1, rrule: 'FREQ=DAILY', leadDays: 1 }, RecurringTemplateResponse);
    expect([changed.template.generateFrom, changed.created]).toEqual(['2026-01-15', 2]);
    expect(await refused(ctx, 'PATCH', `${R}/templates/${template.id}`, { expectedVersion: 1, title: 'x' })).toEqual([409, 'version-conflict']);
    expect(await refused(ctx, 'PATCH', `${R}/templates/${template.id}`, { expectedVersion: 2, rrule: 'FREQ=HOURLY' })).toEqual([400, 'recurrence-rule-invalid']);
    expect(await refused(ctx, 'POST', `${R}/templates`, { containerId: ctx.inbox, title: 'x', rrule: 'FREQ=DAILY' })).toEqual([409, 'template-container']);
    expect(await refused(ctx, 'POST', `${R}/templates`, { containerId: ctx.covec, title: 'x', rrule: 'FREQ=DAILY;BYHOUR=10' })).toEqual([400, 'recurrence-rule-invalid']);
    expect(await refused(ctx, 'POST', `${R}/templates`, { containerId: ctx.covec, title: 'x', rrule: 'FREQ=DAILY', leadDays: 366 })).toEqual([400, 'invalid-input']);
    expect(await refused(ctx, 'POST', `${R}/templates`, { containerId: ctx.covec, title: 'x', rrule: 'FREQ=DAILY', timeOfDay: '24:00' })).toEqual([400, 'invalid-input']);
    expect((await ok(ctx, 'GET', `${R}/templates?containerId=${ctx.atex}`, undefined, RecurringTemplatesResponse)).templates.map((t) => t.title)).toEqual([
      SEED_RECURRING.inspection,
      SEED_RECURRING.scan,
      'Varmistus',
    ]);
  });
});

describe('T-022 C6: with a feature disabled its routes answer "feature disabled" and the rows remain', () => {
  it('both features off: every route refuses, no row changes, the generator creates nothing and Next 5 ignores dependencies; on again, all is as before', async () => {
    const ctx = await setup();
    const blocker = await newTask(ctx, { containerId: ctx.inbox, title: 'Esto' });
    const blocked = await newTask(ctx, { containerId: ctx.inbox, title: 'Estetty', dueDate: '2026-01-15' });
    const dep = (await addDependency(ctx, blocked.id, blocker.id)).dependency;
    const { template } = await createTemplate(ctx, { containerId: ctx.covec, title: 'Päivittäin', rrule: 'FREQ=DAILY', leadDays: 0 });
    const counts = (await call<{ rows: Record<string, number> }>(ctx.instance, 'GET', `/api/w/${ctx.w}/feature-rows`)).body.rows;
    expect([counts['task-dependencies'], counts['recurring-tasks']]).toEqual([2, 3]);
    const snapshot = () => [rows(ctx, 'SELECT * FROM task_dependency ORDER BY id'), rows(ctx, 'SELECT * FROM recurring_template ORDER BY id'), rows(ctx, 'SELECT id, version FROM task ORDER BY id')];
    const before = snapshot();
    await setFeatures(ctx, ctx.w, (f) => f.filter((x) => x !== 'task-dependencies' && x !== 'recurring-tasks'));
    for (const [method, p, body] of [
      ['GET', `${D}/tasks/${blocked.id}`, undefined],
      ['GET', `${D}/states`, undefined],
      ['POST', `${D}/dependencies`, { taskId: blocker.id, blockerTaskId: blocked.id }],
      ['DELETE', `${D}/dependencies/${dep.id}`, { expectedVersion: dep.version }],
      ['GET', `${R}/templates`, undefined],
      ['GET', `${R}/templates/${template.id}`, undefined],
      ['GET', `${R}/templates/${template.id}/occurrences`, undefined],
      ['POST', `${R}/templates`, { containerId: ctx.covec, title: 'x', rrule: 'FREQ=DAILY' }],
      ['PATCH', `${R}/templates/${template.id}`, { expectedVersion: template.version, title: 'x' }],
      ['DELETE', `${R}/templates/${template.id}`, { expectedVersion: template.version }],
    ] as const) {
      expect(await refused(ctx, method, p, body), `${method} ${p}`).toEqual([403, 'feature-disabled']);
    }
    // Off: the blocked task is in Next 5 again, and the clock's next days bring no occurrence.
    expect((await overview(ctx)).next.map((n) => n.task.id)).toContain(blocked.id);
    await setClock(ctx, '2026-01-17T08:00:00.000Z');
    expect(await tick(ctx)).toContain(`recurring:${ctx.w}`);
    expect(snapshot()).toEqual(before);
    // On again: the rows are as they were; the next run makes up the missed days.
    await setFeatures(ctx, ctx.w, (f) => [...f, 'task-dependencies', 'recurring-tasks']);
    expect((await dependenciesOf(ctx, blocked.id)).state).toBe('blocked');
    expect((await overview(ctx)).next.map((n) => n.task.id)).not.toContain(blocked.id);
    await call(ctx.instance, 'POST', '/api/test/recurring/run');
    expect(Object.keys(occurrenceCounts(ctx, template.id))).toEqual(['2026-01-15', '2026-01-16', '2026-01-17']);
  });
});
