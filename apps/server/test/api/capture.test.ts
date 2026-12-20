// Quick capture and the palette's task search over HTTP (task T-012 C2, C3, C4; spec UC1, UC32,
// § 12.5 "API / integration": every endpoint with valid and invalid input, audit log, workspace
// isolation). The expected fields are literal values, not the parser's output, so a server that
// parses differently from the client fails here (trap T2). The clock of the instance is Thursday
// 2026-01-15T09:00Z; the requests give that instant as `now`.
import path from 'node:path';
import {
  type ApiErrorBody,
  type CaptureFields,
  CaptureRefusal,
  CaptureResponse,
  type ContainerItem,
  FindTasksResponse,
  ItemWriteResponse,
  PeopleResponse,
  type Task,
  TaskListResponse,
  TreeResponse,
  WorkspaceListResponse,
} from '@valmu/schema';
import { dumpDatabaseFile, isErrorLine, type IsolatedInstance, openEventStream, SEED_ITEMS, SEED_ORGANIZATIONS, SEED_PEOPLE, SEED_TASKS, startIsolatedInstance } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const NOW = '2026-01-15T09:00:00.000Z';
const STRANGER = '01KF0E44M0NSXCHWSRKSPACE00';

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
  me: string;
  matti: string;
  supplier: string;
}

async function setup(): Promise<Ctx> {
  const instance = await startIsolatedInstance({ workspaces: 2 });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.features.includes('sites'))?.id;
  const plain = list.find((x) => !x.settings?.features.includes('sites'))?.id;
  if (!w || !plain) throw new Error('seed: a workspace with and one without the feature sites');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body);
  const people = PeopleResponse.parse((await call(instance, 'GET', `/api/w/${w}/people`)).body);
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  const matti = people.people.find((p) => p.name === SEED_PEOPLE.supplierContact)?.id;
  const supplier = people.organizations.find((o) => o.name === SEED_ORGANIZATIONS.supplier)?.id;
  if (!covec || !matti || !supplier || !people.mePersonId) throw new Error('seed');
  return { instance, w, plain, inbox: tree.inbox.id, covec, me: people.mePersonId, matti, supplier };
}

/** The fields a line should create; a date is written as text here and checked as a calendar date by the route's schema. */
function fields(ctx: Ctx, f: Partial<Omit<CaptureFields, 'dueDate'>> & { dueDate?: string | null }): CaptureFields {
  return { containerId: ctx.inbox, title: '', priority: null, dueDate: null, owner: null, waitingOn: null, ...f } as CaptureFields;
}

interface Line {
  text: string;
  expect: CaptureFields;
  choices?: Record<string, unknown>;
}

async function capture(ctx: Ctx, lines: Line[], extra: Record<string, unknown> = {}, w = ctx.w) {
  return call<CaptureResponse & ApiErrorBody>(ctx.instance, 'POST', `/api/w/${w}/capture`, { now: NOW, defaultContainerId: null, lines, ...extra });
}

async function created(ctx: Ctx, lines: Line[], extra: Record<string, unknown> = {}): Promise<Task[]> {
  const res = await capture(ctx, lines, extra);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return CaptureResponse.parse(res.body).tasks;
}

async function createItem(ctx: Ctx, name: string, captureCode?: string): Promise<ContainerItem> {
  const res = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/items`, { kind: 'project', name, ...(captureCode ? { captureCode } : {}) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return ItemWriteResponse.parse(res.body).item;
}

async function taskCount(ctx: Ctx, containerId: string): Promise<number> {
  return TaskListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tasks?containerId=${containerId}`)).body).tasks.length;
}

