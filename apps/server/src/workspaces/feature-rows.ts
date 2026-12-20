// Row counts per optional feature (task T-033, spec § 3.1: "Switching off a feature that has data
// shows the row count and asks for confirmation"). The server cannot know which tables belong to
// a feature, so each feature task registers how its rows are counted:
//
//   registerFeatureRowCounter('ideas', 'idea', (db) =>
//     db.prepare('SELECT count(*) FROM idea WHERE deleted_at IS NULL').pluck().get() as number);
//
// A feature with several tables registers one counter per table (each under its own name); the
// counts are added up. A feature without a counter has 0 rows. `GET /api/w/:workspaceId/feature-rows`
// (apps/server/src/api/routes.ts) answers the counts of every optional feature, on or off.
import { FEATURE_KEYS, type FeatureKey } from '@valmu/schema';
import type { Db } from '../db/sqlite.ts';

/** Counts a feature's live rows (soft-deleted rows are not counted) in one workspace database. */
export type FeatureRowCounter = (db: Db, workspaceId: string) => number;

const counters = new Map<FeatureKey, Map<string, FeatureRowCounter>>();

/**
 * Registers (or replaces) the counter `name` of `feature`. Call it where the feature registers its
 * routes. Registering the same name again replaces the counter, so a second app in one process
 * does not count twice.
 */
export function registerFeatureRowCounter(feature: FeatureKey, name: string, count: FeatureRowCounter): void {
  const byName = counters.get(feature) ?? new Map<string, FeatureRowCounter>();
  byName.set(name, count);
  counters.set(feature, byName);
}

/** The row count of every optional feature in one workspace database. */
export function countFeatureRows(db: Db, workspaceId: string): Record<FeatureKey, number> {
  const out = {} as Record<FeatureKey, number>;
  for (const feature of FEATURE_KEYS) {
    let n = 0;
    for (const count of counters.get(feature)?.values() ?? []) n += count(db, workspaceId);
    out[feature] = n;
  }
  return out;
}
