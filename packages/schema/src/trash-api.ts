// The HTTP contract of the trash (task T-026; spec UC28), shared by the server, the client and the
// tests. Every route is under `/api/w/:workspaceId/`; the task file docs/tasks/T-026.md lists them.
import { z } from 'zod';
import { EntityId } from './container-api.ts';

/**
 * The entity tables whose rows the Trash screen lists (the SQL table name, also `audit_log.entity`).
 * A later table joins here and in the server's trash registry (apps/server/src/trash/registry.ts).
 */
export const TRASH_ENTITIES = [
  'task',
  'container',
  'folder',
  'person',
  'organization',
  'note',
  'site',
  'location',
  'meeting_series',
  'meeting',
  'agenda_topic',
  'agenda_topic_outcome',
  'decision',
  'attachment',
  'tag',
  'tag_link',
  'saved_view',
  'custom_field',
  'custom_field_value',
  'resource_link',
  'recurring_template',
] as const;
export type TrashEntity = (typeof TRASH_ENTITIES)[number];

/**
 * The types the Trash screen shows and filters by; `note` to `journal` are the note types of `T-015`;
 * `site` and `location` (`T-013`) are listed only while the feature `sites` is on; `series` to
 * `decision` (`T-017`) only while the feature `meetings` is on. An outcome of a topic in a meeting
 * (`agenda_topic_outcome`) has no type: it is never listed, and comes back with its topic or meeting.
 * `attachment` (`T-016`) is a file of a project, area, note, task or meeting. `tag` and `view` (a
 * saved view) are `T-019`'s; a tag on an item (`tag_link`) has no type: it is never listed, and comes
 * back with its tag. `custom-field` and `link` (a link of an item to its material) are `T-023`'s,
 * listed only while the feature `custom-fields` is on; a value of a custom field (`custom_field_value`)
 * has no type: clearing a value puts it in the trash, and it comes back with its field.
 * `recurring-template` is `T-022`'s, listed only while the feature `recurring-tasks` is on.
 */
export const TRASH_TYPES = [
  'task',
  'project',
  'area',
  'folder',
  'person',
  'organization',
  'note',
  'log',
  'reference',
  'journal',
  'site',
  'location',
  'series',
  'meeting',
  'topic',
  'decision',
  'attachment',
  'tag',
  'view',
  'custom-field',
  'link',
  'recurring-template',
] as const;
export type TrashType = (typeof TRASH_TYPES)[number];

/** The type of a place an item is in: the types above, and the Inbox. */
export const TRASH_PLACE_TYPES = [...TRASH_TYPES, 'inbox'] as const;
export type TrashPlaceType = (typeof TRASH_PLACE_TYPES)[number];

/** A place or an item named by a trash row: a project, area, Inbox, folder, parent task or organization. */
export const TrashRef = z.object({
  entity: z.enum(TRASH_ENTITIES),
  id: EntityId,
  type: z.enum(TRASH_PLACE_TYPES),
  /** Null for the Inbox, whose name is a UI string. */
  title: z.string().nullable(),
  /** True while that row is in the trash. */
  inTrash: z.boolean(),
});
export type TrashRef = z.infer<typeof TrashRef>;

/** One row of the Trash screen. */
export const TrashItem = z.object({
  entity: z.enum(TRASH_ENTITIES),
  id: EntityId,
  type: z.enum(TRASH_TYPES),
  title: z.string(),
  /** Optimistic-lock version; send it back as `expectedVersion`. */
  version: z.number().int().positive(),
  deletedAt: z.string(),
  /** The user of the delete in the audit log; `name` is null when the instance does not know the user. */
  deletedBy: z.object({ id: z.string(), name: z.string().nullable() }),
  /** Where it was: the project, area or Inbox of a task; the folder of a project, area or folder (null at the top level); the organization of a person. */
  origin: TrashRef.nullable(),
  /** The item whose delete took this one to the trash (a project for its tasks, a parent for its subtasks); null when deleted on its own. */
  deletedWith: TrashRef.nullable(),
  /** The place that is in the trash and blocks a plain restore; the restore then needs the `parent` choice. */
  parentInTrash: TrashRef.nullable(),
});
export type TrashItem = z.infer<typeof TrashItem>;

/** `GET /api/w/:id/trash?type=&q=`: the items in the trash, the newest delete first. */
export const TrashListResponse = z.object({ items: z.array(TrashItem) });
export type TrashListResponse = z.infer<typeof TrashListResponse>;

/** The query of `GET trash`: a type filter and a search in the title (case-insensitive, part of the title). */
export const TrashQuery = z.strictObject({
  type: z.enum(TRASH_TYPES).optional(),
  q: z.string().max(500).optional(),
});
export type TrashQuery = z.infer<typeof TrashQuery>;

/**
 * What a restore does when the item's place is in the trash (UC28): `restore` brings that place
 * back too (and its own places, up the chain); `detach` puts the item into the Inbox (a task) or at
 * the top level (a project, an area or a folder).
 */
export const RESTORE_PARENT_CHOICES = ['restore', 'detach'] as const;
export type RestoreParentChoice = (typeof RESTORE_PARENT_CHOICES)[number];

/** `POST /api/w/:id/trash/:entity/:itemId/restore`. Without `parent`, a place in the trash answers 409 `parent-in-trash`. */
export const RestoreRequest = z.strictObject({
  expectedVersion: z.number().int().positive(),
  parent: z.enum(RESTORE_PARENT_CHOICES).optional(),
});
export type RestoreRequest = z.infer<typeof RestoreRequest>;

/** The rows the restore took out of the trash, the requested one first. */
export const RestoreResponse = z.object({
  restored: z.array(z.object({ entity: z.enum(TRASH_ENTITIES), id: EntityId })),
});
export type RestoreResponse = z.infer<typeof RestoreResponse>;
