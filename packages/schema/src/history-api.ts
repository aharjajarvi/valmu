// The version history of an item and the undo of the last action (task T-027; spec UC23, § 5
// `AuditLog`, § 6.1 `Ctrl+Z` / `Ctrl+Shift+Z`). Workspace-scoped routes (`/api/w/:workspaceId/…`):
//
// | Route | What it does |
// |---|---|
// | `GET history/:entity/:itemId` | The versions of one item, newest first (`HistoryResponse`) |
// | `POST history/:entity/:itemId/restore` | Restores a version as a new version (`RestoreVersionRequest`) |
// | `POST history/undo` | Sets back the versions an action wrote (`UndoRequest`); a redo is the undo of the undo |
//
// Every write request of a workspace answers with the header `WRITES_HEADER`: the versions it
// wrote. The client keeps them per tab as its undo stack.
import { z } from 'zod';

/** The items that have a History panel (UC23): tasks, notes and log entries, meetings, projects and areas. */
export const HISTORY_ENTITIES = ['task', 'note', 'meeting', 'container'] as const;
export const HistoryEntity = z.enum(HISTORY_ENTITIES);
export type HistoryEntity = z.infer<typeof HistoryEntity>;

const StoredValue = z.union([z.string(), z.number(), z.null()]);

/** `changes_json` of one version: per changed column (SQL name), the old and the new value. */
export const HistoryChanges = z.record(z.string(), z.object({ old: StoredValue, new: StoredValue }));
export type HistoryChanges = z.infer<typeof HistoryChanges>;

export const HistoryVersion = z.object({
  versionNo: z.number().int().positive(),
  action: z.enum(['create', 'update', 'delete', 'restore', 'purge']),
  /** The first and the last write of the version (merged autosaves, UC23), UTC. */
  startedAt: z.string(),
  at: z.string(),
  userId: z.string(),
  /** The name of the instance user; null when the user is unknown. */
  userName: z.string().nullable(),
  /** The summary as a code (`summary_code`), rendered in the viewer's language (spec § 6.2). */
  summaryCode: z.string(),
  changes: HistoryChanges,
});
export type HistoryVersion = z.infer<typeof HistoryVersion>;

export const HistoryResponse = z.object({
  entity: HistoryEntity,
  id: z.string(),
  /** The row's current optimistic-lock version, for a restore. */
  version: z.number().int().positive(),
  /** True while the item is in the trash: its history can be read, not restored (UC28). */
  deleted: z.boolean(),
  /** Newest first. */
  versions: z.array(HistoryVersion),
  /** Display names of the items the changed values name (people, organizations, sites, projects, folders, series). */
  names: z.record(z.string(), z.string()),
  /** The columns a restore sets back (the content of the item, not its place). */
  restorable: z.array(z.string()),
});
export type HistoryResponse = z.infer<typeof HistoryResponse>;

export const RestoreVersionRequest = z.object({
  versionNo: z.number().int().positive(),
  expectedVersion: z.number().int().positive(),
});
export type RestoreVersionRequest = z.infer<typeof RestoreVersionRequest>;

export const RestoreVersionResponse = z.object({
  /** The new version, or null when the item already had the content of the chosen version. */
  versionNo: z.number().int().positive().nullable(),
  /** The row's optimistic-lock version after the restore. */
  version: z.number().int().positive(),
  /** Columns kept as they are because the old value names an item that is in the trash or gone. */
  skipped: z.array(z.string()),
});
export type RestoreVersionResponse = z.infer<typeof RestoreVersionResponse>;

/** One version written by a request: the item (SQL table name and ID) and its history version. */
export const WriteRef = z.object({
  entity: z.string().regex(/^[a-z_]+$/),
  id: z.string().min(1).max(64),
  versionNo: z.number().int().positive(),
});
export type WriteRef = z.infer<typeof WriteRef>;

/** The most versions one undo takes; a larger action is not undone (the header is left out). */
export const MAX_UNDO_WRITES = 1000;

export const UndoRequest = z.object({ writes: z.array(WriteRef).min(1).max(MAX_UNDO_WRITES) });
export type UndoRequest = z.infer<typeof UndoRequest>;

export const UndoResponse = z.object({
  /** The number of items set back. */
  items: z.number().int().nonnegative(),
});
export type UndoResponse = z.infer<typeof UndoResponse>;

/** Response header of every workspace write: the versions it wrote, `entity/id/versionNo` joined by commas. */
export const WRITES_HEADER = 'x-valmu-writes';

export function formatWrites(writes: readonly WriteRef[]): string {
  return writes.map((w) => `${w.entity}/${w.id}/${w.versionNo}`).join(',');
}

/** The versions of a `WRITES_HEADER` value; an empty list for a missing or malformed one. */
export function parseWrites(header: string | null | undefined): WriteRef[] {
  if (!header) return [];
  const out: WriteRef[] = [];
  for (const part of header.split(',')) {
    const [entity, id, versionNo] = part.split('/');
    const parsed = WriteRef.safeParse({ entity, id, versionNo: Number(versionNo) });
    if (!parsed.success) return [];
    out.push(parsed.data);
  }
  return out;
}

/** What a `summary_code` says (spec § 5 `AuditLog`); the client renders it in the viewer's language. */
export type SummaryCode =
  | { kind: 'create' }
  | { kind: 'update'; columns: string[] }
  | { kind: 'delete'; withEntity: string | null; withId: string | null }
  | { kind: 'restore' }
  | { kind: 'revert'; versionNo: number }
  | { kind: 'purge' }
  | { kind: 'unknown' };

export function parseSummaryCode(code: string): SummaryCode {
  if (code === 'create' || code === 'restore' || code === 'purge') return { kind: code };
  if (code === 'delete') return { kind: 'delete', withEntity: null, withId: null };
  if (code.startsWith('delete:with:')) {
    const rest = code.slice('delete:with:'.length);
    const colon = rest.indexOf(':');
    return colon > 0 ? { kind: 'delete', withEntity: rest.slice(0, colon), withId: rest.slice(colon + 1) } : { kind: 'delete', withEntity: null, withId: null };
  }
  if (code.startsWith('update:')) return { kind: 'update', columns: code.slice('update:'.length).split(',').filter(Boolean) };
  if (code.startsWith('revert:')) {
    const n = Number(code.slice('revert:'.length));
    if (Number.isInteger(n) && n >= 0) return { kind: 'revert', versionNo: n };
  }
  return { kind: 'unknown' };
}
