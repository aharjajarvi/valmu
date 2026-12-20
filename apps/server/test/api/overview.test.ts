// The Overview and the attention signals over HTTP (task T-021; spec UC18, UC30, § 7): `GET overview`,
// `GET attention`, `GET` and `PATCH attention-settings`. C5: changing a threshold changes which
// projects are flagged. The feature toggles of spec § 12.5: the site widget follows `sites`, the
// staleness list and the priority-1 limit follow `weekly-review`; the rest is core. Trap T2: "today"
// is the server clock in each workspace's zone, with the server process in UTC.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  type ApiErrorBody,
  AttentionResponse,
  AttentionSettingsResponse,
  OverviewResponse,
  type Task,
  TaskResponse,
  TreeResponse,
  WorkspaceListResponse,
  WorkspaceResponse,
} from '@valmu/schema';
import {
  DEFAULT_TEST_CLOCK,
  type IsolatedInstance,
  isErrorLine,
  openEventStream,
  SEED_ITEMS,
  SEED_SITE_TASKS,
  SEED_SITES,
  SEED_TASKS,
  seedDataDirectory,
  startIsolatedInstance,
  WORKSPACE_NAMES,
} from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

interface Ctx {
  instance: IsolatedInstance;
  /** `Työ`: Helsinki, every default feature. */
  w: string;
  /** `Toiminimi "Ö'ljy" 🏠`: Los Angeles, no optional feature. */
  plain: string;
  inbox: string;
  covec: string;
  energy: string;
}

async function setup(options: { clock?: string; env?: Record<string, string>; dataDir?: string } = {}): Promise<Ctx> {
  const instance = await startIsolatedInstance({ workspaces: 2, ...options });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  const plain = list.find((x) => x.settings?.name === WORKSPACE_NAMES[1])?.id;
  if (!w || !plain) throw new Error('seed: workspaces');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body);
  const item = (name: string) => tree.items.find((i) => i.name === name)?.id ?? '';
  return { instance, w, plain, inbox: tree.inbox.id, covec: item(SEED_ITEMS.covec), energy: item(SEED_ITEMS.energy) };
}