describe('POST /api/w/:id/capture', () => {
  it('C3: creates exactly the fields of the chips: project by code, priority, Finnish date, "me" as owner; with its history row and change event', async () => {
    const ctx = await setup();
    const stream = await openEventStream(ctx.instance);
    try {
      const [task] = await created(ctx, [
        { text: 'Korjaa pumppu #covec !1 pe', expect: fields(ctx, { containerId: ctx.covec, title: 'Korjaa pumppu', priority: 1, dueDate: '2026-01-16' }) },
      ]);
      expect(task).toMatchObject({
        containerId: ctx.covec,
        title: 'Korjaa pumppu',
        priority: 1,
        dueDate: '2026-01-16',
        status: 'todo',
        ownerPersonId: ctx.me,
        parentTaskId: null,
        waitingPersonId: null,
      });
      expect(await stream.next((e) => e.entity === 'task' && e.ids.includes(task?.id ?? ''))).toMatchObject({ op: 'create', workspaceId: ctx.w });
      const audit = dumpDatabaseFile(path.join(ctx.instance.dataDir, ctx.w, 'data.db')).tables['audit_log'];
      if (!audit) throw new Error('no audit_log');
      const rows = audit.rows.filter((r) => r[audit.columns.indexOf('entity_id')] === `'${task?.id}'`);
      expect(rows.map((r) => r[audit.columns.indexOf('summary_code')])).toEqual(["'create'"]);
    } finally {
      stream.close();
    }
  });

  it('English date words, @owner and >waiting (a person, an organization); the owner stays "me" when waiting', async () => {
    const ctx = await setup();
    const [a, b, c] = await created(ctx, [
      { text: 'Call back @matti next week', expect: fields(ctx, { title: 'Call back', owner: ctx.matti, dueDate: '2026-01-19' }) },
      { text: 'Tarjous >matti', expect: fields(ctx, { title: 'Tarjous', waitingOn: { personId: ctx.matti } }) },
      { text: 'Toimitus >esimerkki vko 9', expect: fields(ctx, { title: 'Toimitus', waitingOn: { organizationId: ctx.supplier }, dueDate: '2026-02-23' }) },
    ]);
    expect(a).toMatchObject({ ownerPersonId: ctx.matti, status: 'todo', dueDate: '2026-01-19' });
    expect(b).toMatchObject({ ownerPersonId: ctx.me, status: 'waiting', waitingPersonId: ctx.matti, waitingSince: NOW });
    expect(c).toMatchObject({ ownerPersonId: ctx.me, status: 'waiting', waitingOrganizationId: ctx.supplier });
  });

  it('C2: an exact capture code wins over a name prefix', async () => {
    const ctx = await setup();
    await createItem(ctx, 'Covec varaosat');
    const [task] = await created(ctx, [{ text: 'Osat #covec', expect: fields(ctx, { containerId: ctx.covec, title: 'Osat' }) }]);
    expect(task?.containerId).toBe(ctx.covec);
  });

  it('C2: an ambiguous prefix creates nothing until the request names the choice', async () => {
    const ctx = await setup();
    const a = await createItem(ctx, 'Testi A');
    const b = await createItem(ctx, 'Testi B');
    const before = await taskCount(ctx, ctx.inbox);
    const refused = await capture(ctx, [{ text: 'Kokeile #testi', expect: fields(ctx, { title: 'Kokeile' }) }]);
    expect([refused.status, refused.body.error]).toEqual([409, 'capture-unresolved']);
    expect(CaptureRefusal.parse(refused.body.current).lines[0]?.problems).toEqual(['ambiguous']);
    expect(await taskCount(ctx, ctx.inbox)).toBe(before);
    expect(await taskCount(ctx, a.id)).toBe(0);
    expect(await taskCount(ctx, b.id)).toBe(0);
    // A choice that is not one of the candidates does not resolve it.
    const wrong = await capture(ctx, [{ text: 'Kokeile #testi', choices: { project: ctx.covec }, expect: fields(ctx, { containerId: ctx.covec, title: 'Kokeile' }) }]);
    expect(wrong.body.error).toBe('capture-unresolved');
    const [task] = await created(ctx, [{ text: 'Kokeile #testi', choices: { project: b.id }, expect: fields(ctx, { containerId: b.id, title: 'Kokeile' }) }]);
    expect(task?.containerId).toBe(b.id);
  });

  it('an unknown #project sends the task to the Inbox, also from a project page, and keeps the text', async () => {
    const ctx = await setup();
    const [task] = await created(ctx, [{ text: 'Korjaa #xyz', expect: fields(ctx, { title: 'Korjaa #xyz' }) }], { defaultContainerId: ctx.covec });
    expect(task?.containerId).toBe(ctx.inbox);
    const [onPage] = await created(ctx, [{ text: 'Sivulta', expect: fields(ctx, { containerId: ctx.covec, title: 'Sivulta' }) }], { defaultContainerId: ctx.covec });
    expect(onPage?.containerId).toBe(ctx.covec);
  });

  it('C3: refuses with capture-changed when the chips differ from what the server resolves now, and creates nothing', async () => {
    const ctx = await setup();
    const before = await taskCount(ctx, ctx.covec);
    const res = await capture(ctx, [{ text: 'Korjaa #covec pe', expect: fields(ctx, { containerId: ctx.covec, title: 'Korjaa', dueDate: '2026-01-23' }) }]);
    expect([res.status, res.body.error]).toEqual([409, 'capture-changed']);
    expect(CaptureRefusal.parse(res.body.current).lines[0]).toMatchObject({ changed: true, fields: { dueDate: '2026-01-16' } });
    expect(await taskCount(ctx, ctx.covec)).toBe(before);
  });

  it('C4: ten lines become ten tasks in one request, in order; one unresolved line creates none', async () => {
    const ctx = await setup();
    const lines = Array.from({ length: 10 }, (_, i) => ({ text: `Rivi ${i + 1} !2`, expect: fields(ctx, { title: `Rivi ${i + 1}`, priority: 2 }) }));
    const before = await taskCount(ctx, ctx.inbox);
    const bad = await capture(ctx, [...lines.slice(0, 9), { text: 'Rivi !1 !2', expect: fields(ctx, { title: 'Rivi' }) }]);
    expect(bad.body.error).toBe('capture-unresolved');
    expect(await taskCount(ctx, ctx.inbox)).toBe(before);
    const tasks = await created(ctx, lines);
    expect(tasks.map((t) => t.title)).toEqual(lines.map((l) => l.expect.title));
    const inbox = TaskListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tasks?containerId=${ctx.inbox}`)).body).tasks;
    expect(inbox.slice(-10).map((t) => t.title)).toEqual(lines.map((l) => l.expect.title));
  });

  it('+site stays text without the feature sites, and an unknown +site and %tag stay in the title with the feature on', async () => {
    const ctx = await setup();
    // T-019: `%kiire` names the seeded tag now (tests of %tag: apps/server/test/api/tags.test.ts); an unknown `%xyz` stays text.
    const [withSites] = await created(ctx, [{ text: 'Mittaus +kj %xyz', expect: fields(ctx, { title: 'Mittaus +kj %xyz' }) }]);
    expect(withSites?.title).toBe('Mittaus +kj %xyz');
    const plainTree = TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.plain}/tree`)).body);
    const res = await capture(ctx, [{ text: 'Mittaus +kj', expect: { ...fields(ctx, { title: 'Mittaus +kj' }), containerId: plainTree.inbox.id } }], {}, ctx.plain);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it('refuses invalid input, an empty title and a non-member', async () => {
    const ctx = await setup();
    for (const body of [
      {},
      { now: NOW, defaultContainerId: null, lines: [] },
      { now: 'eilen', defaultContainerId: null, lines: [{ text: 'x', expect: fields(ctx, { title: 'x' }) }] },
      { now: NOW, defaultContainerId: null, lines: [{ text: 'x'.repeat(2001), expect: fields(ctx, { title: 'x' }) }] },
      { now: NOW, defaultContainerId: null, lines: [{ text: 'x', expect: fields(ctx, { title: 'x' }), extra: 1 }] },
    ]) {
      const res = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/capture`, body);
      expect([res.status, res.body.error], JSON.stringify(body).slice(0, 80)).toEqual([400, 'invalid-input']);
    }
    const empty = await capture(ctx, [{ text: '#covec !1', expect: fields(ctx, { containerId: ctx.covec }) }]);
    expect([empty.status, empty.body.error]).toEqual([409, 'capture-unresolved']);
    const stranger = await capture(ctx, [{ text: 'x', expect: fields(ctx, { title: 'x' }) }], {}, STRANGER);
    expect([stranger.status, stranger.body.error]).toEqual([403, 'not-a-member']);
  });

  it('isolation: a container of another workspace is not a default, and the other workspace gets nothing', async () => {
    const ctx = await setup();
    const plainTree = TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.plain}/tree`)).body);
    const before = await call(ctx.instance, 'GET', `/api/w/${ctx.plain}/tasks?containerId=${plainTree.inbox.id}`);
    const [task] = await created(ctx, [{ text: 'Täällä', expect: fields(ctx, { title: 'Täällä' }) }], { defaultContainerId: plainTree.inbox.id });
    expect(task?.containerId).toBe(ctx.inbox);
    const after = await call(ctx.instance, 'GET', `/api/w/${ctx.plain}/tasks?containerId=${plainTree.inbox.id}`);
    expect(after.body).toEqual(before.body);
  });
});

