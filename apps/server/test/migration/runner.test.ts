// The migration runner (T-004 O1): forward-only, numbered, checksum of each applied migration
// stored; one runner for the instance database and every workspace database.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { MIGRATIONS, type Migration } from '@valmu/schema/migrations';
import { SCHEMA_VERSION } from '@valmu/schema';
import { seedDataDirectory } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import {
  INSTANCE_DB_FILE,
  migrationChecksum,
  MigrationError,
  openDataDirectory,
  openDatabase,
  readStoredState,
  upgradeDatabase,
  validateMigrationSet,
} from '../../src/db/index.ts';
import { dumpFile, extend, filesIn, HEAD, instanceProbe, makeWorkspaceDb, NOW, now, PROBE_VERSION, probeTable, sha256File } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

describe('migration runner', () => {
  it('SCHEMA_VERSION is the newest migration of each set, and each set is numbered 1, 2, 3…', () => {
    expect(SCHEMA_VERSION).toEqual({
      instance: MIGRATIONS.instance.length,
      workspace: MIGRATIONS.workspace.length,
    });
    validateMigrationSet('instance', MIGRATIONS.instance);
    validateMigrationSet('workspace', MIGRATIONS.workspace);
    expect(() => validateMigrationSet('workspace', [{ ...probeTable, version: 2 }])).toThrow(/without gaps/);
  });

  it('creates a new database with every migration and stores the checksum of each', () => {
    const file = path.join(tempDir(), 'data.db');
    const r = upgradeDatabase(file, { kind: 'workspace', now });
    expect(r.status).toBe('created');
    expect(r.to).toBe(SCHEMA_VERSION.workspace);
    const state = readStoredState(r.db);
    r.db.close();
    expect(state.applied.map((a) => [a.version, a.name, a.checksum, a.appliedAt, a.verifiedAt])).toEqual(
      MIGRATIONS.workspace.map((m) => [m.version, m.name, migrationChecksum(m), NOW, NOW]),
    );
  });

  it('the checksum covers statements, name and declared changes, not formatting of the file', () => {
    const base = migrationChecksum(probeTable);
    expect(migrationChecksum({ ...probeTable })).toBe(base);
    expect(migrationChecksum({ ...probeTable, statements: [...probeTable.statements, 'SELECT 1'] })).not.toBe(base);
    expect(migrationChecksum({ ...probeTable, name: 'other' })).not.toBe(base);
    expect(migrationChecksum({ ...probeTable, changes: { probe: { rows: true } } })).not.toBe(base);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
  });

  it('C1: a migration whose content changed after it was applied stops with a clear message and writes nothing', () => {
    const dir = tempDir();
    const file = path.join(dir, 'data.db');
    makeWorkspaceDb(file, extend('workspace', probeTable), PROBE_VERSION);
    const before = sha256File(file);
    const filesBefore = filesIn(dir);
    const edited: Migration = { ...probeTable, statements: [probeTable.statements[0] ?? '', "INSERT INTO probe VALUES (1, 'x', 1)"] };
    let error: unknown;
    try {
      upgradeDatabase(file, { kind: 'workspace', migrations: extend('workspace', edited), now });
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(MigrationError);
    expect((error as MigrationError).code).toBe('checksum-mismatch');
    expect((error as MigrationError).message).toContain(`Migration workspace/${String(PROBE_VERSION).padStart(4, '0')}-test-probe-table.ts changed after it was applied`);
    expect((error as MigrationError).message).toContain('Restore the original file and put the change in a new migration');
    expect(sha256File(file)).toBe(before);
    expect(filesIn(dir)).toEqual(filesBefore);
  });

  it('C1: the start of the data directory stops when a workspace migration changed', () => {
    const dir = tempDir();
    seedDataDirectory(dir, { seed: 1, clock: NOW });
    const changed = { ...MIGRATIONS.workspace[0], statements: ['CREATE TABLE workspace_settings (id INTEGER PRIMARY KEY)'] } as Migration;
    expect(() => openDataDirectory(dir, { now, migrations: { workspace: [changed, ...MIGRATIONS.workspace.slice(1)] } })).toThrow(
      /Migration workspace\/0001-initial\.ts changed after it was applied/,
    );
  });

  it('downgrade guard: an older app refuses a newer database and leaves the file untouched (hash unchanged)', () => {
    const dir = tempDir();
    const file = path.join(dir, 'data.db');
    makeWorkspaceDb(file, extend('workspace', probeTable), PROBE_VERSION);
    const before = sha256File(file);
    const filesBefore = filesIn(dir);
    expect(() => upgradeDatabase(file, { kind: 'workspace', now })).toThrow(
      expect.objectContaining({ code: 'newer-database', message: expect.stringContaining(`has schema version ${PROBE_VERSION}, but this app knows only versions up to ${HEAD.workspace}`) }),
    );
    expect(sha256File(file)).toBe(before);
    expect(filesIn(dir)).toEqual(filesBefore);
  });

  it('idempotence: running the migrator twice changes nothing', () => {
    const dir = tempDir();
    seedDataDirectory(dir, { seed: 1, clock: NOW });
    const set = { instance: extend('instance', instanceProbe), workspace: extend('workspace', probeTable) };
    const first = openDataDirectory(dir, { now, migrations: set });
    const files = first.workspaces.map((w) => w.result?.file ?? '');
    first.close();
    const hashes = [path.join(dir, INSTANCE_DB_FILE), ...files].map(sha256File);
    const dumps = [path.join(dir, INSTANCE_DB_FILE), ...files].map(dumpFile);
    const listing = filesIn(dir);
    const second = openDataDirectory(dir, { now, migrations: set });
    expect([second.instance.status, ...second.workspaces.map((w) => w.result?.status)]).toEqual(['current', 'current', 'current']);
    second.close();
    expect([path.join(dir, INSTANCE_DB_FILE), ...files].map(sha256File)).toEqual(hashes);
    expect([path.join(dir, INSTANCE_DB_FILE), ...files].map(dumpFile)).toEqual(dumps);
    expect(filesIn(dir)).toEqual(listing);
  });

  it('C2: the instance database and every workspace database are migrated by the same runner', () => {
    const dir = tempDir();
    const seeded = seedDataDirectory(dir, { seed: 1, clock: NOW });
    const events: { event: string; kind: unknown; file: unknown }[] = [];
    const state = openDataDirectory(dir, {
      now,
      migrations: { instance: extend('instance', instanceProbe), workspace: extend('workspace', probeTable) },
      onEvent: (event, fields) => events.push({ event, kind: fields['kind'], file: fields['file'] }),
    });
    try {
      const results = [state.instance, ...state.workspaces.map((w) => w.result)];
      expect(results.map((r) => [r?.kind, r?.status, r?.from, r?.to])).toEqual([
        ['instance', 'migrated', HEAD.instance, HEAD.instance + 1],
        ['workspace', 'migrated', HEAD.workspace, PROBE_VERSION],
        ['workspace', 'migrated', HEAD.workspace, PROBE_VERSION],
      ]);
      expect(state.workspaces.map((w) => w.id)).toEqual(seeded.workspaces.map((w) => w.id).sort());
      // Each database went through the same sequence: snapshot, rehearsal, migrated.
      for (const r of results) {
        const own = events.filter((e) => e.file === r?.file && e.kind === r?.kind).map((e) => e.event);
        expect(own).toEqual(['start', 'snapshot', 'rehearsal-passed', 'migrated']);
        expect(existsSync(r?.snapshot ?? '')).toBe(true);
        expect(path.dirname(r?.snapshot ?? '')).toBe(path.dirname(r?.file ?? ''));
        expect(readStoredState(r?.db ?? openDatabase(':memory:')).applied.every((a) => a.verifiedAt === NOW)).toBe(true);
      }
      expect(state.invariants.ok).toBe(true);
      expect(state.invariants.checked).toBeGreaterThan(0);
    } finally {
      state.close();
    }
  });
});
