// The HTTP contract of notes, log entries, reference notes, journal pages and links (task T-015;
// spec § 5 `Note`, `Link`, § 9, UC2, UC12, UC14, UC17). Every route is under `/api/w/:workspaceId/`;
// the task file docs/tasks/T-015.md lists them.
import { z } from 'zod';
import { EntityId } from './container-api.ts';
import { CalendarDateSchema } from './core/dates.ts';
import { ENTITY_LINK_TYPES } from './markdown/model.ts';
import { TASK_STATUSES, Task } from './task-api.ts';

export { ENTITY_LINK_TYPES, type EntityLinkType } from './markdown/model.ts';

/** `note.type` (spec § 5). */
export const NOTE_TYPES = ['note', 'log', 'reference', 'journal'] as const;
export type NoteType = (typeof NOTE_TYPES)[number];
/** The types of a note in a project, an area or the Inbox; a journal page belongs to a date instead. */
export const CONTAINER_NOTE_TYPES = ['note', 'log', 'reference'] as const;
export type ContainerNoteType = (typeof CONTAINER_NOTE_TYPES)[number];

export const NOTE_TITLE_MAX = 500;
export const NOTE_BODY_MAX = 1_000_000;

/** A title: one line, trimmed, at most 500 characters, no control characters; empty is no title. */
export const NoteTitle = z
  .string()
  .trim()
  .max(NOTE_TITLE_MAX)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to refuse control characters, line breaks included
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), 'a title is one line without control characters');

/** The Markdown text of a note (spec § 9). */
export const NoteBody = z.string().max(NOTE_BODY_MAX);

/** A note as the API returns it. */
export const Note = z.object({
  id: EntityId,
  /** The project, area or Inbox; null for a journal page and a standalone note (spec UC31, T-020). */
  containerId: EntityId.nullable(),
  /** The folder of a standalone note (spec UC31, T-020); null at the top level and for a linked note. */
  folderId: EntityId.nullable(),
  type: z.enum(NOTE_TYPES),
  /** `YYYY-MM-DD`: the day of a log entry or a journal page; optional for a note. */
  date: z.string().nullable(),
  title: z.string().nullable(),
  bodyMd: z.string(),
  version: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().nullable(),
  /**
   * T-020 (spec UC31): `meeting` while the item has been switched to a meeting; the client opens the
   * meeting of the same ID. Null while the item is a note.
   */
  switchedTo: z.enum(['meeting']).nullable(),
  /** T-020: the item was a meeting once; its meeting fields (attendees, series, agenda outcomes) are kept, hidden. */
  hasHiddenMeeting: z.boolean(),
});
export type Note = z.infer<typeof Note>;

/**
 * `GET /api/w/:id/notes?containerId=<id>&type=<type>`: the live notes of a container, newest
 * first: by date (a note without a date by its creation day), then by creation. Without `type`:
 * every type but log entries (the Notes tab); `type=log`: the log entries (the Log tab).
 */
export const NoteListResponse = z.object({ notes: z.array(Note) });
export type NoteListResponse = z.infer<typeof NoteListResponse>;

/** `GET /api/w/:id/notes/:noteId` (also one in the trash), and the answer of every write. */
export const NoteResponse = z.object({ note: Note });
export type NoteResponse = z.infer<typeof NoteResponse>;

const ExpectedVersion = z.number().int().positive();

/**
 * `POST /api/w/:id/notes`: a note, log entry or reference note in a container, or (T-020, spec UC31)
 * a standalone note or reference note: no container, in a folder or at the top level. A log entry
 * always has a container; without a date it gets today in the workspace time zone.
 */
export const CreateNoteRequest = z
  .strictObject({
    containerId: EntityId.nullable().optional(),
    /** T-020: the folder of a standalone note; null or left out is the top level. */
    folderId: EntityId.nullable().optional(),
    type: z.enum(CONTAINER_NOTE_TYPES),
    title: NoteTitle.nullable().optional(),
    date: CalendarDateSchema.nullable().optional(),
    bodyMd: NoteBody.optional(),
  })
  .refine((r) => !(r.containerId && r.folderId), 'a note is in a container or in a folder, not both')
  .refine((r) => r.type !== 'log' || Boolean(r.containerId), 'a log entry belongs to a project, an area or the Inbox');
export type CreateNoteRequest = z.infer<typeof CreateNoteRequest>;

/**
 * `PATCH /api/w/:id/notes/:noteId`. `merge: true` is an autosave that may merge into the previous
 * version (UC23). A journal page keeps its type and date; a log entry keeps a date.
 */
export const UpdateNoteRequest = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    merge: z.boolean().optional(),
    title: NoteTitle.nullable().optional(),
    date: CalendarDateSchema.nullable().optional(),
    type: z.enum(CONTAINER_NOTE_TYPES).optional(),
    bodyMd: NoteBody.optional(),
    /**
     * T-020 (spec UC31): link to a project or area (the note leaves its folder), or `null`: unlink.
     * An unlinked note stands alone in the folder of the project it was linked to, unless `folderId` names another.
     */
    containerId: EntityId.nullable().optional(),
    /** T-020: the folder of a standalone note (null: the top level). A linked note has no folder. */
    folderId: EntityId.nullable().optional(),
  })
  .refine((r) => Object.keys(r).some((k) => !['expectedVersion', 'merge'].includes(k)), 'give at least one value to change')
  .refine((r) => !(r.containerId && r.folderId), 'a note is in a container or in a folder, not both');
export type UpdateNoteRequest = z.infer<typeof UpdateNoteRequest>;

/** `DELETE /api/w/:id/notes/:noteId`: to the trash. Restore is the trash's (`T-026`). */
export const DeleteNoteRequest = z.strictObject({ expectedVersion: ExpectedVersion });
export type DeleteNoteRequest = z.infer<typeof DeleteNoteRequest>;

