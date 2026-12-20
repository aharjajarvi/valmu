// The generator of recurring tasks (task T-022; spec UC11 "A recurring template generates one
// ordinary task per occurrence, a configurable number of days ahead. Completing or dropping it
// doesn't affect the next one, and past occurrences stay as history"; § 7 "Recurrence").
//
// For each live template of a live project or area, the occurrences of its rule from its
// `generate_from` date to today + `lead_days` (today in the workspace time zone, from the injected
// clock) are created as ordinary tasks, each through the write path. Each occurrence exists at most
// once: the generator skips a date that already has a task of the template, also one in the trash
// (the user deleted it), and the unique index `task_occurrence` refuses a second one. So running it
// twice creates nothing the second time, and a run after days of downtime creates every occurrence
// missed meanwhile, once. The template itself is not written, so a run adds no history to it.
//
// The scheduler runs it once a night per workspace (and at the first tick after a start, which is
// the catch-up after downtime); the template routes run it for one template right after a write.
import { addDays, type CalendarDate, occurrencesBetween, workspaceToday } from '@valmu/schema';
import type { Clock } from '../clock.ts';
import type { Db } from '../db/sqlite.ts';
import { createEntity, type EntityRow, getEntity, noteEntity, personEntity, recurringTemplateEntity, taskEntity, type WriteContext, writeBatch } from '../entities/index.ts';
import { syncLinks } from '../notes/links.ts';
import { defaultSiteFor } from '../sites/rules.ts';
import { liveSiblings, placeAt } from '../tasks/routes.ts';
import { enabledFeatures, readSettings } from '../workspaces/settings.ts';

export type TemplateRow = EntityRow<typeof recurringTemplateEntity.table>;

/** "Today" of the workspace. */
export function workspaceDate(db: Db, clock: Clock): CalendarDate {
  return workspaceToday(clock.now(), readSettings(db).timeZone);
}

/** The live templates of live projects and areas, in ID order (one template only when `templateId` is given). */
function liveTemplates(db: Db, templateId?: string): TemplateRow[] {
  const ids = db
    .prepare(
      `SELECT r.id FROM recurring_template r JOIN container c ON c.id = r.container_id
       WHERE r.deleted_at IS NULL AND c.deleted_at IS NULL ${templateId ? 'AND r.id = ?' : ''} ORDER BY r.id`,
    )
    .pluck()
    .all(...(templateId ? [templateId] : [])) as string[];
  return ids.flatMap((id) => getEntity(db, recurringTemplateEntity, id) ?? []);
}

/** The dates a template is due to have tasks for on `today` and does not have yet. */
export function missingOccurrences(db: Db, template: TemplateRow, today: CalendarDate): CalendarDate[] {
  const to = addDays(today, template.leadDays);
  const from = template.generateFrom as CalendarDate;
  if (from > to) return [];
  const dates = occurrencesBetween({ rrule: template.rrule, startsOn: template.startsOn as CalendarDate, skipHolidays: template.skipHolidays === 1 }, from, to);
  const existing = new Set(db.prepare('SELECT occurrence_date FROM task WHERE recurring_template_id = ?').pluck().all(template.id) as string[]);
  return dates.filter((d) => !existing.has(d));
}

/** Creates one occurrence; call inside `writeBatch`. */
function createOccurrence(ctx: WriteContext, template: TemplateRow, date: CalendarDate): void {
  const db = ctx.db;
  const owner = template.ownerPersonId && getEntity(db, personEntity, template.ownerPersonId)?.deletedAt === null ? template.ownerPersonId : null;
  const note = template.instructionNoteId ? getEntity(db, noteEntity, template.instructionNoteId) : undefined;
  const siblings = liveSiblings(db, template.containerId, null);
  const rank = placeAt(ctx, siblings, siblings.length);
  const task = createEntity(ctx, taskEntity, {
    containerId: template.containerId,
    parentTaskId: null,
    rank,
    title: template.title,
    bodyMd: template.bodyMd ?? null,
    status: 'todo',
    priority: null,
    dueDate: date,
    startDate: null,
    doneAt: null,
    // The instruction note, so the task links back to it (spec § 5 `source_ref`: the note it came from).
    sourceRef: note && note.deletedAt === null ? note.id : null,
    ownerPersonId: owner,
    waitingPersonId: null,
    waitingOrganizationId: null,
    waitingSince: null,
    siteId: defaultSiteFor(db, template.containerId, null),
    needsPresence: 0,
    recurringTemplateId: template.id,
    occurrenceDate: date,
  }).row;
  if (template.bodyMd) syncLinks(ctx, 'task', task.id, template.bodyMd);
}

export interface GeneratorRun {
  /** The tasks created, per template ID. */
  created: Record<string, number>;
}

/**
 * Creates the missing occurrences of every live template of the workspace (or of one), each
 * template in its own batch, as the user who last set the template. Creates nothing while the
 * feature `recurring-tasks` is off.
 */
export function generateOccurrences(
  db: Db,
  clock: Clock,
  options: { templateId?: string; onCommitted?: WriteContext['onCommitted'] } = {},
): GeneratorRun {
  const run: GeneratorRun = { created: {} };
  if (!enabledFeatures(db).includes('recurring-tasks')) return run;
  const today = workspaceDate(db, clock);
  for (const template of liveTemplates(db, options.templateId)) {
    const dates = missingOccurrences(db, template, today);
    if (dates.length === 0) continue;
    const ctx: WriteContext = { db, clock, userId: template.updatedBy, ...(options.onCommitted ? { onCommitted: options.onCommitted } : {}) };
    writeBatch(ctx, () => {
      for (const date of dates) createOccurrence(ctx, template, date);
    });
    run.created[template.id] = dates.length;
  }
  return run;
}

/** The first date a new or changed rule creates occurrences for: its start, or today when that is later. */
export function generateFromFor(startsOn: CalendarDate, today: CalendarDate): CalendarDate {
  return startsOn > today ? startsOn : today;
}
