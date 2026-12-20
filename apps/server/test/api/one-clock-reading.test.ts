// One clock reading per write (task T-054 C1; spec § 5 `WaitingOn`, the invariant `waiting-on`:
// `waiting_since` lies between `created_at` and `updated_at`). Trap T1: the fixed test clock returns
// the same instant on every reading and hides a write that reads the clock twice. Here the clock
// moves 1 ms forward on each reading, like the system clock does between two readings that are
// 1 ms apart, so a rule that reads the time before the write path reads it again stores two
// different times. The app runs in this process (as in `workspace-routing.test.ts`) so that the
// test can give it that clock.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type CaptureFields, CaptureResponse, PeopleResponse, TaskResponse, TreeResponse, WorkspaceListResponse, WorkspaceResponse } from '@valmu/schema';
import { DEFAULT_TEST_CLOCK, SEED_PEOPLE, seedDataDirectory } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';
import type { Clock } from '../../src/clock.ts';
import { openDataDirectory } from '../../src/db/index.ts';
import { createChangeBus } from '../../src/events.ts';
import { createLogger } from '../../src/logger.ts';
import { loopbackHosts } from '../../src/security.ts';
import { WorkspaceService } from '../../src/workspaces/service.ts';
import { call } from './helpers/json.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const f of cleanups.splice(0).reverse()) f();
});

/** A clock that is 1 ms later on each reading. */
function movingClock(iso: string): Clock & { readings: () => number } {
  const start = Date.parse(iso);
  let n = 0;
  return { now: () => new Date(start + n++), readings: () => n };
}

interface Stamps {
  created_at: string;
  updated_at: string;
  waiting_since: string | null;
  done_at: string | null;
  status: string;
}

async function setup() {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'valmu-test-'));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const seed = seedDataDirectory(dataDir, { seed: 1, clock: DEFAULT_TEST_CLOCK, workspaces: 2 });
  const owner = seed.users[0];
  if (!owner) throw new Error('seed');
  const clock = movingClock(DEFAULT_TEST_CLOCK);
  const data = openDataDirectory(dataDir, { now: () => clock.now() });
  const service = new WorkspaceService({ dataDir, clock, data });
  cleanups.push(() => {
    service.close();
    data.close();
  });
  const bus = createChangeBus();
  const app = createApp({
    config: { dataDir, port: 0, bind: '127.0.0.1', fixedClock: undefined, webDir: undefined, testRoutes: false },
    clock,
    logger: createLogger(clock, () => undefined),
    invariants: () => service.invariants(),
    security: { token: 'unit-test-token', allowedHosts: loopbackHosts(4870) },
    bus,
    api: { localUser: owner, workspaces: service, clock, bus },
  });
  const instance = {
    api: (urlPath: string, init: RequestInit = {}) =>
      Promise.resolve(app.request(urlPath, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), host: '127.0.0.1:4870', 'x-valmu-token': 'unit-test-token' } })),
  };
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.features.includes('sites'))?.id;
  if (!w) throw new Error('seed: a workspace with the feature sites');
  const inbox = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body).inbox.id;
  const matti = PeopleResponse.parse((await call(instance, 'GET', `/api/w/${w}/people`)).body).people.find((p) => p.name === SEED_PEOPLE.supplierContact)?.id;
  if (!matti) throw new Error('seed: the supplier contact');
  const stamps = (id: string): Stamps =>
    service.open(w).db.prepare('SELECT created_at, updated_at, waiting_since, done_at, status FROM task WHERE id = ?').get(id) as Stamps;
  return { instance, clock, service, w, inbox, matti, stamps };
}

describe('C1: a task created as waiting has waiting_since equal to created_at when the clock moves between readings', () => {
  it('trap T1: the test clock moves on each reading', async () => {
    const { clock } = await setup();
    const before = clock.readings();
    expect(clock.now().getTime()).toBeLessThan(clock.now().getTime());
    expect(clock.readings()).toBe(before + 2);
  });

  it('capture with >person', async () => {
    const { instance, clock, w, inbox, matti, stamps } = await setup();
    const expectFields = { containerId: inbox, title: 'Tarjous', priority: null, dueDate: null, owner: null, waitingOn: { personId: matti } } as CaptureFields;
    const readings = clock.readings();
    const res = await call(instance, 'POST', `/api/w/${w}/capture`, { now: DEFAULT_TEST_CLOCK, defaultContainerId: null, lines: [{ text: 'Tarjous >matti', expect: expectFields }] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    // The request read the clock more than once, so a second reading would have been later.
    expect(clock.readings() - readings).toBeGreaterThan(1);
    const [task] = CaptureResponse.parse(res.body).tasks;
    if (!task) throw new Error('no task');
    const s = stamps(task.id);
    expect(s.status).toBe('waiting');
    expect(s.waiting_since).toBe(s.created_at);
    expect(s.updated_at).toBe(s.created_at);
  });

  it('POST tasks with waitingOn, and with the status waiting', async () => {
    const { instance, w, inbox, matti, stamps } = await setup();
    for (const body of [
      { containerId: inbox, title: 'Odottaa Mattia', waitingOn: { personId: matti } },
      { containerId: inbox, title: 'Odottaa', status: 'waiting' },
    ]) {
      const res = await call(instance, 'POST', `/api/w/${w}/tasks`, body);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const s = stamps(TaskResponse.parse(res.body).task.id);
      expect(s.status).toBe('waiting');
      expect(s.waiting_since, body.title).toBe(s.created_at);
    }
  });

  it('the same reading stamps done_at on POST tasks, and waiting_since and done_at on PATCH tasks', async () => {
    const { instance, w, inbox, matti, stamps } = await setup();
    const done = await call(instance, 'POST', `/api/w/${w}/tasks`, { containerId: inbox, title: 'Valmis', status: 'done' });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const d = stamps(TaskResponse.parse(done.body).task.id);
    expect(d.done_at).toBe(d.created_at);

    const created = await call(instance, 'POST', `/api/w/${w}/tasks`, { containerId: inbox, title: 'Muuttuu' });
    const task = TaskResponse.parse(created.body).task;
    const waiting = await call(instance, 'PATCH', `/api/w/${w}/tasks/${task.id}`, { expectedVersion: task.version, merge: false, waitingOn: { personId: matti } });
    expect(waiting.status, JSON.stringify(waiting.body)).toBe(200);
    const s = stamps(task.id);
    expect(s.waiting_since).toBe(s.updated_at);
    const closed = await call(instance, 'PATCH', `/api/w/${w}/tasks/${task.id}`, { expectedVersion: TaskResponse.parse(waiting.body).task.version, merge: false, status: 'done' });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    const c = stamps(task.id);
    expect(c.done_at).toBe(c.updated_at);
  });
});

describe('C2: another write that stamps a time read before the write path', () => {
  it('a new workspace: its settings row and its Inbox have one created_at', async () => {
    const { instance, service } = await setup();
    const res = await call(instance, 'POST', '/api/workspaces', { name: 'Kellotesti' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const db = service.open(WorkspaceResponse.parse(res.body).workspace.id).db;
    const settings = db.prepare('SELECT created_at FROM workspace_settings').pluck().get();
    const inbox = db.prepare("SELECT created_at FROM container WHERE kind = 'inbox'").pluck().get();
    expect(typeof settings).toBe('string');
    expect(inbox).toBe(settings);
  });
});