async function overview(ctx: Ctx, w = ctx.w): Promise<OverviewResponse> {
  const res = await call(ctx.instance, 'GET', `/api/w/${w}/overview`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return OverviewResponse.parse(res.body);
}

async function attention(ctx: Ctx, w = ctx.w): Promise<AttentionResponse> {
  const res = await call(ctx.instance, 'GET', `/api/w/${w}/attention`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return AttentionResponse.parse(res.body);
}

async function settings(ctx: Ctx, w = ctx.w) {
  return AttentionSettingsResponse.parse((await call(ctx.instance, 'GET', `/api/w/${w}/attention-settings`)).body).settings;
}

async function patchSettings(ctx: Ctx, body: Record<string, unknown>, w = ctx.w) {
  const res = await call(ctx.instance, 'PATCH', `/api/w/${w}/attention-settings`, { expectedVersion: (await settings(ctx, w)).version, ...body });
  return { status: res.status, body: res.body };
}

async function newTask(ctx: Ctx, body: Record<string, unknown>, w = ctx.w): Promise<Task> {
  const res = await call(ctx.instance, 'POST', `/api/w/${w}/tasks`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return TaskResponse.parse(res.body).task;
}

async function setFeatures(ctx: Ctx, change: (features: string[]) => string[], w = ctx.w) {
  const current = WorkspaceResponse.parse((await call(ctx.instance, 'GET', `/api/w/${w}/settings`)).body).workspace.settings;
  const res = await call(ctx.instance, 'PATCH', `/api/w/${w}/settings`, { expectedVersion: current?.version, features: change([...(current?.features ?? [])]) });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

const titles = (tasks: { title: string }[]) => tasks.map((t) => t.title);
const flaggedNames = (a: AttentionResponse) => a.flagged.map((f) => f.name);

describe('GET overview on the seed (clock 2026-01-15 09:00 UTC, Helsinki)', () => {
  it('has the counters, Next 5 with reasons, the waiting list, my tasks and the site widget', async () => {
    const ctx = await setup();
    const o = await overview(ctx);
    expect(o.today).toBe('2026-01-15');
    expect(o.settings).toEqual({ priorityOneLimit: 3, waitingNudgeDays: 14, staleDays: 30, dueSoonDays: 7, attentionListSize: 6 });
    // The Inbox task due tomorrow is the first; the rest of Next 5 is priority 1, then priority 2 (created today).
    expect(o.next.map((n) => [n.task.title, n.reason])).toEqual([
      [SEED_TASKS.call, { kind: 'due-soon', days: 1 }],
      [SEED_TASKS.trialSubtasks[1], { kind: 'oldest-priority-2', days: 0 }],
    ]);
    expect(titles(o.lists.overdue)).toEqual([]);
    expect(titles(o.lists.dueToday)).toEqual([]);
    expect(titles(o.lists.dueSoon)).toEqual([SEED_TASKS.call]);
    expect(titles(o.lists.waiting)).toEqual([SEED_TASKS.waiting]);
    // Both were created at the seed's one instant: their order is by ID.
    expect(titles(o.lists.inbox).sort()).toEqual([SEED_TASKS.call, SEED_TASKS.order].sort());
    expect(titles(o.lists.mine)).toContain(SEED_TASKS.call);
    expect(titles(o.lists.mine)).not.toContain(SEED_TASKS.backups);
    expect(o.lists.stale).toEqual([]);
    expect(o.sites?.map((g) => [g.name, titles(g.tasks)])).toEqual([[SEED_SITES.main, [SEED_SITE_TASKS.meter]]]);
    // Every live project and area; the one in the trash is not there. Nothing is flagged in the seed.
    expect(o.projects.map((p) => p.name).sort()).toEqual([SEED_ITEMS.atex, SEED_ITEMS.covec, SEED_ITEMS.energy, SEED_ITEMS.factoryIt, SEED_ITEMS.heating].sort());
    expect(o.projects.every((p) => p.level === 'quiet')).toBe(true);
    expect(o.projects.find((p) => p.name === SEED_ITEMS.covec)).toMatchObject({ open: 5, overdue: 0, waiting: 1, nextDue: '2026-01-30', priorityOne: 1, overLimit: false });
  });

  it('the trial parent with open subtasks is not in Next 5 (UC25), and a task of another workspace never is', async () => {
    const ctx = await setup();
    await newTask(ctx, { containerId: TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.plain}/tree`)).body).inbox.id, title: 'Toisen tilan myöhässä', dueDate: '2026-01-01' }, ctx.plain);
    const o = await overview(ctx);
    expect(titles(o.next.map((n) => n.task))).not.toContain(SEED_TASKS.trial);
    expect(titles(o.lists.overdue)).toEqual([]);
    expect(titles((await overview(ctx, ctx.plain)).lists.overdue)).toEqual(['Toisen tilan myöhässä']);
  });
});

describe('attention levels over HTTP', () => {
  it('an overdue task makes its project red, puts it first in the sidebar list and counts in its folders', async () => {
    const ctx = await setup();
    await newTask(ctx, { containerId: ctx.covec, title: 'Myöhässä 1', dueDate: '2026-01-13' });
    await newTask(ctx, { containerId: ctx.covec, title: 'Myöhässä 2', dueDate: '2026-01-14' });
    await newTask(ctx, { containerId: ctx.energy, title: 'Tänään', dueDate: '2026-01-15' });
    const a = await attention(ctx);
    expect(a.flagged.map((f) => [f.name, f.level, f.reasons])).toEqual([
      [SEED_ITEMS.covec, 'red', [{ kind: 'overdue', count: 2 }]],
      [SEED_ITEMS.energy, 'amber', [{ kind: 'due-today', count: 1 }]],
    ]);
    expect(a.listSize).toBe(6);
    const tree = TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tree`)).body);
    const folder = (name: string) => tree.folders.find((f) => f.name === name)?.id;
    // Covec-linja is in Tehdas › Linjat: both folders report it; Energiamittaus is at the top level.
    expect(a.folders.find((f) => f.folderId === folder('Linjat'))).toMatchObject({ flagged: 1, late: 2 });
    expect(a.folders.find((f) => f.folderId === folder('Tehdas'))).toMatchObject({ flagged: 1, late: 2 });
    expect(a.folders.find((f) => f.folderId === folder('Toiminimi'))).toMatchObject({ flagged: 0, late: 0 });
    const o = await overview(ctx);
    expect(titles(o.lists.overdue)).toEqual(['Myöhässä 1', 'Myöhässä 2']);
    expect(o.projects.slice(0, 2).map((p) => p.name)).toEqual([SEED_ITEMS.covec, SEED_ITEMS.energy]);
  });

  it('the fourth open priority-1 task puts a project over the limit without changing its level', async () => {
    const ctx = await setup();
    // Koeajo is the first priority-1 task of Covec-linja.
    for (const n of [2, 3]) await newTask(ctx, { containerId: ctx.covec, title: `P1 nro ${n}`, priority: 1 });
    expect((await overview(ctx)).projects.find((p) => p.name === SEED_ITEMS.covec)).toMatchObject({ priorityOne: 3, overLimit: false, level: 'quiet' });
    await newTask(ctx, { containerId: ctx.covec, title: 'P1 nro 4', priority: 1 });
    expect((await overview(ctx)).projects.find((p) => p.name === SEED_ITEMS.covec)).toMatchObject({ priorityOne: 4, overLimit: true, level: 'quiet' });
    expect((await patchSettings(ctx, { priorityOneLimit: 4 })).status).toBe(200);
    expect((await overview(ctx)).projects.find((p) => p.name === SEED_ITEMS.covec)).toMatchObject({ overLimit: false });
  });
});

describe('C5: changing a threshold changes which projects are flagged', () => {
  it('a waiting task of 17 days flags its project with the nudge age 14 and 16, not with 17', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'valmu-test-'));
    dirs.push(dataDir);
    seedDataDirectory(dataDir, { seed: 1, clock: DEFAULT_TEST_CLOCK });
    const first = await setup({ dataDir });
    await newTask(first, { containerId: first.energy, title: 'Odottaa toimittajaa', status: 'waiting' });
    expect(flaggedNames(await attention(first))).toEqual([]);
    await first.instance.stop();
    instances.splice(instances.indexOf(first.instance), 1);

    // 17 days later (and the waiting task of Covec-linja is 17 days old too).
    const ctx = await setup({ dataDir, clock: '2026-02-01T09:00:00.000Z' });
    const energy = async () => (await attention(ctx)).flagged.find((f) => f.name === SEED_ITEMS.energy);
    expect(await energy()).toMatchObject({ level: 'amber', reasons: [{ kind: 'waiting-nudge', count: 1, days: 17 }] });

    const events = await openEventStream(ctx.instance);
    try {
      expect((await patchSettings(ctx, { waitingNudgeDays: 17 })).status).toBe(200);
      // The clients refetch on the `workspace` event of the settings change.
      expect((await events.next((e) => e.entity === 'workspace')).ids).toEqual([ctx.w]);
    } finally {
      events.close();
    }
    expect(await energy()).toBeUndefined();
    expect((await settings(ctx)).waitingNudgeDays).toBe(17);
    expect((await patchSettings(ctx, { waitingNudgeDays: 16 })).status).toBe(200);
    expect(await energy()).toMatchObject({ reasons: [{ kind: 'waiting-nudge', count: 1, days: 17 }] });
  });

  it('the length of the sidebar list, the due-soon days and the staleness days are settings too', async () => {
    const ctx = await setup();
    await newTask(ctx, { containerId: ctx.covec, title: 'Kymmenen päivän päästä', dueDate: '2026-01-25' });
    expect(titles((await overview(ctx)).lists.dueSoon)).not.toContain('Kymmenen päivän päästä');
    expect((await patchSettings(ctx, { dueSoonDays: 10, attentionListSize: 2 })).status).toBe(200);
    const o = await overview(ctx);
    expect(titles(o.lists.dueSoon)).toContain('Kymmenen päivän päästä');
    expect(o.next.map((n) => n.task.title)).toContain('Kymmenen päivän päästä');
    expect((await attention(ctx)).listSize).toBe(2);
    expect((await patchSettings(ctx, { staleDays: 365 })).status).toBe(200);
  });
});

