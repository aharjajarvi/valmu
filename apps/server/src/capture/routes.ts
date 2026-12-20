// Quick capture and the palette's task search (task T-012; spec UC1, UC32, § 6 "Capture line",
// "Command palette"). Capture is core (spec § 3.1 "Always on (core)": "quick capture"), so no route
// here is behind a feature toggle; the `+site` token follows the feature `sites` inside the parser.
//
// `POST capture` parses every line with the SAME parser as the client's chips (`parseCapture` and
// `resolveCapture` of @valmu/schema, T-012 trap T2), at the instant the client gives and in the
// workspace time zone, against this database's live projects, areas, people and organizations, and
// its live sites that are not archived while the feature `sites` is on (T-012 O7, T-013), and its
// live tags (`%tag`, T-019). It
// creates nothing when a line is unresolved (409 `capture-unresolved`, spec UC32 "does not guess")
// or when a line's result differs from the chips the user saw (409 `capture-changed`, C3). The
// tasks are created through the write path in one batch, in the order of the lines.
import {
  type CaptureData,
  type CaptureFields,
  CaptureRequest,
  type CaptureRefusal,
  type CaptureResponse,
  FIND_TASKS_LIMIT,
  type FindTasksResponse,
  parseCapture,
  resolveCapture,
  sameCaptureFields,
} from '@valmu/schema';
import type { Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import { createEntity, getEntity, taskEntity, writeBatch } from '../entities/index.ts';
import { mePersonId, requireLivePerson, waitingAfter } from '../people/waiting.ts';
import { captureSites } from '../sites/rules.ts';
import { addTag, captureTags } from '../tags/rules.ts';
import { liveSiblings, placeAt, requireTargetContainer, toTask } from '../tasks/routes.ts';
import { WORKSPACE_ROUTE_PREFIX, writeContext } from '../workspaces/routing.ts';
import { readSettings } from '../workspaces/settings.ts';

const P = WORKSPACE_ROUTE_PREFIX;

/** The live projects, areas, people and organizations a capture resolves against. */
export function captureData(db: Db): CaptureData {
  const inboxId = db.prepare("SELECT id FROM container WHERE kind = 'inbox' AND deleted_at IS NULL").pluck().get() as string | undefined;
  if (!inboxId) throw new ApiError('internal', 'the workspace has no Inbox');
  // T-013: the default site of a project (an area's is kept hidden and does not apply).
  const containers = db
    .prepare(
      "SELECT id, kind, name, capture_code AS captureCode, CASE WHEN kind = 'project' THEN site_id END AS siteId FROM container WHERE kind IN ('project', 'area') AND deleted_at IS NULL ORDER BY rank, id",
    )
    .all() as CaptureData['containers'];
  const people = db.prepare('SELECT id, name FROM person WHERE deleted_at IS NULL ORDER BY name, id').all() as CaptureData['people'];
  const organizations = db.prepare('SELECT id, name FROM organization WHERE deleted_at IS NULL ORDER BY name, id').all() as CaptureData['organizations'];
  // T-012 O7: the live sites that are not archived, while the feature `sites` is on.
  // T-019: the live tags `%` resolves against.
  return { inboxId, containers, people, organizations, sites: captureSites(db), tags: captureTags(db) };
}

export function registerCaptureRoutes(app: Hono): void {
  app.post(`${P}/capture`, async (c) => {
    const request = await parseBody(c, CaptureRequest);
    const db = c.get('workspace').db;
    const settings = readSettings(db);
    const data = captureData(db);
    const now = new Date(request.now);
    const results = request.lines.map((line) => {
      const parsed = parseCapture(line.text, { now, timeZone: settings.timeZone, sites: settings.features.includes('sites') });
      const resolved = resolveCapture(parsed, data, { defaultContainerId: request.defaultContainerId, defaultSiteId: request.defaultSiteId ?? null }, line.choices ?? {});
      return { resolved, changed: !sameCaptureFields(resolved.fields, line.expect as CaptureFields) };
    });
    const refusal: CaptureRefusal = {
      lines: results.map((r) => ({ fields: r.resolved.fields, problems: r.resolved.problems, changed: r.changed })),
    };
    if (results.some((r) => r.resolved.problems.length > 0)) {
      throw new ApiError('capture-unresolved', 'a line has an ambiguous or duplicate token, or no title; nothing was created', { current: refusal });
    }
    if (results.some((r) => r.changed)) {
      throw new ApiError('capture-changed', 'the data changed since the chips were shown; nothing was created', { current: refusal });
    }

    const ctx = writeContext(c);
    const me = mePersonId(db, ctx.userId);
    const ids = writeBatch(ctx, () =>
      results.map(({ resolved: { fields } }) => {
        const containerId = requireTargetContainer(db, fields.containerId);
        const waiting = waitingAfter(ctx, null, undefined, fields.waitingOn ?? undefined);
        const siblings = liveSiblings(db, containerId, null);
        const id = createEntity(ctx, taskEntity, {
          containerId,
          parentTaskId: null,
          rank: placeAt(ctx, siblings, siblings.length),
          title: fields.title,
          bodyMd: null,
          status: waiting.status,
          priority: fields.priority,
          dueDate: fields.dueDate,
          startDate: null,
          doneAt: null,
          sourceRef: null,
          ownerPersonId: fields.owner === null ? me : requireLivePerson(db, fields.owner),
          waitingPersonId: waiting.waitingPersonId,
          waitingOrganizationId: waiting.waitingOrganizationId,
          waitingSince: waiting.waitingSince,
          // T-013: the `+` token's site, or the default site of the project; the resolution checked that it can be picked.
          siteId: fields.siteId ?? null,
          needsPresence: 0,
        }).row.id;
        // T-019: the tags of the `%` tokens; the resolution checked that each is a live tag.
        for (const tagId of fields.tagIds ?? []) addTag(ctx, tagId, 'task', id);
        return id;
      }),
    );
    const body: CaptureResponse = {
      tasks: ids.flatMap((id) => {
        const row = getEntity(db, taskEntity, id);
        return row ? [toTask(row)] : [];
      }),
    };
    return c.json(body, 201);
  });

  app.get(`${P}/find-tasks`, (c) => {
    const db = c.get('workspace').db;
    const q = (c.req.query('q') ?? '').trim().toLowerCase();
    if (q === '') throw new ApiError('invalid-input', 'give the q query parameter');
    // Titles only, no index (full-text search is T-028); a workspace has some 10 000 tasks at most.
    const rows = db.prepare('SELECT id, title, updated_at AS updatedAt FROM task WHERE deleted_at IS NULL').all() as { id: string; title: string; updatedAt: string }[];
    const found = rows
      .map((r) => ({ ...r, at: r.title.toLowerCase().indexOf(q) }))
      .filter((r) => r.at >= 0)
      .sort((a, b) => Number(a.at !== 0) - Number(b.at !== 0) || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
      .slice(0, FIND_TASKS_LIMIT);
    const body: FindTasksResponse = {
      tasks: found.flatMap((r) => {
        const row = getEntity(db, taskEntity, r.id);
        return row ? [toTask(row)] : [];
      }),
    };
    return c.json(body);
  });
}
