// Standalone and linked notes and meetings, the note ↔ meeting switch and "turn into project" (task
// T-020; spec UC31, UC30). Workspace-scoped routes (`/api/w/:workspaceId/…`, T-007); notes are core,
// meetings the optional feature `meetings`: while it is off, meetings are not listed and a switch to or
// from a meeting is refused (403 `feature-disabled`). Every write goes through the write path (T-006).
// The contract is packages/schema/src/standalone-api.ts.
import {
  calendarDateIn,
  type EntriesResponse,
  TurnIntoProjectRequest,
  type TurnIntoProjectResponse,
  TypeSwitchRequest,
  type TypeSwitchResponse,
} from '@valmu/schema';
import type { Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import { containerEntity, getEntity } from '../entities/index.ts';
import { meetingsEnabled, requireMeetingsFeature } from '../meetings/rules.ts';
import { WORKSPACE_ROUTE_PREFIX, writeContext } from '../workspaces/routing.ts';
import { readSettings } from '../workspaces/settings.ts';
import { turnIntoProject } from './convert.ts';
import { listEntries } from './rules.ts';
import { switchType } from './switch.ts';

const P = WORKSPACE_ROUTE_PREFIX;

export function registerStandaloneRoutes(app: Hono): void {
  app.get(`${P}/entries`, (c) => {
    const db = c.get('workspace').db;
    const containerId = c.req.query('containerId') ?? null;
    if (containerId !== null && !getEntity(db, containerEntity, containerId)) throw new ApiError('not-found', 'no such project, area or Inbox in this workspace');
    const body: EntriesResponse = { entries: listEntries(db, containerId, meetingsEnabled(db)) };
    return c.json(body);
  });

  app.post(`${P}/type-switch`, async (c) => {
    const { entity, id, expectedVersion } = await parseBody(c, TypeSwitchRequest);
    const db = c.get('workspace').db;
    // Both directions make or show a meeting.
    requireMeetingsFeature(db);
    const { clock } = c.get('writeDeps');
    const today = calendarDateIn(clock.now(), readSettings(db).timeZone);
    const result = switchType(writeContext(c), entity, id, expectedVersion, today);
    // The half made by the first switch is not part of the action's undo: an undo hides it again
    // (its first update), it does not move it to the trash.
    const prepared = result.preparedCreate;
    if (prepared) {
      c.set(
        'committedWrites',
        c.get('committedWrites').filter((e) => !(e.action === 'create' && e.entity === prepared.entity && e.entityId === prepared.id)),
      );
    }
    const body: TypeSwitchResponse = { entity: result.entity, id: result.id, version: result.version };
    return c.json(body);
  });

  app.post(`${P}/turn-into-project`, async (c) => {
    const { entity, id, expectedVersion } = await parseBody(c, TurnIntoProjectRequest);
    const db = c.get('workspace').db;
    if (entity === 'meeting') requireMeetingsFeature(db);
    const body: TurnIntoProjectResponse = turnIntoProject(writeContext(c), entity, id, expectedVersion);
    return c.json(body, 201);
  });
}
