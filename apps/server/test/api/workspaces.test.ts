// Workspaces (task T-007 C1, C6; spec § 3.1, UC19, § 12.5 row "Workspaces"): the first start,
// creating a workspace with its own database file, and create, rename, reorder and archive with 1
// and with 5 seeded workspaces whose names hold åäö, quotes, an emoji and a double space (trap T2).
// Every call goes through a real server process on an isolated instance.
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type ApiErrorBody,
  FEATURE_KEYS,
  HealthResponse,
  MeResponse,
  presetFeatures,
  SCHEMA_VERSION,
  UserSettings,
  WorkspaceListResponse,
  WorkspaceResponse,
} from '@valmu/schema';
import {
  DEFAULT_TEST_CLOCK,
  dumpDatabaseFile,
  isErrorLine,
  openEventStream,
  startIsolatedInstance,
  WORKSPACE_NAMES,
  type IsolatedInstance,
} from '@valmu/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { upgradeDatabase } from '../../src/db/index.ts';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];
const temps: string[] = [];

async function start(options: Parameters<typeof startIsolatedInstance>[0] = {}): Promise<IsolatedInstance> {
  const instance = await startIsolatedInstance(options);
  instances.push(instance);
  return instance;
}

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** An empty temporary data directory that outlives a stop, for a restart; removed after the test. */
function tempDataDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'valmu-test-'));
  temps.push(dir);
  return dir;
}

async function list(instance: IsolatedInstance) {
  const res = await call(instance, 'GET', '/api/workspaces');
  expect(res.status).toBe(200);
  return WorkspaceListResponse.parse(res.body).workspaces;
}

/** The schema text of a workspace database created by the runner alone: the full schema. */
function fullWorkspaceSchema(): string[] {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'valmu-test-'));
  temps.push(dir);
  const r = upgradeDatabase(path.join(dir, 'data.db'), { kind: 'workspace', now: () => new Date(DEFAULT_TEST_CLOCK) });
  r.db.close();
  return dumpDatabaseFile(path.join(dir, 'data.db')).schema;
}

