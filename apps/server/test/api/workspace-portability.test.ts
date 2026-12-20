// Portable workspace files (task T-007 C2; spec § 3.1 "a workspace file carries its configuration
// when moved to another machine", § 3.2 "copy the workspace folder, register it, and it opens").
// A workspace made on instance A is copied into the data directory of instance B, which has other
// users, and registered there over the API.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type ApiErrorBody, HealthResponse, MeResponse, WorkspaceListResponse, WorkspaceResponse, type WorkspaceSettings } from '@valmu/schema';
import { DEFAULT_TEST_CLOCK, isErrorLine, type IsolatedInstance, seedDataDirectory, startIsolatedInstance } from '@valmu/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];
const temps: string[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/**
 * Copies a folder. Not `fs.cpSync`: on Windows, Node.js 22.22 writes a destination name with `åäö`
 * as mangled bytes (`kopio Ã¥Ã¤Ã¶`).
 */
function copyFolder(from: string, to: string): void {
  mkdirSync(to);
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.isDirectory()) copyFolder(path.join(from, e.name), path.join(to, e.name));
    else copyFileSync(path.join(from, e.name), path.join(to, e.name));
  }
}

function seededDir(seed: number): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'valmu-test-'));
  temps.push(dir);
  seedDataDirectory(dir, { seed, clock: DEFAULT_TEST_CLOCK });
  return dir;
}

async function start(dataDir: string): Promise<IsolatedInstance> {
  const instance = await startIsolatedInstance({ dataDir, env: { VALMU_TEST_ROUTES: '1' } });
  instances.push(instance);
  return instance;
}

async function stop(instance: IsolatedInstance): Promise<void> {
  await instance.stop();
  instances.splice(instances.indexOf(instance), 1);
}

describe('C2: a workspace folder copied to another isolated instance and registered there opens with its settings', () => {
  it('keeps every setting and row, maps the other instance’s users to the local user, and survives a restart', async () => {
    // Instance A: a workspace with settings other than the defaults, a row, and a rename.
    const dirA = seededDir(1);
    const a = await start(dirA);
    const created = await call(a, 'POST', '/api/workspaces', {
      name: 'Siirrettävä  "tila" åäö',
      accentColour: '#0a7e8c',
      capturePrefix: 'sir:',
      timeZone: 'America/New_York',
      currency: 'SEK',
      vatBasisPoints: 2400,
      features: ['time-journal', 'ideas'],
    });
    expect(created.status).toBe(201);
    const id = WorkspaceResponse.parse(created.body).workspace.id;
    const row = await call<{ row: { id: string } }>(a, 'POST', `/api/w/${id}/test/containers`, { kind: 'project' });
    expect(row.status).toBe(201);
    const renamed = await call(a, 'PATCH', `/api/w/${id}/settings`, { expectedVersion: 1, name: 'Siirrettävä  "tila" åäö 2' });
    const settingsA = WorkspaceResponse.parse(renamed.body).workspace.settings as WorkspaceSettings;
    const userA = MeResponse.parse((await call(a, 'GET', '/api/me')).body).user;
    await stop(a);

    // Instance B: other seed, other users. The folder is copied in while B runs, then registered.
    const dirB = seededDir(2);
    const b = await start(dirB);
    const userB = MeResponse.parse((await call(b, 'GET', '/api/me')).body).user;
    expect(userB.id).not.toBe(userA.id);
    copyFolder(path.join(dirA, id), path.join(dirB, id));
    const registered = await call(b, 'POST', '/api/workspaces/register', { dir: id });
    expect(registered.status).toBe(201);
    const workspace = WorkspaceResponse.parse(registered.body).workspace;
    expect(workspace).toEqual({ id, role: 'owner', state: 'ok', dir: id, settings: settingsA });
    expect(WorkspaceResponse.parse((await call(b, 'GET', `/api/w/${id}/settings`)).body).workspace.settings).toEqual(settingsA);

    // The row is there, now attributed to B's local user; the invariants hold.
    const moved = await call<{ row: { id: string; createdBy: string } }>(b, 'GET', `/api/w/${id}/test/containers/${row.body.row.id}`);
    expect(moved.status).toBe(200);
    expect(moved.body.row.createdBy).toBe(userB.id);
    expect(HealthResponse.parse(await (await fetch(new URL('/api/health', b.url))).json()).invariants.ok).toBe(true);
    const fileB = new Database(path.join(dirB, id, 'data.db'), { readonly: true });
    try {
      const users = fileB.prepare('SELECT DISTINCT user_id FROM audit_log UNION SELECT created_by FROM workspace_settings UNION SELECT updated_by FROM workspace_settings').pluck().all();
      expect(users).toEqual([userB.id]);
    } finally {
      fileB.close();
    }

    // A second registration of the same folder, or a copy of it under another name, is refused.
    const again = await call<ApiErrorBody>(b, 'POST', '/api/workspaces/register', { dir: id });
    expect([again.status, again.body.error]).toEqual([409, 'already-registered']);
    copyFolder(path.join(dirA, id), path.join(dirB, 'kopio åäö'));
    const copy = await call<ApiErrorBody>(b, 'POST', '/api/workspaces/register', { dir: 'kopio åäö' });
    expect([copy.status, copy.body.error]).toEqual([409, 'already-registered']);
    mkdirSync(path.join(dirB, 'tyhjä'));
    const empty = await call<ApiErrorBody>(b, 'POST', '/api/workspaces/register', { dir: 'tyhjä' });
    expect([empty.status, empty.body.error]).toEqual([404, 'not-found']);

    // After a restart B opens it with the same settings.
    await stop(b);
    const b2 = await start(dirB);
    const listed = WorkspaceListResponse.parse((await call(b2, 'GET', '/api/workspaces')).body).workspaces.find((w) => w.id === id);
    expect(listed?.settings).toEqual(settingsA);
    expect(existsSync(path.join(dirA, id, 'data.db'))).toBe(true);
  });
});