describe('attention-settings: validation and the optimistic lock', () => {
  it('refuses values out of range, unknown keys, an empty change and a stale version', async () => {
    const ctx = await setup();
    for (const body of [{ priorityOneLimit: 0 }, { waitingNudgeDays: 366 }, { staleDays: 1.5 }, { attentionListSize: 51 }, { colour: 'x' }, {}]) {
      const res = await patchSettings(ctx, body);
      expect([res.status, (res.body as ApiErrorBody).error], JSON.stringify(body)).toEqual([400, 'invalid-input']);
    }
    const version = (await settings(ctx)).version;
    expect((await call(ctx.instance, 'PATCH', `/api/w/${ctx.w}/attention-settings`, { expectedVersion: version, dueSoonDays: 5 })).status).toBe(200);
    const stale = await call<ApiErrorBody & { current: { dueSoonDays: number } }>(ctx.instance, 'PATCH', `/api/w/${ctx.w}/attention-settings`, { expectedVersion: version, dueSoonDays: 6 });
    expect([stale.status, stale.body.error, stale.body.current.dueSoonDays]).toEqual([409, 'version-conflict', 5]);
    // A change that changes nothing keeps the version.
    const same = await patchSettings(ctx, { dueSoonDays: 5 });
    expect(AttentionSettingsResponse.parse(same.body).settings.version).toBe(version + 1);
  });

  it('the settings of one workspace do not change another', async () => {
    const ctx = await setup();
    expect((await patchSettings(ctx, { waitingNudgeDays: 3 })).status).toBe(200);
    expect((await settings(ctx, ctx.plain)).waitingNudgeDays).toBe(14);
  });
});

