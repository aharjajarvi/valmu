// The HTTP contract of recurring task templates (task T-022; spec UC11, § 5 `RecurringTemplate`,
// § 7 "Recurrence"), shared by the server, the client and the tests. The optional feature
// `recurring-tasks`: every route is under `/api/w/:workspaceId/recurring-tasks` and answers 403
// `feature-disabled` while the feature is off; switching it off keeps every row, and the generator
// creates nothing for the workspace while it is off.
//
// | Route | What it does |
// |---|---|
// | `GET recurring-tasks/templates?containerId=` | The live templates of a project or area (without `containerId`: of the workspace), by title |
// | `GET recurring-tasks/templates/:templateId` | One template (also one in the trash) |
// | `GET recurring-tasks/templates/:templateId/occurrences` | The live tasks created from it, by occurrence date |
// | `POST recurring-tasks/templates` | A new template on a project or area; creates its occurrences due within `leadDays` at once |
// | `PATCH recurring-tasks/templates/:templateId` | Changes it; a changed rule counts from today on (no occurrence in the past) |
// | `DELETE recurring-tasks/templates/:templateId` | To the trash; the tasks created from it stay |
//
// A template creates one ordinary task per occurrence, `leadDays` days before the occurrence's date,
// each exactly once (UC11). Completing, dropping or deleting such a task never changes the next one.
import { z } from 'zod';
import { EntityId } from './container-api.ts';
import { CalendarDateSchema, isTimeOfDay } from './core/dates.ts';
import { RRULE_MAX_LENGTH } from './core/recurrence.ts';
import { TaskBody, TaskTitle } from './task-api.ts';

/** Occurrences are created this many days before their date unless the template says otherwise. */
export const DEFAULT_LEAD_DAYS = 7;
export const LEAD_DAYS_MAX = 365;

export const RecurringTemplate = z.object({
  id: EntityId,
  /** The project or area its tasks go to. */
  containerId: EntityId,
  title: z.string(),
  bodyMd: z.string().nullable(),
  /** RFC 5545 RRULE value of the supported subset (packages/schema/src/core/recurrence.ts). */
  rrule: z.string(),
  /** The date the rule counts from (DTSTART). */
  startsOn: z.string(),
  /** Finnish public holidays (and Midsummer and Christmas Eve) are not dates of the rule (spec § 7). */
  skipHolidays: z.boolean(),
  /** `HH:MM` in the workspace time zone, or null for none. */
  timeOfDay: z.string().nullable(),
  leadDays: z.number().int(),
  /** The first date the generator creates an occurrence for: the later of `startsOn` and the day the rule was last set. */
  generateFrom: z.string(),
  ownerPersonId: z.string().nullable(),
  /** The note with the instructions; each occurrence names it as its source. */
  instructionNoteId: z.string().nullable(),
  version: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().nullable(),
});
export type RecurringTemplate = z.infer<typeof RecurringTemplate>;

/** The text of an RRULE; whether it is of the supported subset the server checks (400 `recurrence-rule-invalid` with the reason). */
export const Rrule = z.string().min(1).max(RRULE_MAX_LENGTH);
export const TimeOfDay = z.string().refine(isTimeOfDay, 'expected a time of day HH:MM');
export const LeadDays = z.number().int().min(0).max(LEAD_DAYS_MAX);

export const RecurringTemplatesResponse = z.object({ templates: z.array(RecurringTemplate) });
export type RecurringTemplatesResponse = z.infer<typeof RecurringTemplatesResponse>;

/** The answer of every write and of the read of one; `created` counts the tasks the write created. */
export const RecurringTemplateResponse = z.object({ template: RecurringTemplate, created: z.number().int().nonnegative() });
export type RecurringTemplateResponse = z.infer<typeof RecurringTemplateResponse>;

export const CreateRecurringTemplateRequest = z.strictObject({
  containerId: EntityId,
  title: TaskTitle,
  bodyMd: TaskBody.nullable().optional(),
  rrule: Rrule,
  /** Left out: today in the workspace time zone. */
  startsOn: CalendarDateSchema.optional(),
  skipHolidays: z.boolean().optional(),
  timeOfDay: TimeOfDay.nullable().optional(),
  /** Left out: `DEFAULT_LEAD_DAYS`. */
  leadDays: LeadDays.optional(),
  /** Left out: "me". */
  ownerPersonId: EntityId.nullable().optional(),
  instructionNoteId: EntityId.nullable().optional(),
});
export type CreateRecurringTemplateRequest = z.infer<typeof CreateRecurringTemplateRequest>;

export const UpdateRecurringTemplateRequest = z
  .strictObject({
    expectedVersion: z.number().int().positive(),
    title: TaskTitle.optional(),
    bodyMd: TaskBody.nullable().optional(),
    rrule: Rrule.optional(),
    startsOn: CalendarDateSchema.optional(),
    skipHolidays: z.boolean().optional(),
    timeOfDay: TimeOfDay.nullable().optional(),
    leadDays: LeadDays.optional(),
    ownerPersonId: EntityId.nullable().optional(),
    instructionNoteId: EntityId.nullable().optional(),
  })
  .refine((r) => Object.keys(r).some((k) => k !== 'expectedVersion'), 'give at least one value to change');
export type UpdateRecurringTemplateRequest = z.infer<typeof UpdateRecurringTemplateRequest>;

export const DeleteRecurringTemplateRequest = z.strictObject({ expectedVersion: z.number().int().positive() });
export type DeleteRecurringTemplateRequest = z.infer<typeof DeleteRecurringTemplateRequest>;
