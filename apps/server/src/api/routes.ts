// The routes of the local user, the workspaces and the feature list (task T-007, spec § 3.1,
// UC19). The contract (request and response schemas, error codes) is in
// packages/schema/src/workspace-api.ts; the task file docs/tasks/T-007.md describes it.
import {
  CreateWorkspaceRequest,
  type FeatureRowsResponse,
  type FeaturesResponse,
  type MeResponse,
  OPTIONAL_FEATURES,
  presetFeatures,
  RegisterWorkspaceRequest,
  ReorderWorkspacesRequest,
  UpdateUserSettingsRequest,
  UpdateWorkspaceRequest,
  type UserSettings,
  type WorkspaceListResponse,
  type WorkspaceResponse,
} from '@valmu/schema';
import type { Hono } from 'hono';
import type { Clock } from '../clock.ts';
import type { Db } from '../db/sqlite.ts';
import type { ChangeBus } from '../events.ts';
import { countFeatureRows } from '../workspaces/feature-rows.ts';
import { requireRole, WORKSPACE_ROUTE_PREFIX, workspaceMiddleware } from '../workspaces/routing.ts';
import type { WorkspaceService } from '../workspaces/service.ts';
import { localUserAuth, type AuthUser } from './auth.ts';
import { ApiError, parseBody } from './errors.ts';
import { findCustomTheme, listCustomThemes, registerThemeRoutes } from './themes.ts';

export interface ApiDeps {
  /** The local user every request acts as (`VALMU_AUTH=none`). */
  localUser: AuthUser;
  workspaces: WorkspaceService;
  clock: Clock;
  bus: ChangeBus;
  /**
   * T-039: the restore on the first-start screen. While it restores, the first start is not over
   * (`firstStart` stays true), and no workspace may be created or registered.
   */
  firstStartRestore?: { active(): boolean; assertNoRun(): void; workspaceAdded(): void };
}

/** Bus entity of workspace-level changes (create, settings, order); `ids` holds workspace IDs. */
export const WORKSPACE_ENTITY = 'workspace';

function readUserSettings(db: Db, userId: string): UserSettings {
  const row = db.prepare('SELECT language, theme, custom_theme_id, key_bindings_json FROM user_setting WHERE user_id = ?').get(userId) as
    | { language: 'fi' | 'en' | null; theme: UserSettings['theme']; custom_theme_id: string | null; key_bindings_json: string }
    | undefined;
  const customThemes = listCustomThemes(db, userId);
  if (!row) return { language: null, theme: 'system', customThemeId: null, customThemes, keyBindings: {} };
  return {
    language: row.language,
    theme: row.theme,
    customThemeId: row.custom_theme_id,
    customThemes,
    keyBindings: JSON.parse(row.key_bindings_json) as Record<string, string>,
  };
}

/** The authentication middleware on every `/api` route. Registered right after the security checks. */
export function registerAuth(app: Hono, deps: ApiDeps): void {
  app.use('/api/*', localUserAuth(deps.localUser));
}