describe('first start (spec § 3.1: the first start asks for the name of the first workspace)', () => {
  it('creates the local user and no workspace; the API says firstStart until the first workspace exists', async () => {
    const instance = await start({ empty: true });
    const me = MeResponse.parse((await call(instance, 'GET', '/api/me')).body);
    expect(me.auth).toBe('none');
    expect(me.firstStart).toBe(true);
    expect(me.user.name).not.toBe('');
    expect(await list(instance)).toEqual([]);
    // No workspace folder: only the instance database, the token and the logs.
    const folders = readdirSync(instance.dataDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    expect(folders).toEqual(['logs']);
    const instanceDb = new Database(path.join(instance.dataDir, 'instance.db'), { readonly: true });
    try {
      expect(instanceDb.prepare('SELECT id FROM user').pluck().all()).toEqual([me.user.id]);
      expect(instanceDb.prepare('SELECT local_user_id FROM instance_settings').pluck().all()).toEqual([me.user.id]);
      expect(instanceDb.prepare('SELECT count(*) FROM workspace').pluck().get()).toBe(0);
    } finally {
      instanceDb.close();
    }
  });

  it('C1: creating a workspace creates <data dir>/<workspace id>/data.db with the full schema and its settings inside it', async () => {
    const instance = await start({ dataDir: tempDataDir() });
    const me = MeResponse.parse((await call(instance, 'GET', '/api/me')).body);
    const stream = await openEventStream(instance);
    const res = await call(instance, 'POST', '/api/workspaces', { name: 'Työ' });
    expect(res.status).toBe(201);
    const { workspace } = WorkspaceResponse.parse(res.body);
    expect(workspace).toMatchObject({
      role: 'owner',
      state: 'ok',
      settings: {
        id: workspace.id,
        name: 'Työ',
        accentColour: '#3b6ea5',
        sortOrder: 1,
        archivedAt: null,
        capturePrefix: null,
        features: presetFeatures('everything'),
        timeZone: 'Europe/Helsinki',
        currency: 'EUR',
        vatBasisPoints: 2550,
        version: 1,
        createdAt: DEFAULT_TEST_CLOCK,
        updatedAt: null,
      },
    });
    expect((await stream.next((e) => e.entity === 'workspace')).ids).toEqual([workspace.id]);
    stream.close();

    const file = path.join(instance.dataDir, workspace.id, 'data.db');
    expect(existsSync(file)).toBe(true);
    const dump = dumpDatabaseFile(file);
    expect(dump.schemaVersion).toBe(SCHEMA_VERSION.workspace);
    expect(dump.schema).toEqual(fullWorkspaceSchema());
    const db = new Database(file, { readonly: true });
    try {
      expect(db.prepare('SELECT workspace_id, name, created_by, time_zone, currency, vat_basis_points FROM workspace_settings').all()).toEqual([
        { workspace_id: workspace.id, name: 'Työ', created_by: me.user.id, time_zone: 'Europe/Helsinki', currency: 'EUR', vat_basis_points: 2550 },
      ]);
    } finally {
      db.close();
    }
    const instanceDb = new Database(path.join(instance.dataDir, 'instance.db'), { readonly: true });
    try {
      expect(instanceDb.prepare('SELECT id, dir FROM workspace').all()).toEqual([{ id: workspace.id, dir: workspace.id }]);
      expect(instanceDb.prepare('SELECT user_id, workspace_id, role FROM membership').all()).toEqual([
        { user_id: me.user.id, workspace_id: workspace.id, role: 'owner' },
      ]);
    } finally {
      instanceDb.close();
    }
    expect(MeResponse.parse((await call(instance, 'GET', '/api/me')).body).firstStart).toBe(false);
    const health = HealthResponse.parse(await (await fetch(new URL('/api/health', instance.url))).json());
    expect(health.invariants.ok).toBe(true);

    // A restart opens the new workspace and keeps the one local user.
    await instance.stop();
    instances.splice(instances.indexOf(instance), 1);
    const again = await start({ dataDir: instance.dataDir });
    expect(MeResponse.parse((await call(again, 'GET', '/api/me')).body).user).toEqual(me.user);
    expect((await list(again)).map((w) => w.settings?.name)).toEqual(['Työ']);
  });

  it('a start on an instance database with several users and no local user stops with a clear message (exit code 2)', async () => {
    const run = startIsolatedInstance({
      beforeStart: (dataDir) => {
        const db = new Database(path.join(dataDir, 'instance.db'));
        db.prepare('DELETE FROM instance_settings').run();
        db.close();
      },
    });
    await expect(run).rejects.toThrow(/server exited with code 2 before listening/);
    await expect(run).rejects.toThrow(/holds 2 users and names no local user/);
  });
});

for (const count of [1, 5]) {
  describe(`workspaces with ${count} seeded workspace(s) (spec § 12.5 "Workspaces", trap T2)`, () => {
    it('lists them by sort order with their names unchanged', async () => {
      const instance = await start({ workspaces: count });
      const all = await list(instance);
      expect(all).toHaveLength(count);
      expect(new Set(all.map((w) => w.settings?.name))).toEqual(new Set(WORKSPACE_NAMES.slice(0, count)));
      const orders = all.map((w) => w.settings?.sortOrder ?? 0);
      expect(orders).toEqual([...orders].sort((a, b) => a - b));
      expect(all.every((w) => w.role === 'owner' && w.state === 'ok')).toBe(true);
    });

    it('creates, renames, reorders, archives and restores from the archive', async () => {
      const instance = await start({ workspaces: count });
      const stream = await openEventStream(instance);
      const before = await list(instance);

      // Create: the name is trimmed at the ends only; the new workspace sorts last.
      const created = await call(instance, 'POST', '/api/workspaces', { name: '  Uusi  työtila "åäö" 🙂  ', preset: 'minimal', accentColour: '#AA00FF' });
      expect(created.status).toBe(201);
      const fresh = WorkspaceResponse.parse(created.body).workspace;
      expect(fresh.settings).toMatchObject({ name: 'Uusi  työtila "åäö" 🙂', features: [], accentColour: '#aa00ff' });
      expect(fresh.settings?.sortOrder).toBe(Math.max(...before.map((w) => w.settings?.sortOrder ?? 0)) + 1);
      let all = await list(instance);
      expect(all.map((w) => w.id)).toEqual([...before.map((w) => w.id), fresh.id]);

      // Rename the first one; a second rename with the old version is refused and changes nothing.
      const first = all[0];
      if (!first?.settings) throw new Error('no workspace');
      const renamed = await call(instance, 'PATCH', `/api/w/${first.id}/settings`, { expectedVersion: first.settings.version, name: 'Ääkköset  ja välit' });
      expect(renamed.status).toBe(200);
      expect(WorkspaceResponse.parse(renamed.body).workspace.settings).toMatchObject({ name: 'Ääkköset  ja välit', version: first.settings.version + 1 });
      expect((await stream.next((e) => e.entity === 'workspace' && e.op === 'update' && e.ids.includes(first.id))).ids).toEqual([first.id]);
      const stale = await call<ApiErrorBody>(instance, 'PATCH', `/api/w/${first.id}/settings`, { expectedVersion: first.settings.version, name: 'Ei näin' });
      expect(stale.status).toBe(409);
      expect(stale.body.error).toBe('version-conflict');
      expect(stale.body.current).toMatchObject({ name: 'Ääkköset  ja välit' });

      // Reorder: reversed.
      const reversed = [...all.map((w) => w.id)].reverse();
      const reordered = await call(instance, 'PUT', '/api/workspaces/order', { ids: reversed });
      expect(reordered.status).toBe(200);
      all = await list(instance);
      expect(all.map((w) => w.id)).toEqual(reversed);
      expect(all.map((w) => w.settings?.sortOrder)).toEqual(reversed.map((_, i) => i + 1));
      // An order that leaves one out, or names a stranger, is refused.
      if (reversed.length > 1) expect((await call(instance, 'PUT', '/api/workspaces/order', { ids: reversed.slice(1) })).status).toBe(400);
      expect((await call(instance, 'PUT', '/api/workspaces/order', { ids: [...reversed.slice(1), '01KF0E44M0ZZZZZZZZZZZZZZZZ'] })).status).toBe(400);

      // Archive the last one, then take it out of the archive. It stays listed in between.
      const last = all.at(-1);
      if (!last?.settings) throw new Error('no workspace');
      const archived = await call(instance, 'PATCH', `/api/w/${last.id}/settings`, { expectedVersion: last.settings.version, archived: true });
      const archivedSettings = WorkspaceResponse.parse(archived.body).workspace.settings;
      expect(archivedSettings?.archivedAt).toBe(DEFAULT_TEST_CLOCK);
      expect((await list(instance)).find((w) => w.id === last.id)?.settings?.archivedAt).toBe(DEFAULT_TEST_CLOCK);
      const back = await call(instance, 'PATCH', `/api/w/${last.id}/settings`, { expectedVersion: archivedSettings?.version, archived: false });
      expect(WorkspaceResponse.parse(back.body).workspace.settings?.archivedAt).toBeNull();
      expect(await list(instance)).toHaveLength(count + 1);
      stream.close();
    });

    it('changes the other settings of one workspace and no other workspace', async () => {
      const instance = await start({ workspaces: count });
      const all = await list(instance);
      const target = all.at(-1);
      if (!target?.settings) throw new Error('no workspace');
      const others = all.filter((w) => w.id !== target.id);
      const res = await call(instance, 'PATCH', `/api/w/${target.id}/settings`, {
        expectedVersion: target.settings.version,
        accentColour: '#123abc',
        capturePrefix: 'öö1:',
        timeZone: 'America/New_York',
        currency: 'SEK',
        vatBasisPoints: 1200,
        features: ['mcp', 'ideas'],
      });
      expect(res.status).toBe(200);
      expect(WorkspaceResponse.parse(res.body).workspace.settings).toMatchObject({
        accentColour: '#123abc',
        capturePrefix: 'öö1:',
        timeZone: 'America/New_York',
        currency: 'SEK',
        vatBasisPoints: 1200,
        features: ['ideas', 'mcp'],
      });
      const after = await list(instance);
      expect(after.filter((w) => w.id !== target.id)).toEqual(others);
      // A change that changes nothing keeps the version.
      const version = WorkspaceResponse.parse(res.body).workspace.settings?.version;
      const same = await call(instance, 'PATCH', `/api/w/${target.id}/settings`, { expectedVersion: version, currency: 'SEK' });
      expect(WorkspaceResponse.parse(same.body).workspace.settings?.version).toBe(version);
    });
  });
}

describe('workspace requests with invalid input', () => {
  it('every invalid body is refused with 400 invalid-input and changes nothing', async () => {
    const instance = await start({ workspaces: 2 });
    const before = await list(instance);
    const target = before[0];
    if (!target?.settings) throw new Error('no workspace');
    const bad: [string, string, unknown][] = [
      ['POST', '/api/workspaces', { name: '' }],
      ['POST', '/api/workspaces', { name: '   ' }],
      ['POST', '/api/workspaces', { name: 'x'.repeat(81) }],
      ['POST', '/api/workspaces', { name: 'rivi\nvaihto' }],
      ['POST', '/api/workspaces', { name: 'Työ', extra: 1 }],
      ['POST', '/api/workspaces', { name: 'Työ', preset: 'minimal', features: [] }],
      ['POST', '/api/workspaces', { name: 'Työ', preset: 'all' }],
      ['POST', '/api/workspaces', { name: 'Työ', features: ['teleport'] }],
      ['POST', '/api/workspaces', { name: 'Työ', features: ['ideas', 'ideas'] }],
      ['POST', '/api/workspaces', { name: 'Työ', capturePrefix: 'TN:' }],
      ['POST', '/api/workspaces', { name: 'Työ', timeZone: 'Mars/Base' }],
      ['POST', '/api/workspaces', { name: 'Työ', currency: 'eur' }],
      ['POST', '/api/workspaces', { name: 'Työ', vatBasisPoints: 25.5 }],
      ['POST', '/api/workspaces', { name: 'Työ', accentColour: 'red' }],
      ['POST', '/api/workspaces', '{"name": '],
      ['POST', '/api/workspaces', ['Työ']],
      ['PATCH', `/api/w/${target.id}/settings`, { name: 'Ei versiota' }],
      ['PATCH', `/api/w/${target.id}/settings`, { expectedVersion: target.settings.version }],
      ['PATCH', `/api/w/${target.id}/settings`, { expectedVersion: target.settings.version, sortOrder: 7 }],
      ['PUT', '/api/workspaces/order', { ids: [] }],
      ['POST', '/api/workspaces/register', { dir: '../muualla' }],
      ['PATCH', '/api/me/settings', { theme: 'blue' }],
    ];
    for (const [method, url, body] of bad) {
      const res = await call<ApiErrorBody>(instance, method, url, body);
      expect([method, url, JSON.stringify(body), res.status, res.body.error]).toEqual([method, url, JSON.stringify(body), 400, 'invalid-input']);
    }
    expect(await list(instance)).toEqual(before);
  });

  it('a capture prefix belongs to one workspace: a second one is refused with 409', async () => {
    const instance = await start({ workspaces: 2 });
    const res = await call<ApiErrorBody>(instance, 'POST', '/api/workspaces', { name: 'Kolmas', capturePrefix: 'tn:' });
    expect([res.status, res.body.error]).toEqual([409, 'capture-prefix-taken']);
  });

  it('presets and copying: minimal ticks nothing, everything ticks every feature but MCP, copy takes another workspace’s set', async () => {
    const instance = await start({ workspaces: 3 });
    const all = await list(instance);
    const source = all.find((w) => w.settings?.features.length === 1);
    if (!source) throw new Error('the seed has a workspace with one feature');
    const make = async (body: object) => WorkspaceResponse.parse((await call(instance, 'POST', '/api/workspaces', { name: 'Uusi', ...body })).body).workspace.settings?.features;
    expect(await make({ preset: 'minimal' })).toEqual([]);
    expect(await make({ preset: 'everything' })).toEqual(FEATURE_KEYS.filter((k) => k !== 'mcp'));
    expect(await make({ copyFeaturesFrom: source.id })).toEqual(source.settings?.features);
    expect(await make({ features: ['mcp'] })).toEqual(['mcp']);
    const features = (await call<{ presets: { everything: string[] } }>(instance, 'GET', '/api/features')).body;
    expect(features.presets.everything).toEqual(presetFeatures('everything'));
  });
});

describe('user settings (UserSetting, spec § 5)', () => {
  it('reads the defaults, changes theme, language and key bindings, and keeps them over a restart', async () => {
    const instance = await start({ dataDir: tempDataDir() });
    expect(UserSettings.parse((await call(instance, 'GET', '/api/me/settings')).body)).toEqual({
      language: null,
      theme: 'system',
      customThemeId: null,
      customThemes: [],
      keyBindings: {},
    });
    const res = await call(instance, 'PATCH', '/api/me/settings', { theme: 'dark', language: 'fi', keyBindings: { 'switch-workspace-1': 'Alt+Shift+1' } });
    expect(res.status).toBe(200);
    const changed = UserSettings.parse(res.body);
    expect(changed).toEqual({ language: 'fi', theme: 'dark', customThemeId: null, customThemes: [], keyBindings: { 'switch-workspace-1': 'Alt+Shift+1' } });
    expect(UserSettings.parse((await call(instance, 'PATCH', '/api/me/settings', { language: null })).body).language).toBeNull();
    await instance.stop();
    instances.splice(instances.indexOf(instance), 1);
    const again = await start({ dataDir: instance.dataDir });
    expect(UserSettings.parse((await call(again, 'GET', '/api/me/settings')).body)).toEqual({ ...changed, language: null });
  });
});
