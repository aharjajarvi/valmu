// Feature toggles (task T-007 C4, C6; spec § 3.1 "Features per workspace", § 12.5 row "Feature
// toggles"). No optional feature has routes yet, so the development-only routes under
// `/api/w/:workspaceId/test/features/<feature>/items` (VALMU_TEST_ROUTES=1) stand in: they are
// registered with `featureRoutes`, the same call a feature task uses, and write `container` rows.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type ApiErrorBody, FEATURE_KEYS, type FeatureKey, WorkspaceResponse } from '@valmu/schema';
import { DEFAULT_TEST_CLOCK, dumpDatabaseFile, isErrorLine, type IsolatedInstance, seedDataDirectory, startIsolatedInstance } from '@valmu/testkit';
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

async function setup(workspaces = 2) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'valmu-test-'));
  temps.push(dataDir);
  const seed = seedDataDirectory(dataDir, { seed: 1, clock: DEFAULT_TEST_CLOCK, workspaces });
  const instance = await startIsolatedInstance({ dataDir, env: { VALMU_TEST_ROUTES: '1' } });
  instances.push(instance);
  return { instance, seed, dataDir };
}

async function setFeatures(instance: IsolatedInstance, workspaceId: string, features: FeatureKey[]) {
  const current = WorkspaceResponse.parse((await call(instance, 'GET', `/api/w/${workspaceId}/settings`)).body).workspace.settings;
  const res = await call(instance, 'PATCH', `/api/w/${workspaceId}/settings`, { expectedVersion: current?.version, features });
  expect(res.status).toBe(200);
  return WorkspaceResponse.parse(res.body).workspace.settings;
}

const itemsPath = (workspaceId: string, feature: FeatureKey) => `/api/w/${workspaceId}/test/features/${feature}/items`;

/** The workspace database without its settings row: the rows a toggle must not touch. */
function contentDump(dataDir: string, dir: string) {
  const dump = dumpDatabaseFile(path.join(dataDir, dir, 'data.db'));
  const { workspace_settings: _settings, ...tables } = dump.tables;
  return { schema: dump.schema, tables };
}

describe('feature toggles (spec § 12.5 "Feature toggles")', () => {
  it('for each optional feature: disabled, every route of it answers feature-disabled; enabled, it answers', async () => {
    const { instance, seed } = await setup();
    const w = seed.workspaces[0];
    if (!w) throw new Error('seed');
    await setFeatures(instance, w.id, []);
    for (const feature of FEATURE_KEYS) {
      for (const method of ['GET', 'POST'] as const) {
        const res = await call<ApiErrorBody>(instance, method, itemsPath(w.id, feature), method === 'POST' ? { kind: 'project' } : undefined);
        expect([feature, method, res.status, res.body.error, res.body.feature]).toEqual([feature, method, 403, 'feature-disabled', feature]);
      }
    }
    await setFeatures(instance, w.id, [...FEATURE_KEYS]);
    for (const feature of FEATURE_KEYS) expect([feature, (await call(instance, 'GET', itemsPath(w.id, feature))).status]).toEqual([feature, 200]);
  });

  it('a toggle applies to its own workspace only, and to its own feature only', async () => {
    const { instance, seed } = await setup();
    const [a, b] = seed.workspaces;
    if (!a || !b) throw new Error('seed');
    await setFeatures(instance, a.id, ['ideas']);
    await setFeatures(instance, b.id, ['time-journal']);
    expect((await call(instance, 'GET', itemsPath(a.id, 'ideas'))).status).toBe(200);
    expect((await call(instance, 'GET', itemsPath(a.id, 'time-journal'))).status).toBe(403);
    expect((await call(instance, 'GET', itemsPath(b.id, 'ideas'))).status).toBe(403);
    expect((await call(instance, 'GET', itemsPath(b.id, 'time-journal'))).status).toBe(200);
    // Core routes do not depend on any feature.
    expect((await call(instance, 'POST', `/api/w/${b.id}/test/containers`, { kind: 'area' })).status).toBe(201);
  });

  it('C4: disabling a feature removes its routes and keeps its rows; enabling it brings them back unchanged', async () => {
    const { instance, seed, dataDir } = await setup();
    const w = seed.workspaces[0];
    if (!w) throw new Error('seed');
    await setFeatures(instance, w.id, ['ideas', 'sites']);
    for (const kind of ['project', 'area', 'project']) {
      expect((await call(instance, 'POST', itemsPath(w.id, 'ideas'), { kind })).status).toBe(201);
    }
    const before = await call<{ rows: unknown[] }>(instance, 'GET', itemsPath(w.id, 'ideas'));
    expect(before.body.rows.length).toBeGreaterThanOrEqual(3);
    const dumpBefore = contentDump(dataDir, w.dir);

    await setFeatures(instance, w.id, ['sites']);
    const off = await call<ApiErrorBody>(instance, 'GET', itemsPath(w.id, 'ideas'));
    expect([off.status, off.body.error]).toEqual([403, 'feature-disabled']);
    expect((await call(instance, 'POST', itemsPath(w.id, 'ideas'), { kind: 'area' })).status).toBe(403);
    expect((await call(instance, 'GET', itemsPath(w.id, 'sites'))).status).toBe(200);
    expect(contentDump(dataDir, w.dir)).toEqual(dumpBefore);

    await setFeatures(instance, w.id, ['ideas', 'sites']);
    const after = await call<{ rows: unknown[] }>(instance, 'GET', itemsPath(w.id, 'ideas'));
    expect(after.status).toBe(200);
    expect(after.body).toEqual(before.body);
    expect(contentDump(dataDir, w.dir)).toEqual(dumpBefore);
  });

  it('only the owner switches features: an editor and a viewer are refused', async () => {
    const { instance, seed, dataDir } = await setup();
    const [owner, second] = seed.users;
    const other = seed.workspaces[1];
    if (!owner || !second || !other) throw new Error('seed');
    await instance.stop();
    instances.splice(0);
    const db = new Database(path.join(dataDir, 'instance.db'));
    db.prepare('UPDATE instance_settings SET local_user_id = ?').run(second.id);
    db.close();
    const asViewer = await startIsolatedInstance({ dataDir, env: { VALMU_TEST_ROUTES: '1' } });
    instances.push(asViewer);
    const res = await call<ApiErrorBody>(asViewer, 'PATCH', `/api/w/${other.id}/settings`, { expectedVersion: 1, features: [] });
    expect([res.status, res.body.error]).toEqual([403, 'forbidden-role']);
    await asViewer.stop();
    instances.splice(0);
    const promote = new Database(path.join(dataDir, 'instance.db'));
    promote.prepare("UPDATE membership SET role = 'editor' WHERE user_id = ?").run(second.id);
    promote.close();
    const asEditor = await startIsolatedInstance({ dataDir, env: { VALMU_TEST_ROUTES: '1' } });
    instances.push(asEditor);
    const again = await call<ApiErrorBody>(asEditor, 'PATCH', `/api/w/${other.id}/settings`, { expectedVersion: 1, features: [] });
    expect([again.status, again.body.error]).toEqual([403, 'forbidden-role']);
    // The editor writes rows, though.
    expect((await call(asEditor, 'POST', `/api/w/${other.id}/test/containers`, { kind: 'project' })).status).toBe(201);
  });
});
