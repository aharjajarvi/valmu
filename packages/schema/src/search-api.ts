// The HTTP contract of search (task T-028; spec § 3.3 "Search in Finnish", § 6 "Search"), shared by
// the server, the client and the tests. Routes, under `/api/w/:workspaceId/`:
//
//   GET  search?q=<text>&types=<type,…>&limit=<n>&trash=include   ranked results with snippets
//   POST search/rebuild                                           rebuilds the index from the tables
//
// The query text is the user's own words: the server never hands it to SQLite as query syntax.
import { z } from 'zod';
import { EntityId } from './container-api.ts';

/** The longest query text accepted (characters). Longer text answers 400 `invalid-input`. */
export const SEARCH_QUERY_MAX = 500;
/** The default and the largest number of results. */
export const SEARCH_LIMIT_DEFAULT = 50;
export const SEARCH_LIMIT_MAX = 100;

/**
 * What a result is, for the type filter and its label. `note` to `journal` are the note types;
 * `project` and `area` are the kinds of a container; `series` to `decision` belong to the feature
 * `meetings`, `site` to the feature `sites`, and are found only while it is on.
 */
export const SEARCH_TYPES = [
  'task',
  'project',
  'area',
  'note',
  'log',
  'reference',
  'journal',
  'series',
  'meeting',
  'topic',
  'decision',
  'person',
  'organization',
  'site',
  'tag',
  'attachment',
] as const;
export const SearchType = z.enum(SEARCH_TYPES);
export type SearchType = z.infer<typeof SearchType>;

/**
 * How a result matched, best first (spec § 3.3 "exact word, then stem match, then substring"):
 * `exact` every query word is a word of the text; `stem` a word of the text starts with the query
 * word, has its Snowball stem, or is one of its Finnish inflection stems; `substring` the text
 * contains it. A query word of one or two characters matches the start of a word of a title only.
 */
export const SearchTier = z.enum(['exact', 'stem', 'substring']);
export type SearchTier = z.infer<typeof SearchTier>;

/** A piece of a snippet: plain text, `mark` true where it matched. Rendered as text, never as HTML. */
export const SnippetSegment = z.object({ text: z.string(), mark: z.boolean() });
export type SnippetSegment = z.infer<typeof SnippetSegment>;

/** Where a result opens. The client maps each page to its route. */
export const SearchOpen = z.discriminatedUnion('page', [
  z.object({ page: z.literal('task'), taskId: EntityId, containerId: EntityId, containerKind: z.enum(['project', 'area', 'inbox']) }),
  z.object({ page: z.literal('container'), id: EntityId, kind: z.enum(['project', 'area']) }),
  z.object({ page: z.literal('note'), id: EntityId }),
  z.object({ page: z.literal('journal'), date: z.string() }),
  z.object({ page: z.literal('meeting'), id: EntityId }),
  z.object({ page: z.literal('series'), id: EntityId }),
  z.object({ page: z.literal('person'), id: EntityId }),
  z.object({ page: z.literal('organization'), id: EntityId }),
  z.object({ page: z.literal('site'), id: EntityId }),
  z.object({ page: z.literal('tag'), id: EntityId }),
  z.object({ page: z.literal('none') }),
]);
export type SearchOpen = z.infer<typeof SearchOpen>;

export const SearchResult = z.object({
  entity: z.string(),
  id: EntityId,
  type: SearchType,
  /** The item's title as stored; a journal page or a log entry without a title has its date; may be empty. */
  title: z.string(),
  /** The title with its matches marked (the whole title, at most 200 characters). */
  titleSegments: z.array(SnippetSegment),
  /** Where the item is: its project or area, series, meeting or owner; null when it has none. */
  place: z.string().nullable(),
  tier: SearchTier,
  /** True when the match is in the title. */
  inTitle: z.boolean(),
  /** Up to about 160 characters of the body around its first match, with the matches marked; empty when the body has none. */
  snippet: z.array(SnippetSegment),
  /** True for an item in the trash (only with `trash=include`). */
  deleted: z.boolean(),
  open: SearchOpen,
});
export type SearchResult = z.infer<typeof SearchResult>;

export const SearchResponse = z.object({
  /** The query words the server used, after it dropped what it cannot match. */
  terms: z.array(z.string()),
  results: z.array(SearchResult),
  /** True when more items matched than `limit`. */
  truncated: z.boolean(),
});
export type SearchResponse = z.infer<typeof SearchResponse>;

export const SearchRebuildResponse = z.object({
  /** Rows of the index after the rebuild. */
  documents: z.number().int().nonnegative(),
  /** How long the rebuild took, in milliseconds. */
  ms: z.number().nonnegative(),
});
export type SearchRebuildResponse = z.infer<typeof SearchRebuildResponse>;
