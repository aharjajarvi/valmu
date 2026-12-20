// Request routing to a workspace (task T-007 C3, C6; spec § 3.1 "A request is authorised against
// Membership first and only then routed to that workspace's file", § 12.5 "API / integration":
// workspace isolation). Trap T1: the refused workspace exists, with its database file, and the
// refused user exists; the same request by a member succeeds.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type ApiErrorBody, WorkspaceListResponse, WorkspaceResponse } from '@valmu/schema';
import {
  DEFAULT_TEST_CLOCK,
  dumpDatabaseFile,
  isErrorLine,
  openEventStream,
  seedDataDirectory,
  type IsolatedInstance,
  type SeedResult,
  startIsolatedInstance,
} from '@valmu/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';
import { fixedClock } from '../../src/clock.ts';
import { openDataDirectory } from '../../src/db/index.ts';
import { createChangeBus } from '../../src/events.ts';
import { createLogger } from '../../src/logger.ts';
import { loopbackHosts } from '../../src/security.ts';
import { WorkspaceService } from '../../src/workspaces/service.ts';
import { call } from './helpers/json.ts';

const TEST_ROUTES = { VALMU_TEST_ROUTES: '1' };
const instances: IsolatedInstance[] = [];
const temps: string[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A seeded data directory kept by the test, so the test knows the seeded users and workspaces. */
function seeded(workspaces = 2): { dataDir: string; seed: SeedResult } {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'valmu-test-'));
  temps.push(dataDir);
  return { dataDir, seed: seedDataDirectory(dataDir, { seed: 1, clock: DEFAULT_TEST_CLOCK, workspaces }) };
}

async function start(dataDir: string, env: Record<string, string> = TEST_ROUTES): Promise<IsolatedInstance> {
  const instance = await startIsolatedInstance({ dataDir, env });
  instances.push(instance);
  return instance;
}

/** Makes `userId` the local user of the instance: every request then acts as that user. */
function actAs(dataDir: string, userId: string): void {
  const db = new Database(path.join(dataDir, 'instance.db'));
  db.prepare('UPDATE instance_settings SET local_user_id = ?').run(userId);
  db.close();
}

describe('C3: a request for a workspace without a membership is refused before the file is opened', () => {
  it('trap T1: the second user, who exists and has no membership in an existing workspace, is refused; a member is not', async () => {
    const { dataDir, seed } = seeded();
    const [owner, second] = seed.users;
    const [first, other] = seed.workspaces;
    if (!owner || !second || !first || !other) throw new Error('seed');
    // The seed: the owner owns both workspaces; the second user is a viewer of `other` only.
    actAs(dataDir, second.id);
    const asSecond = await start(dataDir);
    expect(existsSync(path.join(dataDir, first.dir, 'data.db'))).toBe(true);

    for (const [method, url, body] of [
      ['GET', `/api/w/${first.id}/settings`, undefined],
      ['PATCH', `/api/w/${first.id}/settings`, { expectedVersion: 1, name: 'Vallattu' }],
      ['POST', `/api/w/${first.id}/test/containers`, { kind: 'project' }],
      ['GET', `/api/w/${first.id}/test/features/ideas/items`, undefined],
    ] as const) {
      const res = await call<ApiErrorBody>(asSecond, method, url, body);
      expect([method, url, res.status, res.body.error]).toEqual([method, url, 403, 'not-a-member']);
    }
    // The same user reaches the workspace it is a member of; as a viewer it cannot write there.
    const own = await call(asSecond, 'GET', `/api/w/${other.id}/settings`);
    expect(own.status).toBe(200);
    expect(WorkspaceResponse.parse(own.body).workspace.role).toBe('viewer');
    const write = await call<ApiErrorBody>(asSecond, 'POST', `/api/w/${other.id}/test/containers`, { kind: 'project' });
    expect([write.status, write.body.error]).toEqual([403, 'forbidden-role']);
    expect(WorkspaceListResponse.parse((await call(asSecond, 'GET', '/api/workspaces')).body).workspaces.map((w) => w.id)).toEqual([other.id]);
    await asSecond.stop();
    instances.splice(instances.indexOf(asSecond), 1);

    // The owner gets the very workspace the second user was refused.
    actAs(dataDir, owner.id);
    const asOwner = await start(dataDir);
    const res = await call(asOwner, 'GET', `/api/w/${first.id}/settings`);
    expect(res.status).toBe(200);
    expect(WorkspaceResponse.parse(res.body).workspace.settings?.name).toBe(first.name);
  });

  it('the membership is checked in the instance database and the workspace database is not reached', async () => {
    const { dataDir, seed } = seeded();
    const [owner, second] = seed.users;
    const [first, other] = seed.workspaces;
    if (!owner || !second || !first || !other) throw new Error('seed');
    const clock = fixedClock(DEFAULT_TEST_CLOCK);
    const data = openDataDirectory(dataDir, { now: () => clock.now() });
    const service = new WorkspaceService({ dataDir, clock, data });
    const opened: string[] = [];
    const open = service.open.bind(service);
    service.open = (id: string) => {
      opened.push(id);
      return open(id);
    };
    const bus = createChangeBus();
    const app = createApp({
      config: { dataDir, port: 0, bind: '127.0.0.1', fixedClock: DEFAULT_TEST_CLOCK, webDir: undefined, testRoutes: true },
      clock,
      logger: createLogger(clock, () => undefined),
      invariants: () => service.invariants(),
      security: { token: 'unit-test-token', allowedHosts: loopbackHosts(4870) },
      bus,
      api: { localUser: second, workspaces: service, clock, bus },
    });
    const request = (method: string, url: string) => app.request(url, { method, headers: { host: '127.0.0.1:4870', 'x-valmu-token': 'unit-test-token' } });
    try {
      expect((await request('GET', `/api/w/${first.id}/settings`)).status).toBe(403);
      expect((await request('GET', `/api/w/${first.id}/test/features/ideas/items`)).status).toBe(403);
      expect(opened).toEqual([]);
      expect((await request('GET', `/api/w/${other.id}/settings`)).status).toBe(200);
      expect(opened).toEqual([other.id]);
    } finally {
      service.close();
      data.close();
    }
  });

  it('an unknown workspace ID is refused the same way, and a registered workspace without its file answers workspace-missing', async () => {
    const { dataDir, seed } = seeded();
    const [first, other] = seed.workspaces;
    if (!first || !other) throw new Error('seed');
    rmSync(path.join(dataDir, other.dir), { recursive: true });
    const instance = await start(dataDir);
    // The missing file is reported at start as an error line; that is the expected state here.
    instance.log.splice(0);
    const unknown = await call<ApiErrorBody>(instance, 'GET', '/api/w/01KF0E44M0ZZZZZZZZZZZZZZZZ/settings');
    expect([unknown.status, unknown.body.error]).toEqual([403, 'not-a-member']);
    const missing = await call<ApiErrorBody>(instance, 'GET', `/api/w/${other.id}/settings`);
    expect([missing.status, missing.body.error]).toEqual([409, 'workspace-missing']);
    const listed = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
    expect(listed.find((w) => w.id === other.id)).toEqual({ id: other.id, role: 'owner', state: 'missing', dir: other.dir, settings: null });
    expect(listed.find((w) => w.id === first.id)?.state).toBe('ok');
  });
});

