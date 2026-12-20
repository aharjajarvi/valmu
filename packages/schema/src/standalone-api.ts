// The HTTP contract of standalone and linked notes and meetings, the note ↔ meeting switch and "turn
// into project" (task T-020; spec UC31, UC30 "The tree stays short", § 6 Note / meeting page).
// Workspace-scoped routes (`/api/w/:workspaceId/…`):
//
// | Route | What it does |
// |---|---|
// | `GET entries` | Every live note (types note and reference) and meeting, for the folder tree and its type filter (`EntriesResponse`) |
// | `GET entries?containerId=<id>` | The notes and meetings linked to one project or area, newest first (the "Notes and meetings" tab) |
// | `POST type-switch` | Switches a note to a meeting or back under the same ID (`TypeSwitchRequest`) |
// | `POST turn-into-project` | Makes a project of a standalone note or meeting (`TurnIntoProjectRequest`) |
//
// Linking, unlinking and moving between folders are `PATCH notes/:id` and `PATCH meetings/meetings/:id`
// (`containerId`, `folderId`). Meetings are listed, and a meeting is switched, only while the feature
// `meetings` is on.
import { z } from 'zod';
import { ContainerItem, EntityId } from './container-api.ts';

/** The two kinds of entry: a note (`note` table) or a meeting (`meeting` table). */
export const ENTRY_ENTITIES = ['note', 'meeting'] as const;
export type EntryEntity = (typeof ENTRY_ENTITIES)[number];

/** A note or meeting in a list: the tree, the type filter, the "Notes and meetings" tab. */
export const Entry = z.object({
  entity: z.enum(ENTRY_ENTITIES),
  id: EntityId,
  /** A note's type (`note` or `reference`); null for a meeting. */
  noteType: z.enum(['note', 'reference']).nullable(),
  title: z.string().nullable(),
  /** `YYYY-MM-DD`: a meeting's date, a note's date if it has one. */
  date: z.string().nullable(),
  /** The project or area it is linked to (for a note also the Inbox); null when it stands alone. */
  containerId: EntityId.nullable(),
  /** The folder of a standalone item; null at the top level and while linked. */
  folderId: EntityId.nullable(),
  /** A meeting's series; null for a note and a single meeting. */
  seriesId: EntityId.nullable(),
  /** The first line of its text (`markdownFirstLine`). */
  firstLine: z.string(),
  createdAt: z.string(),
});
export type Entry = z.infer<typeof Entry>;

/**
 * `GET /api/w/:id/entries[?containerId=<id>]`: live notes and meetings, newest first (by date, else
 * creation day; then creation). Switched-away halves (`note-meeting-switch`) are never listed.
 */
export const EntriesResponse = z.object({ entries: z.array(Entry) });
export type EntriesResponse = z.infer<typeof EntriesResponse>;

/**
 * `POST /api/w/:id/type-switch` (spec UC31 "Changing type"): the note (`entity: 'note'`) becomes a
 * meeting, or the meeting a note, under the same ID. Its title, date, text, project or folder,
 * attachments, links of its text and resource links go along; the fields of the other type are kept,
 * hidden. Only a note of type `note` switches. One action: an undo sets it back.
 */
export const TypeSwitchRequest = z.strictObject({
  entity: z.enum(ENTRY_ENTITIES),
  id: EntityId,
  expectedVersion: z.number().int().positive(),
});
export type TypeSwitchRequest = z.infer<typeof TypeSwitchRequest>;

/** The answer of a switch: the item's current entity and its version there. */
export const TypeSwitchResponse = z.object({ entity: z.enum(ENTRY_ENTITIES), id: EntityId, version: z.number().int().positive() });
export type TypeSwitchResponse = z.infer<typeof TypeSwitchResponse>;

/**
 * `POST /api/w/:id/turn-into-project` (spec UC31 "Turn into project"): on a standalone note or
 * meeting. A new project in the item's folder, named from its title; the item is linked to it and
 * otherwise unchanged; each open action item (`- [ ]` line) of its text becomes a task of the
 * project with `source_ref` the item. Refused (409 `item-linked`) for an item that is linked.
 */
export const TurnIntoProjectRequest = z.strictObject({
  entity: z.enum(ENTRY_ENTITIES),
  id: EntityId,
  expectedVersion: z.number().int().positive(),
});
export type TurnIntoProjectRequest = z.infer<typeof TurnIntoProjectRequest>;

export const TurnIntoProjectResponse = z.object({
  project: ContainerItem,
  /** The IDs of the tasks made from the open action items, in the order of the text. */
  taskIds: z.array(EntityId),
});
export type TurnIntoProjectResponse = z.infer<typeof TurnIntoProjectResponse>;
