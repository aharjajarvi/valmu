// The HTTP contract of projects, areas, the Inbox, folders and pins (task T-010; spec UC30, UC11,
// UC15, § 5), shared by the server, the client and the tests. Every route is under
// `/api/w/:workspaceId/`; the task file docs/tasks/T-010.md lists them.
import { z } from 'zod';
import { CalendarDateSchema } from './core/dates.ts';
import { RANK_PATTERN } from './core/rank.ts';
import { isUlid } from './core/ulid.ts';

/** `container.kind` (spec § 5). */
export const CONTAINER_KIND_VALUES = ['project', 'area', 'inbox'] as const;
export type ContainerKind = (typeof CONTAINER_KIND_VALUES)[number];
/** The kinds a user creates and switches between; the Inbox is made with its workspace. */
export const ITEM_KINDS = ['project', 'area'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** Project statuses (spec UC15). */
export const PROJECT_STATUSES = ['next', 'active', 'waiting', 'done', 'dropped'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
/** The status a new project, or an area changed to a project without a status, gets. */
export const DEFAULT_PROJECT_STATUS: ProjectStatus = 'active';

export const ITEM_NAME_MAX = 200;
export const FOLDER_NAME_MAX = 200;
export const STATUS_LINE_MAX = 1000;
/** Spec UC32: a capture code is 1–12 letters or digits, case-insensitive. */
export const CAPTURE_CODE_PATTERN = /^[\p{L}\p{N}]{1,12}$/u;

export const EntityId = z.string().refine(isUlid, 'expected an ID (ULID)');

/** A name: trimmed, 1 to `max` characters, no control characters. */
function nameSchema(max: number) {
  return (
    z
      .string()
      .trim()
      .min(1)
      .max(max)
      // biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to refuse control characters
      .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), 'a name has no control characters')
  );
}

export const ItemName = nameSchema(ITEM_NAME_MAX);
export const FolderName = nameSchema(FOLDER_NAME_MAX);

/** The message of a refused capture code of digits only (T-012 O10, D-037): the client shows its own text for it. */
export const CAPTURE_CODE_DIGITS_ONLY = 'a capture code needs at least one letter: a code of digits only cannot be typed as a token';

/**
 * A capture code (spec UC32); stored in lower case, so `Covec` and `covec` are the same code. A code
 * of digits only is refused (T-012 O10): `#123` and `+123` are text in capture (D-037), so such a
 * code could never be typed. The same schema checks the codes of projects, areas and sites.
 */
export const CaptureCode = z
  .string()
  .trim()
  .regex(CAPTURE_CODE_PATTERN, 'expected 1-12 letters or digits')
  .refine((s) => /\p{L}/u.test(s), CAPTURE_CODE_DIGITS_ONLY)
  .transform((s) => s.toLowerCase());

/** Status line (spec § 5 `status_line`, "1–3 lines"): line breaks allowed, at most 3 lines. */
export const StatusLine = z
  .string()
  .trim()
  .max(STATUS_LINE_MAX)
  .refine((s) => s.split('\n').length <= 3, 'a status line has at most 3 lines');

/** A project, an area or the Inbox, as the API returns it. */
export const ContainerItem = z.object({
  id: EntityId,
  kind: z.enum(CONTAINER_KIND_VALUES),
  /** Null for the Inbox, whose name is a UI string. */
  name: z.string().nullable(),
  /** The folder; null at the top level (and always for the Inbox). */
  folderId: z.string().nullable(),
  rank: z.string().regex(RANK_PATTERN).nullable(),
  captureCode: z.string().nullable(),
  /** Kept while the item is an area, and shown only while it is a project (spec UC30). */
  status: z.enum(PROJECT_STATUSES).nullable(),
  statusLine: z.string().nullable(),
  reviewDate: z.string().nullable(),
  /** The default site of the project's new tasks (T-013, spec UC32); kept, hidden, while the item is an area. */
  siteId: z.string().nullable(),
  /** Optimistic-lock version; send it back as `expectedVersion`. */
  version: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Set when the item is in the trash. */
  deletedAt: z.string().nullable(),
});
export type ContainerItem = z.infer<typeof ContainerItem>;

export const Folder = z.object({
  id: EntityId,
  name: z.string(),
  parentFolderId: z.string().nullable(),
  rank: z.string().regex(RANK_PATTERN),
  version: z.number().int().positive(),
});
export type Folder = z.infer<typeof Folder>;

/** A pin of the current user (spec UC30 "Pinned … per user"). */
export const Pin = z.object({
  id: EntityId,
  containerId: EntityId,
  rank: z.string().regex(RANK_PATTERN),
});
export type Pin = z.infer<typeof Pin>;

