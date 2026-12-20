// The HTTP contract of attachments and file roots (task T-016; spec § 3, § 3.2, § 5 `Attachment`,
// UC2). Every route is under `/api/w/:workspaceId/`; the task file docs/tasks/T-016.md lists them.
// Attachments are core, like the notes they belong to (spec § 3.1 names no feature for them).
import { z } from 'zod';
import { EntityId } from './container-api.ts';

/** `attachment.owner_entity` (the same list as in `tables.ts`, which the client does not load). */
export const ATTACHMENT_OWNERS = ['container', 'note', 'task', 'meeting'] as const;
/** `attachment.storage`. */
export const ATTACHMENT_STORAGES = ['copy', 'reference'] as const;
const ATTACHMENT_OWNER_VALUES = ATTACHMENT_OWNERS;
const ATTACHMENT_STORAGE_VALUES = ATTACHMENT_STORAGES;
export type AttachmentOwnerEntity = (typeof ATTACHMENT_OWNER_VALUES)[number];
export type AttachmentStorage = (typeof ATTACHMENT_STORAGE_VALUES)[number];

/** The request header that carries the file name of an upload, percent-encoded UTF-8 (`encodeURIComponent`). */
export const FILE_NAME_HEADER = 'x-valmu-file-name';

/** The default upload limit: 100 MB per file (spec § 11). `VALMU_ATTACHMENT_MAX_BYTES` changes it. */
export const DEFAULT_ATTACHMENT_MAX_BYTES = 100 * 1024 * 1024;

/** The image types a browser may show inline (an `<img>`); every other type is only downloaded. SVG is never inline. */
export const INLINE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp'] as const;

export function isInlineImage(mime: string): boolean {
  return (INLINE_IMAGE_TYPES as readonly string[]).includes(mime);
}

/** A file root name: 1–40 lower-case letters, digits, `-` and `_`, for example `onedrive`. */
export const FileRootName = z.string().regex(/^[a-z0-9_-]{1,40}$/, 'a file root name is 1-40 lower-case letters, digits, - and _');

/** The owner of an attachment: a project, area or the Inbox, a note (a log entry, a journal page), a task or a meeting. */
export const AttachmentOwner = z.strictObject({ entity: z.enum(ATTACHMENT_OWNER_VALUES), id: EntityId });
export type AttachmentOwner = z.infer<typeof AttachmentOwner>;

/**
 * Whether the file can be read now: `ok`; `missing` (a copy whose file is gone, or a reference whose
 * root is not set on this machine or whose file is not there); `outside` (a reference that resolves
 * outside its root, through a link).
 */
export const ATTACHMENT_STATES = ['ok', 'missing', 'outside'] as const;
export type AttachmentState = (typeof ATTACHMENT_STATES)[number];

/** An attachment as the API returns it. */
export const Attachment = z.object({
  id: EntityId,
  owner: AttachmentOwner,
  /** The safe display name. */
  filename: z.string(),
  /** From the server's table by extension and the file's first bytes. */
  mime: z.string(),
  /** Bytes; for a reference, the size when it was attached. */
  size: z.number().int().nonnegative(),
  storage: z.enum(ATTACHMENT_STORAGE_VALUES),
  /** A copy's SHA-256 (hex); null for a reference. */
  sha256: z.string().nullable(),
  /** A reference's file root and the path inside it (`/` between parts); null for a copy. */
  fileRoot: z.string().nullable(),
  path: z.string().nullable(),
  /** True when a browser may show it inline (an image of `INLINE_IMAGE_TYPES`). */
  inline: z.boolean(),
  state: z.enum(ATTACHMENT_STATES),
  version: z.number().int().positive(),
  createdAt: z.string(),
  deletedAt: z.string().nullable(),
});
export type Attachment = z.infer<typeof Attachment>;

/** `GET attachments/:id`, `POST attachments`, `POST attachments/reference`, `DELETE attachments/:id`. */
export const AttachmentResponse = z.object({ attachment: Attachment });
export type AttachmentResponse = z.infer<typeof AttachmentResponse>;

/** One row of the Files tab: the attachment and the item it belongs to. */
export const FileListItem = z.object({
  attachment: Attachment,
  /** The owner's title (a note's, a task's or a meeting's title; the project's or area's name); null for a note without one. */
  ownerTitle: z.string().nullable(),
  /** The owner's date: a log entry's or journal page's, or a meeting's. */
  ownerDate: z.string().nullable(),
  /** The owner's note type when it is a note. */
  noteType: z.enum(['note', 'log', 'reference', 'journal']).nullable(),
});
export type FileListItem = z.infer<typeof FileListItem>;

/** `GET attachments?containerId=`: the live attachments of a project or area, its notes, log entries, tasks and meetings, newest first. */
export const FileListResponse = z.object({ files: z.array(FileListItem) });
export type FileListResponse = z.infer<typeof FileListResponse>;

/** `POST attachments/reference`: attach a file that stays where it is. */
export const CreateReferenceRequest = z.strictObject({
  owner: AttachmentOwner,
  root: FileRootName,
  /** Relative to the root, `/` or `\` between parts. */
  path: z.string().min(1).max(1000),
});
export type CreateReferenceRequest = z.infer<typeof CreateReferenceRequest>;

/** `DELETE attachments/:id`. */
export const DeleteAttachmentRequest = z.strictObject({ expectedVersion: z.number().int().positive() });
export type DeleteAttachmentRequest = z.infer<typeof DeleteAttachmentRequest>;

/** A file root of the workspace on this machine. */
export const FileRoot = z.object({
  name: FileRootName,
  /** As set: absolute, or relative to the data directory. */
  path: z.string(),
  /** True when the folder exists now. */
  exists: z.boolean(),
});
export type FileRoot = z.infer<typeof FileRoot>;

/** `GET file-roots`, `PUT file-roots/:name`, `DELETE file-roots/:name`. */
export const FileRootListResponse = z.object({ roots: z.array(FileRoot) });
export type FileRootListResponse = z.infer<typeof FileRootListResponse>;

/** `PUT file-roots/:name` (owner). */
export const SetFileRootRequest = z.strictObject({ path: z.string().trim().min(1).max(1000) });
export type SetFileRootRequest = z.infer<typeof SetFileRootRequest>;

/** The change-event entity of file roots; `ids` holds root names. */
export const FILE_ROOT_ENTITY = 'file_root';
