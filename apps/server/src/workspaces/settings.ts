// The workspace settings row (spec § 3.1, `Workspace` of § 5) inside each workspace database:
// read it, create it, change it with optimistic locking (task T-007). The row is exempt from the
// seven common columns and from the audit log (D-025); its own `version` refuses a stale edit.
import {
  DEFAULT_ACCENT_COLOUR,
  DEFAULT_CURRENCY,
  DEFAULT_TIME_ZONE,
  DEFAULT_VAT_BASIS_POINTS,
  type FeatureKey,
  isFeatureKey,
  normaliseFeatures,
  toUtcTimestamp,
  type WorkspaceSettings,
} from '@valmu/schema';
import type { Db } from '../db/sqlite.ts';
import { WriteError } from '../entities/write-path.ts';

export const SETTINGS_TABLE = 'workspace_settings';

interface SettingsRow {
  workspace_id: string;
  name: string;
  created_at: string;
  accent_colour: string;
  sort_order: number;
  archived_at: string | null;
  capture_prefix: string | null;
  enabled_features_json: string;
  time_zone: string;
  currency: string;
  vat_basis_points: number;
  version: number;
  updated_at: string | null;
}

/** The enabled features stored in a settings row; unknown keys are left out (the invariant reports them). */
export function parseFeatures(json: string): FeatureKey[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  return Array.isArray(parsed) ? normaliseFeatures(parsed.filter(isFeatureKey)) : [];
}

export function readSettings(db: Db): WorkspaceSettings {
  const row = db.prepare(`SELECT * FROM ${SETTINGS_TABLE} WHERE id = 1`).get() as SettingsRow | undefined;
  if (!row) throw new Error('the workspace database has no settings row');
  return {
    id: row.workspace_id,
    name: row.name,
    accentColour: row.accent_colour,
    sortOrder: row.sort_order,
    archivedAt: row.archived_at,
    capturePrefix: row.capture_prefix,
    features: parseFeatures(row.enabled_features_json),
    timeZone: row.time_zone,
    currency: row.currency,
    vatBasisPoints: row.vat_basis_points,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The enabled optional features of the workspace (one small read per gated request). */
export function enabledFeatures(db: Db): FeatureKey[] {
  const json = db.prepare(`SELECT enabled_features_json FROM ${SETTINGS_TABLE} WHERE id = 1`).pluck().get() as string | undefined;
  return json === undefined ? [] : parseFeatures(json);
}

export interface NewSettings {
  workspaceId: string;
  name: string;
  createdBy: string;
  accentColour?: string | undefined;
  sortOrder: number;
  capturePrefix?: string | null | undefined;
  features: readonly FeatureKey[];
  timeZone?: string | undefined;
  currency?: string | undefined;
  vatBasisPoints?: number | undefined;
}

/** Writes the settings row of a new workspace database. */
export function insertSettings(db: Db, s: NewSettings, now: Date): void {
  db.prepare(
    `INSERT INTO ${SETTINGS_TABLE} (id, workspace_id, name, created_at, created_by, accent_colour, sort_order, archived_at,
       capture_prefix, enabled_features_json, time_zone, currency, vat_basis_points, version, updated_at, updated_by)
     VALUES (1, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 1, NULL, NULL)`,
  ).run(
    s.workspaceId,
    s.name,
    toUtcTimestamp(now),
    s.createdBy,
    s.accentColour ?? DEFAULT_ACCENT_COLOUR,
    s.sortOrder,
    s.capturePrefix ?? null,
    JSON.stringify(normaliseFeatures(s.features)),
    s.timeZone ?? DEFAULT_TIME_ZONE,
    s.currency ?? DEFAULT_CURRENCY,
    s.vatBasisPoints ?? DEFAULT_VAT_BASIS_POINTS,
  );
}

export interface SettingsPatch {
  name?: string | undefined;
  accentColour?: string | undefined;
  sortOrder?: number | undefined;
  capturePrefix?: string | null | undefined;
  features?: readonly FeatureKey[] | undefined;
  timeZone?: string | undefined;
  currency?: string | undefined;
  vatBasisPoints?: number | undefined;
  archived?: boolean | undefined;
}

/**
 * Changes the settings in one transaction. `expectedVersion` (when given) must be the stored
 * version, or nothing changes (`WriteError` `version-conflict` with the current settings). A patch
 * that changes no value writes nothing and keeps the version (the rule of D-025).
 */
export function updateSettings(
  db: Db,
  patch: SettingsPatch,
  options: { userId: string; now: Date; expectedVersion?: number },
): { settings: WorkspaceSettings; changed: boolean } {
  return db
    .transaction(() => {
      const before = readSettings(db);
      if (options.expectedVersion !== undefined && before.version !== options.expectedVersion) {
        throw new WriteError(
          'version-conflict',
          `the workspace settings are at version ${before.version}, the change was based on version ${options.expectedVersion}`,
          before,
        );
      }
      const stamp = toUtcTimestamp(options.now);
      const set = new Map<string, string | number | null>();
      const put = (column: string, next: string | number | null, current: string | number | null): void => {
        if (next !== current) set.set(column, next);
      };
      if (patch.name !== undefined) put('name', patch.name, before.name);
      if (patch.accentColour !== undefined) put('accent_colour', patch.accentColour, before.accentColour);
      if (patch.sortOrder !== undefined) put('sort_order', patch.sortOrder, before.sortOrder);
      if (patch.capturePrefix !== undefined) put('capture_prefix', patch.capturePrefix, before.capturePrefix);
      if (patch.features !== undefined) {
        put('enabled_features_json', JSON.stringify(normaliseFeatures(patch.features)), JSON.stringify(before.features));
      }
      if (patch.timeZone !== undefined) put('time_zone', patch.timeZone, before.timeZone);
      if (patch.currency !== undefined) put('currency', patch.currency, before.currency);
      if (patch.vatBasisPoints !== undefined) put('vat_basis_points', patch.vatBasisPoints, before.vatBasisPoints);
      if (patch.archived !== undefined && patch.archived !== (before.archivedAt !== null)) {
        set.set('archived_at', patch.archived ? stamp : null);
      }
      if (set.size === 0) return { settings: before, changed: false };
      const columns = [...set.keys()];
      db.prepare(
        `UPDATE ${SETTINGS_TABLE} SET ${columns.map((c) => `${c} = ?`).join(', ')}, version = version + 1, updated_at = ?, updated_by = ? WHERE id = 1`,
      ).run(...set.values(), stamp, options.userId);
      return { settings: readSettings(db), changed: true };
    })
    .immediate();
}