/**
 * `GET /api/w/:id/tree`: what the sidebar shows. Live rows only: the Inbox, every folder, every
 * project and area, and the current user's pins of live projects and areas. Folders and items are
 * in their manual order (`rank`, then name); pins in the order they were pinned.
 */
export const TreeResponse = z.object({
  inbox: ContainerItem,
  folders: z.array(Folder),
  items: z.array(ContainerItem),
  pins: z.array(Pin),
});
export type TreeResponse = z.infer<typeof TreeResponse>;

/**
 * The progress of an item (T-046, spec § 6 "Project": "a progress bar of done tasks with the numbers
 * as text"): `total` counts its live tasks that are not dropped and are not subtasks; `done`, those of
 * them that are done.
 */
export const TaskCounts = z.object({ done: z.number().int().nonnegative(), total: z.number().int().nonnegative() });
export type TaskCounts = z.infer<typeof TaskCounts>;

/** `GET /api/w/:id/items/:itemId`: one item, its folder path from the top, whether the user pinned it, and its task counts. */
export const ItemResponse = z.object({
  item: ContainerItem,
  folderPath: z.array(z.object({ id: EntityId, name: z.string() })),
  pinned: z.boolean(),
  taskCounts: TaskCounts,
});
export type ItemResponse = z.infer<typeof ItemResponse>;

export const ItemWriteResponse = z.object({ item: ContainerItem });
export type ItemWriteResponse = z.infer<typeof ItemWriteResponse>;

export const FolderResponse = z.object({ folder: Folder });
export type FolderResponse = z.infer<typeof FolderResponse>;

export const PinResponse = z.object({ pinned: z.boolean() });
export type PinResponse = z.infer<typeof PinResponse>;

const ExpectedVersion = z.number().int().positive();

/** `POST /api/w/:id/items`: a new project or area, placed last in its folder. */
export const CreateItemRequest = z.strictObject({
  kind: z.enum(ITEM_KINDS),
  name: ItemName,
  folderId: EntityId.nullable().optional(),
  captureCode: CaptureCode.nullable().optional(),
  /** Projects only; default `active`. */
  status: z.enum(PROJECT_STATUSES).optional(),
});
export type CreateItemRequest = z.infer<typeof CreateItemRequest>;

/**
 * `PATCH /api/w/:id/items/:itemId`: rename, switch project ↔ area (same ID, spec UC30), status,
 * status line, review date, capture code. `null` clears an optional value. The Inbox refuses every change.
 */
export const UpdateItemRequest = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    name: ItemName.optional(),
    kind: z.enum(ITEM_KINDS).optional(),
    captureCode: CaptureCode.nullable().optional(),
    status: z.enum(PROJECT_STATUSES).optional(),
    statusLine: StatusLine.nullable().optional(),
    reviewDate: CalendarDateSchema.nullable().optional(),
    /** T-013: the default site of a project's new tasks; a project field, and only while the feature `sites` is on. */
    siteId: EntityId.nullable().optional(),
  })
  .refine((r) => Object.keys(r).length > 1, 'give at least one value to change');
export type UpdateItemRequest = z.infer<typeof UpdateItemRequest>;

/**
 * `POST /api/w/:id/items/:itemId/move` and `POST /api/w/:id/folders/:folderId/move`: into a folder
 * (null = top level), placed right after the sibling `afterId`, first when `afterId` is null, last
 * when it is left out. Moving within the same folder reorders.
 */
export const MoveItemRequest = z.strictObject({
  expectedVersion: ExpectedVersion,
  folderId: EntityId.nullable(),
  afterId: EntityId.nullable().optional(),
});
export type MoveItemRequest = z.infer<typeof MoveItemRequest>;

export const MoveFolderRequest = z.strictObject({
  expectedVersion: ExpectedVersion,
  parentFolderId: EntityId.nullable(),
  afterId: EntityId.nullable().optional(),
});
export type MoveFolderRequest = z.infer<typeof MoveFolderRequest>;

/** `DELETE /api/w/:id/items/:itemId` and `DELETE /api/w/:id/folders/:folderId`: to the trash. */
export const DeleteRequest = z.strictObject({ expectedVersion: ExpectedVersion });
export type DeleteRequest = z.infer<typeof DeleteRequest>;

/** `POST /api/w/:id/folders`: a new folder, placed last among its siblings. */
export const CreateFolderRequest = z.strictObject({
  name: FolderName,
  parentFolderId: EntityId.nullable().optional(),
});
export type CreateFolderRequest = z.infer<typeof CreateFolderRequest>;

/** `PATCH /api/w/:id/folders/:folderId`: rename. */
export const RenameFolderRequest = z.strictObject({ expectedVersion: ExpectedVersion, name: FolderName });
export type RenameFolderRequest = z.infer<typeof RenameFolderRequest>;
