// Recurring task templates (task T-022; spec UC11, § 5 `RecurringTemplate`, § 7 "Recurrence"). The
// optional feature `recurring-tasks`: every route is registered with `featureRoutes`, so it answers
// 403 `feature-disabled` while the feature is off, and switching it off keeps every row. Every write
// goes through the write path with the request's `writeContext` (audit row, version check, change
// event `recurring_template`); after a write that sets the rule, the generator creates the template's
// occurrences due within its lead days at once, in a batch of its own. The contract and the list of
// routes are in packages/schema/src/recurring-api.ts; the rules are core/recurrence.ts.
import {
  type CalendarDate,
  CreateRecurringTemplateRequest,
  DEFAULT_LEAD_DAYS,
  DeleteRecurringTemplateRequest,
  parseRrule,
  type RecurringTemplate,
  type RecurringTemplateResponse,
  type RecurringTemplatesResponse,
  type TaskListResponse,
  UpdateRecurringTemplateRequest,
} from '@valmu/schema';
import type { Context, Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import { containerEntity, createEntity, getEntity, noteEntity, recurringTemplateEntity, taskEntity, updateEntity, writeBatch } from '../entities/index.ts';
import { storedMarkdown } from '../notes/links.ts';
import { mePersonId, requireLivePerson } from '../people/waiting.ts';
import { toTask } from '../tasks/routes.ts';
import { trashItem } from '../trash/trash.ts';
import { registerFeatureRowCounter } from '../workspaces/feature-rows.ts';
import { featureRoutes } from '../workspaces/features.ts';
import { writeContext } from '../workspaces/routing.ts';
import { generateFromFor, generateOccurrences, type TemplateRow, workspaceDate } from './generator.ts';

export function toTemplate(row: TemplateRow): RecurringTemplate {
  return {
    id: row.id,
    containerId: row.containerId,
    title: row.title,
    bodyMd: row.bodyMd ?? null,
    rrule: row.rrule,
    startsOn: row.startsOn,
    skipHolidays: row.skipHolidays === 1,
    timeOfDay: row.timeOfDay ?? null,
    leadDays: row.leadDays,
    generateFrom: row.generateFrom,
    ownerPersonId: row.ownerPersonId ?? null,
    instructionNoteId: row.instructionNoteId ?? null,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt ?? null,
  };
}

function requireTemplate(db: Db, id: string): TemplateRow {
  const row = getEntity(db, recurringTemplateEntity, id);
  if (!row) throw new ApiError('not-found', 'no such recurring template in this workspace');
  return row;
}

/** A live project or area: a template's place (UC11 "Template editor on areas and projects"). */
function requireTemplateContainer(db: Db, id: string): string {
  const row = getEntity(db, containerEntity, id);
  if (!row) throw new ApiError('not-found', 'no such project or area in this workspace');
  if (row.deletedAt !== null) throw new ApiError('deleted', 'the project or area is in the trash');
  if (row.kind === 'inbox') throw new ApiError('template-container', 'a recurring template belongs to a project or an area, not the Inbox');
  return row.id;
}

function requireLiveNote(db: Db, id: string): string {
  const row = getEntity(db, noteEntity, id);
  if (!row) throw new ApiError('not-found', 'no such note in this workspace');
  if (row.deletedAt !== null) throw new ApiError('deleted', 'the note is in the trash');
  return row.id;
}

/** A rule the generator can expand: the schema checks the subset, this names the reason. */
function checkRule(rrule: string | undefined): void {
  if (rrule === undefined) return;
  const parsed = parseRrule(rrule);
  if (!parsed.ok) throw new ApiError('recurrence-rule-invalid', parsed.error);
}

function bodyToStore(db: Db, value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  return storedMarkdown(db, value);
}

/** The object without its undefined values: an absent field of a patch is "unchanged". */
function withoutUndefined<T extends object>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

function answer(c: Context, row: TemplateRow, created: number, status: 200 | 201 = 200) {
  const body: RecurringTemplateResponse = { template: toTemplate(row), created };
  return c.json(body, status);
}

/** Runs the generator for one template right after a write; returns how many tasks it created. */
function generateNow(c: Context, templateId: string): number {
  const ctx = writeContext(c);
  const run = generateOccurrences(ctx.db, ctx.clock, { templateId, ...(ctx.onCommitted ? { onCommitted: ctx.onCommitted } : {}) });
  return run.created[templateId] ?? 0;
}

export function registerRecurringRoutes(app: Hono): void {
  // The "switch off" question of spec § 3.1 counts the live templates (T-033).
  registerFeatureRowCounter('recurring-tasks', 'recurring_template', (db) => db.prepare('SELECT count(*) FROM recurring_template WHERE deleted_at IS NULL').pluck().get() as number);

  featureRoutes(app, 'recurring-tasks', (r) => {
    r.get('/templates', (c) => {
      const db = c.get('workspace').db;
      const containerId = c.req.query('containerId');
      const ids = db
        .prepare(
          `SELECT r.id FROM recurring_template r JOIN container c ON c.id = r.container_id
           WHERE r.deleted_at IS NULL AND c.deleted_at IS NULL ${containerId ? 'AND r.container_id = ?' : ''} ORDER BY r.title COLLATE NOCASE, r.id`,
        )
        .pluck()
        .all(...(containerId ? [containerId] : [])) as string[];
      const body: RecurringTemplatesResponse = { templates: ids.flatMap((id) => getEntity(db, recurringTemplateEntity, id) ?? []).map(toTemplate) };
      return c.json(body);
    });

    r.get('/templates/:templateId', (c) => answer(c, requireTemplate(c.get('workspace').db, c.req.param('templateId')), 0));

    r.get('/templates/:templateId/occurrences', (c) => {
      const db = c.get('workspace').db;
      const template = requireTemplate(db, c.req.param('templateId'));
      const ids = db.prepare('SELECT id FROM task WHERE recurring_template_id = ? AND deleted_at IS NULL ORDER BY occurrence_date, id').pluck().all(template.id) as string[];
      const body: TaskListResponse = { tasks: ids.flatMap((id) => getEntity(db, taskEntity, id) ?? []).map(toTask) };
      return c.json(body);
    });

    r.post('/templates', async (c) => {
      const request = await parseBody(c, CreateRecurringTemplateRequest);
      const db = c.get('workspace').db;
      checkRule(request.rrule);
      const containerId = requireTemplateContainer(db, request.containerId);
      const ctx = writeContext(c);
      const owner = request.ownerPersonId === undefined ? mePersonId(db, ctx.userId) : request.ownerPersonId === null ? null : requireLivePerson(db, request.ownerPersonId);
      const note = request.instructionNoteId ? requireLiveNote(db, request.instructionNoteId) : null;
      const today = workspaceDate(db, ctx.clock);
      const startsOn = (request.startsOn ?? today) as CalendarDate;
      const row = writeBatch(
        ctx,
        () =>
          createEntity(ctx, recurringTemplateEntity, {
            containerId,
            title: request.title,
            bodyMd: bodyToStore(db, request.bodyMd) ?? null,
            rrule: request.rrule,
            startsOn,
            skipHolidays: request.skipHolidays ? 1 : 0,
            timeOfDay: request.timeOfDay ?? null,
            leadDays: request.leadDays ?? DEFAULT_LEAD_DAYS,
            generateFrom: generateFromFor(startsOn, today),
            ownerPersonId: owner,
            instructionNoteId: note,
          }).row,
      );
      const created = generateNow(c, row.id);
      return answer(c, row, created, 201);
    });

    r.patch('/templates/:templateId', async (c) => {
      const { expectedVersion, ...patch } = await parseBody(c, UpdateRecurringTemplateRequest);
      const db = c.get('workspace').db;
      const row = requireTemplate(db, c.req.param('templateId'));
      if (row.deletedAt !== null) throw new ApiError('deleted', 'the recurring template is in the trash; restore it first');
      checkRule(patch.rrule);
      const ctx = writeContext(c);
      const owner = patch.ownerPersonId === undefined ? undefined : patch.ownerPersonId === null ? null : requireLivePerson(db, patch.ownerPersonId);
      const note = patch.instructionNoteId === undefined ? undefined : patch.instructionNoteId === null ? null : requireLiveNote(db, patch.instructionNoteId);
      const skipHolidays = patch.skipHolidays === undefined ? undefined : patch.skipHolidays ? 1 : 0;
      // A changed rule counts from today on: no occurrence in the past is created for it.
      const ruleChanged =
        (patch.rrule !== undefined && patch.rrule !== row.rrule) ||
        (patch.startsOn !== undefined && patch.startsOn !== row.startsOn) ||
        (skipHolidays !== undefined && skipHolidays !== row.skipHolidays);
      const startsOn = (patch.startsOn ?? row.startsOn) as CalendarDate;
      const updated = writeBatch(
        ctx,
        () =>
          updateEntity(
            ctx,
            recurringTemplateEntity,
            row.id,
            withoutUndefined({
              title: patch.title,
              bodyMd: bodyToStore(db, patch.bodyMd),
              rrule: patch.rrule,
              startsOn: patch.startsOn,
              skipHolidays,
              timeOfDay: patch.timeOfDay,
              leadDays: patch.leadDays,
              generateFrom: ruleChanged ? generateFromFor(startsOn, workspaceDate(db, ctx.clock)) : undefined,
              ownerPersonId: owner,
              instructionNoteId: note,
            }),
            { expectedVersion, merge: false },
          ).row,
      );
      const created = generateNow(c, updated.id);
      return answer(c, updated, created);
    });

    r.delete('/templates/:templateId', async (c) => {
      const { expectedVersion } = await parseBody(c, DeleteRecurringTemplateRequest);
      const db = c.get('workspace').db;
      const row = requireTemplate(db, c.req.param('templateId'));
      // The tasks it created stay: they are ordinary tasks (UC11 "past occurrences stay as history").
      trashItem(writeContext(c), { entity: 'recurring_template', id: row.id }, expectedVersion);
      return answer(c, requireTemplate(db, row.id), 0);
    });
  });
}