/**
 * `GET /api/w/:id/journal/:date` (spec UC14): the journal page of the date, if it has one, and
 * the live tasks completed on that date in the workspace time zone, in order of completion.
 */
export const JournalResponse = z.object({
  date: z.string(),
  timeZone: z.string(),
  note: Note.nullable(),
  completedTasks: z.array(Task),
});
export type JournalResponse = z.infer<typeof JournalResponse>;

/**
 * `PUT /api/w/:id/journal/:date`: saves the diary text of the date. `expectedVersion: null`
 * creates the page; it is refused with `version-conflict` (and the current page) when the date has
 * one already.
 */
export const SaveJournalRequest = z.strictObject({
  expectedVersion: ExpectedVersion.nullable(),
  merge: z.boolean().optional(),
  bodyMd: NoteBody,
});
export type SaveJournalRequest = z.infer<typeof SaveJournalRequest>;

/** An item a link can point to, with its current title (spec § 9: "rendered with the current title"). */
export const LinkTarget = z.object({
  type: z.enum(ENTITY_LINK_TYPES),
  id: EntityId,
  /** The current name or title; null for a note without a title (the client names it by type and date). */
  title: z.string().nullable(),
  /** For a note: its type and date, to name one without a title. */
  noteType: z.enum(NOTE_TYPES).nullable(),
  date: z.string().nullable(),
  /** The container of a task or a note, to open it. */
  containerId: EntityId.nullable(),
  /** In the trash. */
  deleted: z.boolean(),
  /** T-017: the status of a task, so that a line with a link to it shows the task's live status (spec UC31); left out for other types. */
  status: z.enum(TASK_STATUSES).nullable().optional(),
});
export type LinkTarget = z.infer<typeof LinkTarget>;

/** `ref` in a query string: `<type>:<id>`, comma separated, at most 200. */
export const LINK_REFS_MAX = 200;

/**
 * `GET /api/w/:id/link-targets?refs=project:<id>,person:<id>`: the targets that exist (live or in
 * the trash). A ref of the wrong type or an unknown ID is left out, so the client marks that link
 * as an error (spec § 9).
 */
export const LinkTargetsResponse = z.object({ targets: z.array(LinkTarget) });
export type LinkTargetsResponse = z.infer<typeof LinkTargetsResponse>;

/**
 * `GET /api/w/:id/link-search?q=<text>&types=person`: live items whose name or title contains
 * the text (case-insensitive), at most 20, projects and areas first; `types` limits the types.
 */
export const LinkSearchResponse = z.object({ targets: z.array(LinkTarget) });
export type LinkSearchResponse = z.infer<typeof LinkSearchResponse>;

/**
 * The first line of text of a Markdown body, for a list row ("type, date, title and first line",
 * spec UC31): list markers, headings, link syntax and emphasis characters are left out; at most 160
 * characters. Code fences and table rules are skipped.
 */
export function markdownFirstLine(bodyMd: string): string {
  for (const line of bodyMd.split('\n')) {
    const text = line
      .replace(/^\s*(?:>\s*)*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|#{1,6}\s+)?/, '')
      .replace(/\[\[[a-z]+:[0-9A-Z]{26}\|([^\]]*)\]\]/g, '$1')
      .replace(/@\[person:[0-9A-Z]{26}\|([^\]]*)\]/g, '@$1')
      .replace(/[*_`~]/g, '')
      .trim();
    if (text !== '' && !/^(`{3,}|~{3,}|\|?\s*:?-{3,})/.test(line.trim())) return text.slice(0, 160);
  }
  return '';
}

/**
 * The open action items of a Markdown text (spec UC31: "an unchecked checkbox line (`- [ ]`)"), as
 * task titles in the order of the text (T-020 "turn into project"): a line of a task list that is
 * not checked, outside fenced code, whose text is not empty. A line that links to a task already
 * (`[[task:…]]`, a line turned into a task before) is not open. Links and mentions become their
 * titles; at most 500 characters.
 */
export function openActionItems(bodyMd: string): string[] {
  const items: string[] = [];
  let fence: string | null = null;
  for (const line of bodyMd.split('\n')) {
    const fenceMark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fenceMark) {
      if (fence === null) fence = fenceMark[0] as string;
      else if (fenceMark[0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const m = /^\s*(?:>\s*)*[-*+]\s+\[ \]\s+(.*)$/.exec(line);
    if (!m || /\[\[task:[0-9A-Z]{26}\|/.test(line)) continue;
    const title = (m[1] ?? '')
      .replace(/\[\[[a-z]+:[0-9A-Z]{26}\|([^\]]*)\]\]/g, '$1')
      .replace(/@\[person:[0-9A-Z]{26}\|([^\]]*)\]/g, '@$1')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: a task title is one line without control characters
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .trim()
      .slice(0, 500)
      .trim();
    if (title !== '') items.push(title);
  }
  return items;
}

/** A note, a task or (T-017, while the feature `meetings` is on) a meeting whose Markdown links to an item. */
export const Backlink = z.object({
  entity: z.enum(['note', 'task', 'meeting']),
  id: EntityId,
  title: z.string().nullable(),
  noteType: z.enum(NOTE_TYPES).nullable(),
  date: z.string().nullable(),
  containerId: EntityId.nullable(),
});
export type Backlink = z.infer<typeof Backlink>;

/** `GET /api/w/:id/backlinks/:itemId`: the live notes and tasks that link to the item, newest change first. */
export const BacklinksResponse = z.object({ backlinks: z.array(Backlink) });
export type BacklinksResponse = z.infer<typeof BacklinksResponse>;
