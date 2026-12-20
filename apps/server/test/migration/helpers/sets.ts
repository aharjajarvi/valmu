// Test-only migrations, appended to the app's real sets, and small helpers. Never part of the app.
// No vitest import here: the child process of interrupted.test.ts loads this file too.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { MIGRATIONS, type DatabaseKind, type Migration, type MigrationSet } from '@valmu/schema/migrations';
import { dumpDatabase, openDatabase, upgradeDatabase, type DatabaseDump } from '../../../src/db/index.ts';

export const NOW = '2026-01-15T09:00:00.000Z';
export const now = (): Date => new Date(NOW);

/** The app's head of each set. The test migrations below come right after it. */
export const HEAD = { instance: MIGRATIONS.instance.length, workspace: MIGRATIONS.workspace.length } as const;
/** The workspace version of `probeTable`; `probeWrites` is the one after. */
export const PROBE_VERSION = HEAD.workspace + 1;

/** Workspace head + 1: a table with rows, so later migrations have data to change. */
export const probeTable: Migration = {
  version: PROBE_VERSION,
  name: 'test-probe-table',
  statements: [
    'CREATE TABLE probe (id INTEGER PRIMARY KEY NOT NULL, label TEXT NOT NULL, amount_cents INTEGER NOT NULL) STRICT',
    "INSERT INTO probe (id, label, amount_cents) VALUES (1, 'åäö', 100), (2, 'emoji 🙂', 250), (3, 'kolme', 0)",
  ],
};

/** Workspace head + 2: writes rows and changes values, all declared. */
export const probeWrites: Migration = {
  version: PROBE_VERSION + 1,
  name: 'test-probe-writes',
  statements: [
    "INSERT INTO probe (id, label, amount_cents) VALUES (4, 'neljä', 400), (5, 'viisi', 500)",
    'UPDATE probe SET amount_cents = amount_cents + 1',
    "UPDATE workspace_settings SET name = name || ' (v3)'",
    'CREATE TABLE probe_extra (id INTEGER PRIMARY KEY NOT NULL, note TEXT) STRICT',
  ],
  changes: { probe: { rows: true }, workspace_settings: { columns: ['name'] } },
};

/** Instance head + 1: a new table with a row. */
export const instanceProbe: Migration = {
  version: HEAD.instance + 1,
  name: 'test-instance-probe',
  statements: [
    'CREATE TABLE instance_probe (id INTEGER PRIMARY KEY NOT NULL, label TEXT NOT NULL) STRICT',
    "INSERT INTO instance_probe (id, label) VALUES (1, 'instanssi')",
  ],
};

/** The app's set for `kind` with test migrations appended. */
export function extend(kind: DatabaseKind, ...extra: Migration[]): MigrationSet {
  return [...MIGRATIONS[kind], ...extra];
}

/** Named sets, so a child process can pick one by name. */
export const SETS: Record<string, { kind: DatabaseKind; set: MigrationSet }> = {
  'workspace-real': { kind: 'workspace', set: MIGRATIONS.workspace },
  'instance-real': { kind: 'instance', set: MIGRATIONS.instance },
  'workspace-v3': { kind: 'workspace', set: extend('workspace', probeTable, probeWrites) },
};

export function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function dumpFile(file: string): DatabaseDump {
  const db = openDatabase(file, { readOnly: true });
  try {
    return dumpDatabase(db);
  } finally {
    db.close();
  }
}

/** Creates a workspace database at `version` of `set`, with its settings row. */
export function makeWorkspaceDb(
  file: string,
  set: MigrationSet,
  version: number,
  settings = { workspaceId: 'W1', name: 'Työ', createdBy: 'U1' },
): void {
  const r = upgradeDatabase(file, { kind: 'workspace', migrations: set, target: Math.min(version, 1), now });
  r.db
    .prepare('INSERT INTO workspace_settings (id, workspace_id, name, created_at, created_by) VALUES (1, ?, ?, ?, ?)')
    .run(settings.workspaceId, settings.name, NOW, settings.createdBy);
  r.db.close();
  if (version > 1) {
    const up = upgradeDatabase(file, { kind: 'workspace', migrations: set, target: version, now });
    if (up.status !== 'migrated') throw new Error(`setup upgrade failed: ${up.problems.join('; ')}`);
    up.db.close();
  }
}

export function filesIn(dir: string): string[] {
  return readdirSync(dir).sort();
}
