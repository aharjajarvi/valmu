// The HTTP contract of tags (task T-019; spec UC24, § 5 `Tag`, `TagLink`), shared by the server, the
// client and the tests. Tags are core (spec § 3.1 "Always on"): no feature toggle. Every route is
// under `/api/w/:workspaceId/`; the task file docs/tasks/T-019.md lists them.
import { z } from 'zod';
import { EntityId } from './container-api.ts';
import { AccentColour } from './workspace-api.ts';

export const TAG_NAME_MAX = 80;

/**
 * A tag name: trimmed, 1 to 80 characters, one line. Any letters, spaces inside, digits and emoji
 * (spec UC24 `odottaa budjettia`). Two live tags never share a name, ignoring case.
 */
export const TagName = z
  .string()
  .trim()
  .min(1)
  .max(TAG_NAME_MAX)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to refuse control characters
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), 'a tag name has no control characters');

/** The key two tag names are compared by: lower case in every script (`Kiire` and `KIIRE` are one name). */
export function tagNameKey(name: string): string {
  return name.trim().toLocaleLowerCase('fi');
}

/** `#rrggbb`, stored in lower case: the light variant; the client derives the dark one (like a workspace accent). */
export const TagColour = AccentColour;

/** The colour of a tag made without one (the "create tag xyz" of capture and of the picker). */
export const DEFAULT_TAG_COLOUR = '#566070';

/** The items a tag can be on: a task, a note, or a project or area (`container`); as `tag_link.entity` (tables.ts). */
export const TAG_LINK_ENTITIES = ['task', 'note', 'container'] as const;
export const TagLinkEntity = z.enum(TAG_LINK_ENTITIES);
export type TagLinkEntity = z.infer<typeof TagLinkEntity>;

/** A tag as the API returns it, with how many live items carry it. */
export const Tag = z.object({
  id: EntityId,
  name: z.string(),
  colour: z.string(),
  /** Live items (tasks, notes, projects, areas) with the tag. */
  uses: z.number().int().nonnegative(),
  version: z.number().int().positive(),
});
export type Tag = z.infer<typeof Tag>;

/** One live link: a tag on an item. */
export const TagLink = z.object({ tagId: EntityId, entity: TagLinkEntity, entityId: EntityId });
export type TagLink = z.infer<typeof TagLink>;

/**
 * `GET /api/w/:id/tags`: every live tag by name, and every live link of a live tag to an item that
 * is not in the trash. One request serves the grid, the editor and the filters.
 */
export const TagsResponse = z.object({ tags: z.array(Tag), links: z.array(TagLink) });
export type TagsResponse = z.infer<typeof TagsResponse>;

export const TagResponse = z.object({ tag: Tag });
export type TagResponse = z.infer<typeof TagResponse>;

const ExpectedVersion = z.number().int().positive();

/** `POST /api/w/:id/tags`: a new tag. A name a live tag has (ignoring case) answers 409 `tag-name-taken`. */
export const CreateTagRequest = z.strictObject({ name: TagName, colour: TagColour.optional() });
export type CreateTagRequest = z.infer<typeof CreateTagRequest>;

/** `PATCH /api/w/:id/tags/:tagId`: rename (everywhere at once: links point to the ID) or recolour. */
export const UpdateTagRequest = z
  .strictObject({ expectedVersion: ExpectedVersion, name: TagName.optional(), colour: TagColour.optional() })
  .refine((r) => r.name !== undefined || r.colour !== undefined, 'give a name or a colour');
export type UpdateTagRequest = z.infer<typeof UpdateTagRequest>;

/**
 * `POST /api/w/:id/tags/:tagId/merge` (spec UC24 "merge two tags"): every live link of the tag moves
 * to `intoId`; an item that has both keeps one link. Then the tag goes to the trash. One batch.
 */
export const MergeTagRequest = z.strictObject({ expectedVersion: ExpectedVersion, intoId: EntityId });
export type MergeTagRequest = z.infer<typeof MergeTagRequest>;

/** `DELETE /api/w/:id/tags/:tagId` (spec UC24 "delete removes the label, not the items"): to the trash with its live links. */
export const DeleteTagRequest = z.strictObject({ expectedVersion: ExpectedVersion });
export type DeleteTagRequest = z.infer<typeof DeleteTagRequest>;

/**
 * `POST /api/w/:id/tag-links` adds a live tag to a live item; `DELETE /api/w/:id/tag-links` removes
 * it. Both are idempotent (adding a tag the item has, or removing one it has not, changes nothing),
 * so they need no version. A removed link is in the trash and adding the tag again restores it.
 */
export const TagLinkRequest = z.strictObject({ tagId: EntityId, entity: TagLinkEntity, entityId: EntityId });
export type TagLinkRequest = z.infer<typeof TagLinkRequest>;

/** The answer of both link routes: the live tag IDs of the item, by tag name. */
export const ItemTagsResponse = z.object({ tagIds: z.array(EntityId) });
export type ItemTagsResponse = z.infer<typeof ItemTagsResponse>;
