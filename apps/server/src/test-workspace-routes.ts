// Development-only workspace routes for the tests of task T-007. Registered only when
// `VALMU_TEST_ROUTES=1`, which a production build refuses (config.ts). They stand in for feature
// routes until the feature tasks add real ones, and use only the product schema:
//
// - `/api/w/:workspaceId/test/containers…`: writes `container` rows through the write path with
//   the request's `WriteContext`, so the tests see the membership check, the role check, the
//   `WriteError` mapping (409 on a stale version) and the change events of a real write.
// - `/api/w/:workspaceId/test/features/<feature>/items`: one route pair per optional feature,
//   registered with `featureRoutes` exactly as a feature task registers its routes, so the tests
//   can switch every feature off and on. The rows made there are counted as the feature's rows
//   by `GET /api/w/:workspaceId/feature-rows` (task T-033).
import { CONTAINER_KINDS } from '@valmu/schema/tables';
import { FEATURE_KEYS, type FeatureKey } from '@valmu/schema';
import type { Context, Hono } from 'hono';
import { ApiError } from './api/errors.ts';
import { containerEntity, createEntity, getEntity, updateEntity } from './entities/index.ts';
import { registerFeatureRowCounter } from './workspaces/feature-rows.ts';
import { featureRoutes } from './workspaces/features.ts';
import { WORKSPACE_ROUTE_PREFIX, writeContext } from './workspaces/routing.ts';

export const TEST_WORKSPACE_PREFIX = `${WORKSPACE_ROUTE_PREFIX}/test`;

type Kind = (typeof CONTAINER_KINDS)[number];

async function readKind(c: Context): Promise<{ kind: Kind; expectedVersion?: number }> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new ApiError('invalid-input', 'the request body is not valid JSON');
  }
  const b = (typeof body === 'object' && body !== null ? body : {}) as { kind?: unknown; expectedVersion?: unknown };
  if (!(CONTAINER_KINDS as readonly unknown[]).includes(b.kind) || b.kind === 'inbox') throw new ApiError('invalid-input', 'kind must be project or area');
  const out: { kind: Kind; expectedVersion?: number } = { kind: b.kind as Kind };
  if (typeof b.expectedVersion === 'number') out.expectedVersion = b.expectedVersion;
  return out;
}

function listContainers(c: Context) {
  return c.get('workspace').db.prepare('SELECT id, kind, version, created_by AS createdBy FROM container ORDER BY id').all();
}

export function registerTestWorkspaceRoutes(app: Hono): void {
  app.post(`${TEST_WORKSPACE_PREFIX}/containers`, async (c) => {
    const { kind } = await readKind(c);
    const { row } = createEntity(writeContext(c), containerEntity, { kind });
    return c.json({ row }, 201);
  });

  app.get(`${TEST_WORKSPACE_PREFIX}/containers/:id`, (c) => {
    const row = getEntity(c.get('workspace').db, containerEntity, c.req.param('id'));
    if (!row) throw new ApiError('not-found', 'no such container in this workspace');
    return c.json({ row });
  });

  app.patch(`${TEST_WORKSPACE_PREFIX}/containers/:id`, async (c) => {
    const { kind, expectedVersion } = await readKind(c);
    if (expectedVersion === undefined) throw new ApiError('invalid-input', 'expectedVersion is required');
    const { row } = updateEntity(writeContext(c), containerEntity, c.req.param('id'), { kind }, { expectedVersion, merge: false });
    return c.json({ row });
  });

  for (const feature of FEATURE_KEYS) {
    featureRoutes(
      app,
      feature as FeatureKey,
      (r) => {
        r.get('/items', (c) => c.json({ feature, rows: listContainers(c) }));
        r.post('/items', async (c) => {
          const { kind } = await readKind(c);
          const { row } = createEntity(writeContext(c), containerEntity, { kind });
          remember(c.get('workspace').id, feature, row.id);
          return c.json({ feature, row }, 201);
        });
      },
      `${TEST_WORKSPACE_PREFIX}/features/${feature}`,
    );
    // T-033: the rows made through a feature's test route count as that feature's rows, the way a
    // feature task registers the count of its own tables.
    registerFeatureRowCounter(feature, 'test-items', (db, workspaceId) => {
      const ids = [...(madeByFeature.get(`${workspaceId}\u0000${feature}`) ?? [])];
      if (ids.length === 0) return 0;
      return db
        .prepare(`SELECT count(*) FROM container WHERE deleted_at IS NULL AND id IN (${ids.map(() => '?').join(', ')})`)
        .pluck()
        .get(...ids) as number;
    });
  }
}

/**
 * IDs of the `container` rows made through each feature's test route, by workspace and feature.
 * In memory: no product table says which feature a test row belongs to, and the counts are needed
 * only while the test server runs.
 */
const madeByFeature = new Map<string, Set<string>>();

function remember(workspaceId: string, feature: string, id: string): void {
  const key = `${workspaceId}\u0000${feature}`;
  const set = madeByFeature.get(key) ?? new Set<string>();
  set.add(id);
  madeByFeature.set(key, set);
}