describe('workspace isolation (spec § 12.5 "API / integration")', () => {
  it('with 5 workspaces: a row written in one workspace cannot be read or written through any other', async () => {
    const { dataDir, seed } = seeded(5);
    const instance = await start(dataDir);
    const ids = seed.workspaces.map((w) => w.id);
    const rows = new Map<string, { id: string; version: number }>();
    for (const id of ids) {
      const res = await call<{ row: { id: string; version: number } }>(instance, 'POST', `/api/w/${id}/test/containers`, { kind: 'project' });
      expect(res.status).toBe(201);
      rows.set(id, res.body.row);
    }
    for (const owner of ids) {
      const row = rows.get(owner);
      if (!row) throw new Error('row');
      for (const through of ids) {
        const read = await call<ApiErrorBody>(instance, 'GET', `/api/w/${through}/test/containers/${row.id}`);
        const write = await call<ApiErrorBody>(instance, 'PATCH', `/api/w/${through}/test/containers/${row.id}`, { kind: 'area', expectedVersion: row.version });
        if (through === owner) {
          expect(read.status).toBe(200);
        } else {
          expect([read.status, read.body.error]).toEqual([404, 'not-found']);
          expect([write.status, write.body.error]).toEqual([404, 'not-found']);
        }
      }
    }
    // Each file holds exactly its own row and the seeded containers; nothing leaked into another.
    await instance.stop();
    instances.splice(instances.indexOf(instance), 1);
    for (const w of seed.workspaces) {
      const dump = dumpDatabaseFile(path.join(dataDir, w.dir, 'data.db'));
      const ids_ = (dump.tables['container']?.rows ?? []).map((r) => String(r[0]).replaceAll("'", ''));
      for (const [owner, row] of rows) expect(ids_.includes(row.id), `${row.id} in ${w.id}`).toBe(owner === w.id);
    }
  });
});

describe('the WriteContext of a request (T-006 write path, T-008 change bus)', () => {
  it('a write commits with the request user, publishes one change event with its workspace, and a stale version answers 409', async () => {
    const { dataDir, seed } = seeded();
    const [owner] = seed.users;
    const [first] = seed.workspaces;
    if (!owner || !first) throw new Error('seed');
    const instance = await start(dataDir);
    const stream = await openEventStream(instance);
    const created = await call<{ row: { id: string; version: number; createdBy: string } }>(instance, 'POST', `/api/w/${first.id}/test/containers`, { kind: 'project' });
    expect(created.status).toBe(201);
    expect(created.body.row.createdBy).toBe(owner.id);
    const event = await stream.next((e) => e.entity === 'container');
    expect(event).toMatchObject({ entity: 'container', ids: [created.body.row.id], op: 'create', workspaceId: first.id });

    const updated = await call<{ row: { version: number } }>(instance, 'PATCH', `/api/w/${first.id}/test/containers/${created.body.row.id}`, { kind: 'area', expectedVersion: 1 });
    expect([updated.status, updated.body.row.version]).toEqual([200, 2]);
    await stream.next((e) => e.entity === 'container' && e.op === 'update');
    const count = stream.events.length;
    const stale = await call<ApiErrorBody>(instance, 'PATCH', `/api/w/${first.id}/test/containers/${created.body.row.id}`, { kind: 'project', expectedVersion: 1 });
    expect([stale.status, stale.body.error]).toEqual([409, 'version-conflict']);
    expect(stale.body.current).toMatchObject({ id: created.body.row.id, kind: 'area', version: 2 });
    // A refused write publishes nothing.
    await new Promise((r) => setTimeout(r, 200));
    expect(stream.events.length).toBe(count);
    stream.close();
  });
});