describe('feature toggles (spec § 3.1, § 12.5): the site widget follows `sites`, staleness and the limit follow `weekly-review`', () => {
  it('while `sites` is off the site widget is null; switched on again it is back', async () => {
    const ctx = await setup();
    await setFeatures(ctx, (f) => f.filter((k) => k !== 'sites'));
    expect((await overview(ctx)).sites).toBeNull();
    await setFeatures(ctx, (f) => [...f, 'sites']);
    expect((await overview(ctx)).sites?.map((g) => g.name)).toEqual([SEED_SITES.main]);
  });

  it('while `weekly-review` is off: no staleness list, no limit warning, and its two settings answer feature-disabled', async () => {
    const ctx = await setup();
    for (const n of [2, 3, 4]) await newTask(ctx, { containerId: ctx.covec, title: `P1 nro ${n}`, priority: 1 });
    expect((await overview(ctx)).projects.find((p) => p.name === SEED_ITEMS.covec)?.overLimit).toBe(true);
    await setFeatures(ctx, (f) => f.filter((k) => k !== 'weekly-review'));
    const o = await overview(ctx);
    expect(o.lists.stale).toBeNull();
    expect(o.projects.find((p) => p.name === SEED_ITEMS.covec)).toMatchObject({ priorityOne: 4, overLimit: false });
    for (const body of [{ priorityOneLimit: 5 }, { staleDays: 10 }]) {
      const res = await patchSettings(ctx, body);
      expect([res.status, (res.body as ApiErrorBody).error]).toEqual([403, 'feature-disabled']);
    }
    // The core thresholds stay editable.
    expect((await patchSettings(ctx, { waitingNudgeDays: 10 })).status).toBe(200);
    await setFeatures(ctx, (f) => [...f, 'weekly-review']);
    expect((await overview(ctx)).projects.find((p) => p.name === SEED_ITEMS.covec)?.overLimit).toBe(true);
    expect((await overview(ctx)).lists.stale).toEqual([]);
  });

  it('a workspace without optional features has the core parts', async () => {
    const ctx = await setup();
    const o = await overview(ctx, ctx.plain);
    expect([o.sites, o.lists.stale]).toEqual([null, null]);
    expect(o.lists.waiting.length).toBeGreaterThan(0);
  });
});

describe('trap T2: "today" of each workspace in its own zone, with the server process in UTC', () => {
  it('at 22:30 UTC a task due on the 15th is overdue in Helsinki (the 16th) and due today in Los Angeles (the 15th)', async () => {
    const ctx = await setup({ clock: '2026-01-15T22:30:00.000Z', env: { TZ: 'UTC' } });
    const plainInbox = TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.plain}/tree`)).body).inbox.id;
    await newTask(ctx, { containerId: ctx.covec, title: 'Viidestoista', dueDate: '2026-01-15' });
    await newTask(ctx, { containerId: plainInbox, title: 'Fifteenth', dueDate: '2026-01-15' }, ctx.plain);
    const hki = await overview(ctx);
    // The seeded call is due on the 16th: today in Helsinki.
    expect([hki.today, titles(hki.lists.overdue), titles(hki.lists.dueToday)]).toEqual(['2026-01-16', ['Viidestoista'], [SEED_TASKS.call]]);
    expect(hki.next[0]).toMatchObject({ task: { title: 'Viidestoista' }, reason: { kind: 'overdue', days: 1 } });
    const la = await overview(ctx, ctx.plain);
    expect([la.today, titles(la.lists.overdue), titles(la.lists.dueToday)]).toEqual(['2026-01-15', [], ['Fifteenth']]);
    expect(la.next[0]).toMatchObject({ task: { title: 'Fifteenth' }, reason: { kind: 'due-soon', days: 0 } });
  });
});
