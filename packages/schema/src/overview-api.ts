// The HTTP contract of the Overview and the attention signals (task T-021; spec UC18, UC30, § 6
// "Overview", § 7). Every route is under `/api/w/:workspaceId/`; the task file docs/tasks/T-021.md
// lists them. The rules are the pure functions of `core/attention.ts`; the server runs them on one
// snapshot of the workspace per request.
//
// Optional features (spec § 3.1): the widget "on-site per site" belongs to `sites`; staleness and the
// priority-1 limit belong to `weekly-review` ("Weekly review and limits"). While a feature is off its
// part of the answer is null (or `overLimit` false), and a change of its setting answers 403
// `feature-disabled`. Counters, Next 5, the waiting list and the attention levels are core.
import { z } from 'zod';
import { ATTENTION_SETTING_RANGES, type AttentionSettings as AttentionSettingsType } from './core/attention.ts';
import { CalendarDateSchema } from './core/dates.ts';
import { EntityId } from './container-api.ts';
import { Task } from './task-api.ts';

const setting = (key: keyof AttentionSettingsType) => z.number().int().min(ATTENTION_SETTING_RANGES[key].min).max(ATTENTION_SETTING_RANGES[key].max);

/** The thresholds of spec § 7 as stored in the workspace settings row (workspace migration 14). */
export const AttentionSettingsSchema = z.object({
  priorityOneLimit: setting('priorityOneLimit'),
  waitingNudgeDays: setting('waitingNudgeDays'),
  staleDays: setting('staleDays'),
  dueSoonDays: setting('dueSoonDays'),
  attentionListSize: setting('attentionListSize'),
});

/** `GET /api/w/:id/attention-settings`: the thresholds and the settings row's version (as `WorkspaceSettings.version`). */
export const AttentionSettingsResponse = z.object({ settings: AttentionSettingsSchema.extend({ version: z.number().int().positive() }) });
export type AttentionSettingsResponse = z.infer<typeof AttentionSettingsResponse>;

/**
 * `PATCH /api/w/:id/attention-settings` (owner). `priorityOneLimit` and `staleDays` belong to the
 * feature `weekly-review`: 403 `feature-disabled` while it is off.
 */
export const UpdateAttentionSettingsRequest = z
  .strictObject({
    expectedVersion: z.number().int().positive(),
    priorityOneLimit: setting('priorityOneLimit').optional(),
    waitingNudgeDays: setting('waitingNudgeDays').optional(),
    staleDays: setting('staleDays').optional(),
    dueSoonDays: setting('dueSoonDays').optional(),
    attentionListSize: setting('attentionListSize').optional(),
  })
  .refine((r) => Object.keys(r).length > 1, 'give at least one setting to change');
export type UpdateAttentionSettingsRequest = z.infer<typeof UpdateAttentionSettingsRequest>;

export const NextReasonSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('overdue'), days: z.number().int() }),
  z.object({ kind: z.literal('due-soon'), days: z.number().int() }),
  z.object({ kind: z.literal('priority-1') }),
  z.object({ kind: z.literal('now-unblocked') }),
  z.object({ kind: z.literal('waiting-nudge'), days: z.number().int() }),
  z.object({ kind: z.literal('oldest-priority-2'), days: z.number().int() }),
]);

export const AttentionReasonSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('overdue'), count: z.number().int() }),
  z.object({ kind: z.literal('due-today'), count: z.number().int() }),
  z.object({ kind: z.literal('waiting-nudge'), count: z.number().int(), days: z.number().int() }),
  z.object({ kind: z.literal('review-passed'), date: z.string() }),
  z.object({ kind: z.literal('no-next-step') }),
]);

export const ATTENTION_LEVELS = ['red', 'amber', 'quiet'] as const;

/** The signals of one live project or area, with what a row shows of the item itself. */
export const ContainerSignalRow = z.object({
  containerId: EntityId,
  kind: z.enum(['project', 'area']),
  name: z.string(),
  folderId: z.string().nullable(),
  captureCode: z.string().nullable(),
  status: z.enum(['next', 'active', 'waiting', 'done', 'dropped']).nullable(),
  level: z.enum(ATTENTION_LEVELS),
  reasons: z.array(AttentionReasonSchema),
  open: z.number().int(),
  overdue: z.number().int(),
  waiting: z.number().int(),
  nextDue: z.string().nullable(),
  priorityOne: z.number().int(),
  /** False while `weekly-review` is off. */
  overLimit: z.boolean(),
});
export type ContainerSignalRow = z.infer<typeof ContainerSignalRow>;

export const FolderRollupRow = z.object({ folderId: EntityId, flagged: z.number().int(), late: z.number().int() });
export type FolderRollupRow = z.infer<typeof FolderRollupRow>;

/**
 * `GET /api/w/:id/attention`: what the sidebar shows on every screen. The flagged projects and areas
 * (ranked) and the roll-up of every live folder.
 */
export const AttentionResponse = z.object({
  today: CalendarDateSchema,
  /** The length of the sidebar list (`attentionListSize`). */
  listSize: z.number().int(),
  flagged: z.array(ContainerSignalRow),
  folders: z.array(FolderRollupRow),
});
export type AttentionResponse = z.infer<typeof AttentionResponse>;

/** The open tasks that need presence at one site (UC6, UC32), for the widget "on-site per site". `siteId` null: no site. */
export const SiteGroup = z.object({ siteId: z.string().nullable(), name: z.string().nullable(), archived: z.boolean(), tasks: z.array(Task) });
export type SiteGroup = z.infer<typeof SiteGroup>;

/**
 * `GET /api/w/:id/overview`: the Overview screen (spec § 6, UC18, UC30). Each counter is the length
 * of its list. `projects` is every live project and area, ranked as spec § 7 says.
 */
export const OverviewResponse = z.object({
  today: CalendarDateSchema,
  settings: AttentionSettingsSchema,
  next: z.array(z.object({ task: Task, reason: NextReasonSchema })),
  lists: z.object({
    overdue: z.array(Task),
    dueToday: z.array(Task),
    dueSoon: z.array(Task),
    waiting: z.array(Task),
    inbox: z.array(Task),
    mine: z.array(Task),
    /** Null while `weekly-review` is off. */
    stale: z.array(Task).nullable(),
  }),
  projects: z.array(ContainerSignalRow),
  folders: z.array(FolderRollupRow),
  /** Null while `sites` is off. Sites in their manual order, then the tasks without a site. */
  sites: z.array(SiteGroup).nullable(),
});
export type OverviewResponse = z.infer<typeof OverviewResponse>;