/** The instance-level and workspace-level routes, and the workspace routing for feature routes. */
export function registerApiRoutes(app: Hono, deps: ApiDeps): void {
  const { workspaces, bus, clock, firstStartRestore } = deps;

  // --- the user -------------------------------------------------------------------------------
  app.get('/api/me', (c) => {
    const body: MeResponse = { user: c.get('user'), auth: 'none', firstStart: workspaces.isFirstStart() || (firstStartRestore?.active() ?? false) };
    return c.json(body);
  });

  app.get('/api/me/settings', (c) => c.json(readUserSettings(workspaces.instanceDb, c.get('user').id)));

  app.patch('/api/me/settings', async (c) => {
    const patch = await parseBody(c, UpdateUserSettingsRequest);
    workspaces.assertInstanceWritable();
    const userId = c.get('user').id;
    const db = workspaces.instanceDb;
    const next = { ...readUserSettings(db, userId), ...patch } as UserSettings;
    if (patch.customThemeId) {
      const chosen = findCustomTheme(db, userId, patch.customThemeId);
      if (!chosen) throw new ApiError('not-found', 'no such theme of this user');
      next.theme = chosen.base;
    } else if (patch.theme !== undefined) {
      next.customThemeId = null;
    }
    db.prepare(
      `INSERT INTO user_setting (user_id, language, theme, custom_theme_id, key_bindings_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET language = excluded.language, theme = excluded.theme, custom_theme_id = excluded.custom_theme_id,
         key_bindings_json = excluded.key_bindings_json, updated_at = excluded.updated_at`,
    ).run(userId, next.language, next.theme, next.customThemeId, JSON.stringify(next.keyBindings), clock.now().toISOString());
    bus.publish({ entity: 'user-setting', ids: [userId], op: 'update' });
    return c.json(readUserSettings(db, userId));
  });

  registerThemeRoutes(app, deps);

  // --- features -------------------------------------------------------------------------------
  app.get('/api/features', (c) => {
    const body: FeaturesResponse = {
      features: OPTIONAL_FEATURES.map((f) => ({ key: f.key, defaultOn: f.defaultOn })),
      presets: { minimal: presetFeatures('minimal'), everything: presetFeatures('everything') },
    };
    return c.json(body);
  });

  // --- workspaces (instance level) ------------------------------------------------------------
  app.get('/api/workspaces', (c) => {
    const body: WorkspaceListResponse = { workspaces: workspaces.list(c.get('user').id) };
    return c.json(body);
  });

  app.post('/api/workspaces', async (c) => {
    const request = await parseBody(c, CreateWorkspaceRequest);
    firstStartRestore?.assertNoRun();
    const workspace = workspaces.create(c.get('user').id, request);
    firstStartRestore?.workspaceAdded();
    bus.publish({ entity: WORKSPACE_ENTITY, ids: [workspace.id], op: 'create' });
    const body: WorkspaceResponse = { workspace };
    return c.json(body, 201);
  });

  app.post('/api/workspaces/register', async (c) => {
    const { dir } = await parseBody(c, RegisterWorkspaceRequest);
    firstStartRestore?.assertNoRun();
    const workspace = workspaces.register(c.get('user'), dir);
    firstStartRestore?.workspaceAdded();
    bus.publish({ entity: WORKSPACE_ENTITY, ids: [workspace.id], op: 'create' });
    const body: WorkspaceResponse = { workspace };
    return c.json(body, 201);
  });

  app.put('/api/workspaces/order', async (c) => {
    const { ids } = await parseBody(c, ReorderWorkspacesRequest);
    const result = workspaces.reorder(c.get('user').id, ids);
    if (result.changed.length > 0) bus.publish({ entity: WORKSPACE_ENTITY, ids: result.changed, op: 'update' });
    const body: WorkspaceListResponse = { workspaces: result.workspaces };
    return c.json(body);
  });

  // --- one workspace: routing, then its settings ---------------------------------------------
  app.use(`${WORKSPACE_ROUTE_PREFIX}/*`, workspaceMiddleware(workspaces, { clock, bus }));

  app.get(`${WORKSPACE_ROUTE_PREFIX}/settings`, (c) => {
    const w = c.get('workspace');
    const body: WorkspaceResponse = { workspace: workspaces.get(c.get('user').id, w.id) };
    return c.json(body);
  });

  // T-033: the rows of each optional feature, for the "switch off" confirmation. Any member.
  app.get(`${WORKSPACE_ROUTE_PREFIX}/feature-rows`, (c) => {
    const w = c.get('workspace');
    const body: FeatureRowsResponse = { rows: countFeatureRows(w.db, w.id) };
    return c.json(body);
  });

  app.patch(`${WORKSPACE_ROUTE_PREFIX}/settings`, requireRole('owner'), async (c) => {
    const { expectedVersion, ...patch } = await parseBody(c, UpdateWorkspaceRequest);
    const w = c.get('workspace');
    const result = workspaces.update(c.get('user').id, w, patch, expectedVersion);
    if (result.changed) bus.publish({ entity: WORKSPACE_ENTITY, ids: [w.id], op: 'update' });
    const body: WorkspaceResponse = { workspace: result.workspace };
    return c.json(body);
  });
}
