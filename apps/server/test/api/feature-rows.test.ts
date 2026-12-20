// T-033 C4 (API part): the row count of each optional feature, for the "switch off" confirmation
// of spec § 3.1. No feature has tables yet, so the development-only feature routes of
// VALMU_TEST_ROUTES=1 stand in: the rows made through `/test/features/<feature>/items` count as
// that feature's rows (apps/server/src/test-workspace-routes.ts), registered with
// `registerFeatureRowCounter` exactly as a feature task registers its own.
import { type ApiErrorBody, FEATURE_KEYS, FeatureRowsResponse, WorkspaceResponse } from '@valmu/schema';
import { isErrorLine, type IsolatedInstance, startIsolatedInstance } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

async function start(workspaces: number): Promise<{ instance: IsolatedInstance; ids: string[] }> {
  const instance = await startIsolatedInstance({ workspaces, env: { VALMU_TEST_ROUTES: '1' } });
  instances.push(instance);
  const list = (await call<{ workspaces: { id: string }[] }>(instance, 'GET', '/api/workspaces')).body.workspaces;
  return { instance, ids: list.map((w) => w.id) };
}

async function rows(instance: IsolatedInstance, workspaceId: string) {
  const res = await call(instance, 'GET', `/api/w/${workspaceId}/feature-rows`);
  expect(res.status).toBe(200);
  return FeatureRowsResponse.parse(res.body).rows;
}

async function enableAll(instance: IsolatedInstance, workspaceId: string): Promise<void> {
  const current = WorkspaceResponse.parse((await call(instance, 'GET', `/api/w/${workspaceId}/settings`)).body).workspace.settings;
  const res = await call(instance, 'PATCH', `/api/w/${workspaceId}/settings`, { expectedVersion: current?.version, features: [...FEATURE_KEYS] });
  expect(res.status).toBe(200);
}

describe('GET /api/w/:workspaceId/feature-rows', () => {
  it('answers 0 for every optional feature of a workspace without feature rows', async () => {
    const { instance, ids } = await start(1);
    const counts = await rows(instance, ids[0] as string);
    expect(Object.keys(counts).sort()).toEqual([...FEATURE_KEYS].sort());
    // T-013: the seed has sites and locations, the first feature with tables: 4 live sites and 4 live locations.
    // T-017: and 2 live series, 3 meetings, 5 live topics (one more is in the trash) and 1 decision.
    // T-023: and 4 live custom fields, 7 live values and 4 live links.
    // T-022: and 2 live recurring templates and 1 live dependency (one more is removed).
    const { sites, meetings, 'custom-fields': customFields, 'recurring-tasks': recurring, 'task-dependencies': dependencies, ...others } = counts;
    expect(sites).toBe(8);
    expect(meetings).toBe(11);
    expect(customFields).toBe(15);
    expect([recurring, dependencies]).toEqual([2, 1]);
    expect(Object.values(others).every((n) => n === 0)).toBe(true);
  });

  it('counts the rows of each feature in its own workspace only, while the feature is on and after it is off', async () => {
    const { instance, ids } = await start(5);
    const [a, b] = ids as [string, string];
    await enableAll(instance, a);
    await enableAll(instance, b);
    for (let i = 0; i < 3; i++) {
      expect((await call(instance, 'POST', `/api/w/${a}/test/features/ideas/items`, { kind: 'project' })).status).toBe(201);
    }
    expect((await call(instance, 'POST', `/api/w/${a}/test/features/time-journal/items`, { kind: 'area' })).status).toBe(201);
    expect((await call(instance, 'POST', `/api/w/${b}/test/features/ideas/items`, { kind: 'project' })).status).toBe(201);

    const inA = await rows(instance, a);
    expect(inA.ideas).toBe(3);
    expect(inA['time-journal']).toBe(1);
    // T-017: no test row of meetings; the 11 seeded meeting rows (see above).
    expect(inA.meetings).toBe(11);
    expect((await rows(instance, b)).ideas).toBe(1);

    // The rows stay when the feature is switched off, and the count still finds them.
    const current = WorkspaceResponse.parse((await call(instance, 'GET', `/api/w/${a}/settings`)).body).workspace.settings;
    const off = await call(instance, 'PATCH', `/api/w/${a}/settings`, { expectedVersion: current?.version, features: ['time-journal'] });
    expect(off.status).toBe(200);
    expect((await rows(instance, a)).ideas).toBe(3);
  });

  it('refuses a workspace the user is not a member of, before any file is read', async () => {
    const { instance } = await start(1);
    const res = await call<ApiErrorBody>(instance, 'GET', '/api/w/01KF0E44M0ZZZZZZZZZZZZZZZZ/feature-rows');
    expect([res.status, res.body.error]).toEqual([403, 'not-a-member']);
  });
});