describe('GET /api/w/:id/find-tasks', () => {
  it('finds live tasks by a part of the title, those that start with it first; not tasks in the trash', async () => {
    const ctx = await setup();
    const res = await call(ctx.instance, 'GET', `/api/w/${ctx.w}/find-tasks?q=${encodeURIComponent('KOEAJO')}`);
    expect(res.status).toBe(200);
    expect(FindTasksResponse.parse(res.body).tasks.map((t) => t.title)).toEqual([SEED_TASKS.trial]);
    const part = FindTasksResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/find-tasks?q=tehtävä`)).body).tasks.map((t) => t.title);
    expect(part).not.toContain(SEED_TASKS.trashed);
    const many = FindTasksResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/find-tasks?q=a`)).body).tasks;
    expect(many.length).toBeGreaterThan(3);
    expect(many.length).toBeLessThanOrEqual(20);
    const starts = many.map((t) => t.title.toLowerCase().startsWith('a'));
    expect(starts).toEqual([...starts].sort((x, y) => Number(y) - Number(x)));
  });

  it('refuses an empty query and a non-member', async () => {
    const ctx = await setup();
    const empty = await call<ApiErrorBody>(ctx.instance, 'GET', `/api/w/${ctx.w}/find-tasks?q=%20`);
    expect([empty.status, empty.body.error]).toEqual([400, 'invalid-input']);
    const stranger = await call<ApiErrorBody>(ctx.instance, 'GET', `/api/w/${STRANGER}/find-tasks?q=a`);
    expect([stranger.status, stranger.body.error]).toEqual([403, 'not-a-member']);
  });
});
