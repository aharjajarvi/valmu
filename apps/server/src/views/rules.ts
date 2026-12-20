// The rules of saved views (task T-019; spec UC26, § 5 `SavedView`): the built-in views of a
// workspace, which views a user sees, and the warning of a filter that names something deleted.
import {
  BUILTIN_VIEW_KEYS,
  builtinDefinition,
  type BuiltinViewKey,
  placeRank,
  type SavedView,
  ViewDefinition,
  type ViewWarning,
} from '@valmu/schema';
import type { Db } from '../db/sqlite.ts';
import { createEntity, type EntityRow, getEntity, savedViewEntity, updateEntity, type WriteContext } from '../entities/index.ts';
import { sitesEnabled } from '../sites/rules.ts';

export type ViewRow = EntityRow<typeof savedViewEntity.table>;

/** Built-in views first, in the order of spec UC26, then the others in their manual order. */
const VIEW_ORDER = `ORDER BY CASE builtin_key ${BUILTIN_VIEW_KEYS.map((k, i) => `WHEN '${k}' THEN ${i}`).join(' ')} ELSE ${BUILTIN_VIEW_KEYS.length} END, rank, id`;

/** The live views of the Tasks screen that `userId` sees: the user's own and the shared ones. */
export function visibleViews(db: Db, userId: string): ViewRow[] {
  const ids = db
    .prepare(`SELECT id FROM saved_view WHERE deleted_at IS NULL AND screen = 'tasks' AND (owner_user_id = ? OR shared = 1) ${VIEW_ORDER}`)
    .pluck()
    .all(userId) as string[];
  return ids.flatMap((id) => getEntity(db, savedViewEntity, id) ?? []);
}

/** Every live view of the workspace in its order (for the place of a new one). */
function allLiveViews(db: Db): ViewRow[] {
  const ids = db.prepare(`SELECT id FROM saved_view WHERE deleted_at IS NULL ${VIEW_ORDER}`).pluck().all() as string[];
  return ids.flatMap((id) => getEntity(db, savedViewEntity, id) ?? []);
}

/**
 * The rank of a view placed last (call in a batch): when no rank fits, the other views get new ranks
 * first, each through the write path (the rank rewrite of D-033).
 */
export function lastViewRank(ctx: WriteContext): string {
  const views = allLiveViews(ctx.db);
  const placed = placeRank(
    views.map((v) => v.rank),
    views.length,
  );
  placed.rewrite?.forEach((rank, i) => {
    const v = views[i];
    if (v && v.rank !== rank) updateEntity(ctx, savedViewEntity, v.id, { rank }, { expectedVersion: v.version, merge: false });
  });
  return placed.rank;
}

/**
 * Gives the workspace the built-in views it lacks (spec UC26: "Built-in views ship with every
 * workspace"), through the write path; call in a batch. They are shared with the workspace and owned
 * by the user whose action created them; their name is null, so it is rendered in the viewer's
 * language (spec § 6.2). A built-in view is never deleted, so one that exists (live or not) is kept.
 * Returns how many were created.
 */
export function ensureBuiltinViews(ctx: WriteContext): number {
  let created = 0;
  for (const key of BUILTIN_VIEW_KEYS) {
    const exists = ctx.db.prepare('SELECT 1 FROM saved_view WHERE builtin_key = ?').get(key);
    if (exists) continue;
    createEntity(ctx, savedViewEntity, {
      name: null,
      screen: 'tasks',
      ownerUserId: ctx.userId,
      shared: 1,
      pinned: 0,
      onOverview: 0,
      rank: lastViewRank(ctx),
      definitionJson: JSON.stringify(builtinDefinition(key)),
      builtinKey: key,
    });
    created++;
  }
  return created;
}

/** The stored definition; a value the schema does not accept (an invariant failure) reads as the empty view of the built-in default. */
export function definitionOf(row: ViewRow): ViewDefinition {
  try {
    const parsed = ViewDefinition.safeParse(JSON.parse(row.definitionJson));
    if (parsed.success) return parsed.data;
  } catch {
    // Not JSON: the database CHECK prevents it; fall through.
  }
  return builtinDefinition((row.builtinKey ?? 'my-tasks') as BuiltinViewKey);
}

function live(db: Db, table: 'container' | 'person' | 'tag' | 'site', id: string): boolean {
  return db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND deleted_at IS NULL`).get(id) !== undefined;
}

/**
 * Spec UC26: "Filters referring to a deleted project, tag or person show a warning on the view
 * instead of silently returning nothing." Each project, area, person, tag or site a filter names that
 * is missing or in the trash; sites only while the feature `sites` is on (their filter is ignored otherwise).
 */
export function viewWarnings(db: Db, definition: ViewDefinition): ViewWarning[] {
  const f = definition.filters;
  const out: ViewWarning[] = [];
  for (const id of f.containerIds ?? []) if (!live(db, 'container', id)) out.push({ kind: 'container', id });
  for (const id of f.ownerIds ?? []) if (id !== null && !live(db, 'person', id)) out.push({ kind: 'person', id });
  for (const id of f.tagIds ?? []) if (!live(db, 'tag', id)) out.push({ kind: 'tag', id });
  if (sitesEnabled(db)) for (const id of f.siteIds ?? []) if (id !== null && !live(db, 'site', id)) out.push({ kind: 'site', id });
  return out;
}

export function toView(db: Db, row: ViewRow): SavedView {
  const definition = definitionOf(row);
  return {
    id: row.id,
    name: row.name ?? null,
    builtinKey: (row.builtinKey ?? null) as SavedView['builtinKey'],
    screen: 'tasks',
    shared: row.shared === 1,
    pinned: row.pinned === 1,
    definition,
    rank: row.rank,
    version: row.version,
    warnings: viewWarnings(db, definition),
  };
}
