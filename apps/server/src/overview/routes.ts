// The routes of the Overview and the attention signals (task T-021; spec UC18, UC30, § 7). Core,
// workspace-scoped (`/api/w/:workspaceId/…`): the workspace middleware has checked the membership.
// The contract is packages/schema/src/overview-api.ts. "Today" is the server clock in the workspace
// time zone.
//
// The thresholds are columns of the workspace settings row (workspace migration 14) with the row's
// optimistic lock, like the backup settings of T-029. The priority-1 limit and the staleness days
// belong to the optional feature `weekly-review` ("Weekly review and limits", spec § 3.1).
import { type AttentionSettingsResponse, UpdateAttentionSettingsRequest } from '@valmu/schema';
import type { Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import { ATTENTION_COLUMNS } from '../db/invariants.ts';
import type { Db } from '../db/sqlite.ts';
import type { ChangeBus } from '../events.ts';
import { requireRole, WORKSPACE_ROUTE_PREFIX } from '../workspaces/routing.ts';
import { enabledFeatures } from '../workspaces/settings.ts';
import { buildAttention, buildOverview, readAttentionSettings, type StoredAttentionSettings } from './build.ts';

const P = WORKSPACE_ROUTE_PREFIX;

type Patch = Omit<UpdateAttentionSettingsRequest, 'expectedVersion'>;

/** Changes the thresholds with the settings row's optimistic lock; a patch that changes nothing writes nothing. */
function updateAttentionSettings(db: Db, patch: Patch, options: { userId: string; now: Date; expectedVersion: number }): { settings: StoredAttentionSettings; changed: boolean } {
  return db
    .transaction(() => {
      const before = readAttentionSettings(db);
      if (before.version !== options.expectedVersion) {
        throw new ApiError('version-conflict', `the workspace settings are at version ${before.version}, the change was based on version ${options.expectedVersion}`, {
          current: before,
        });
      }
      const set = (Object.keys(ATTENTION_COLUMNS) as (keyof typeof ATTENTION_COLUMNS)[]).flatMap((key) => {
        const value = patch[key];
        return value === undefined || value === before[key] ? [] : [[ATTENTION_COLUMNS[key], value] as const];
      });
      if (set.length === 0) return { settings: before, changed: false };
      db.prepare(`UPDATE workspace_settings SET ${set.map(([c]) => `${c} = ?`).join(', ')}, version = version + 1, updated_at = ?, updated_by = ? WHERE id = 1`).run(
        ...set.map(([, v]) => v),
        options.now.toISOString(),
        options.userId,
      );
      return { settings: readAttentionSettings(db), changed: true };
    })
    .immediate();
}

export function registerOverviewRoutes(app: Hono, deps: { bus: ChangeBus }): void {
  app.get(`${P}/overview`, (c) => c.json(buildOverview(c.get('workspace').db, c.get('user').id, c.get('writeDeps').clock.now())));

  app.get(`${P}/attention`, (c) => c.json(buildAttention(c.get('workspace').db, c.get('user').id, c.get('writeDeps').clock.now())));

  app.get(`${P}/attention-settings`, (c) => {
    const body: AttentionSettingsResponse = { settings: readAttentionSettings(c.get('workspace').db) };
    return c.json(body);
  });

  app.patch(`${P}/attention-settings`, requireRole('owner'), async (c) => {
    const { expectedVersion, ...patch } = await parseBody(c, UpdateAttentionSettingsRequest);
    const w = c.get('workspace');
    if ((patch.priorityOneLimit !== undefined || patch.staleDays !== undefined) && !enabledFeatures(w.db).includes('weekly-review')) {
      throw new ApiError('feature-disabled', 'the priority-1 limit and the staleness days belong to the feature weekly-review, which is disabled in this workspace', {
        feature: 'weekly-review',
      });
    }
    const result = updateAttentionSettings(w.db, patch, { userId: c.get('user').id, now: c.get('writeDeps').clock.now(), expectedVersion });
    if (result.changed) deps.bus.publish({ entity: 'workspace', ids: [w.id], op: 'update' });
    const body: AttentionSettingsResponse = { settings: result.settings };
    return c.json(body);
  });
}
