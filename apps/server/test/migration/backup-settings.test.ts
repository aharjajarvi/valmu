// Migration test of task T-029 (C8; spec § 12.2, § 12.3): workspace migration
// 0012-backup-and-export-settings adds three columns to the settings row with every existing value
// unchanged; the columns enforce their rules in the database; the new rule has an invariant whose
// test title is its text (spec § 12.8).
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'backup-and-export-settings');
const RULE = INVARIANTS.find((i) => i.id === 'backup-settings');

function schema11(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 11, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: `Toiminimi "Ö'ljy" 🏠`, createdBy: 'U1' });
  return file;
}

describe('workspace migration 0012-backup-and-export-settings (T-029)', () => {
  it('is workspace migration 12 and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(12);
    expect(MIGRATION?.changes).toBeUndefined();
  });

  it('upgrades a schema-11 database: the settings row keeps every value and gets no backup folder, no export folder and the export off', () => {
    const file = schema11();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 12 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 11, 12, []]);
      expect(readStoredState(r.db).version).toBe(12);
      const row = r.db.prepare('SELECT * FROM workspace_settings').get() as Record<string, unknown>;
      expect(row).toMatchObject({ backup_dir: null, export_dir: null, export_enabled: 0, name: `Toiminimi "Ö'ljy" 🏠` });
      expect(r.invariants.violations).toEqual([]);
    } finally {
      r.db.close();
    }
    const after = dumpFile(file);
    const columns = before.tables['workspace_settings']?.columns ?? [];
    const kept = (after.tables['workspace_settings']?.rows ?? []).map((row) => row.slice(0, columns.length));
    expect(kept).toEqual(before.tables['workspace_settings']?.rows);
    for (const t of Object.keys(before.tables).filter((t) => t !== 'workspace_settings' && t !== 'schema_migration')) expect(after.tables[t], t).toEqual(before.tables[t]);
  });

  it('the columns enforce their rules: a folder of 1-1000 characters or none, the export switch 0 or 1', () => {
    const r = upgradeDatabase(schema11(), { kind: 'workspace', now, target: 12 });
    const set = (sql: string) => () => r.db.prepare(`UPDATE workspace_settings SET ${sql}`).run();
    try {
      set("backup_dir = 'D:\\Varmuuskopiot', export_dir = '/srv/export', export_enabled = 1")();
      expect(set("backup_dir = ''")).toThrow(/CHECK constraint failed/);
      expect(set("export_dir = ''")).toThrow(/CHECK constraint failed/);
      expect(set('export_enabled = 2')).toThrow(/CHECK constraint failed/);
      expect(set('export_enabled = NULL')).toThrow(/NOT NULL constraint failed/);
    } finally {
      r.db.close();
    }
  });

  it(RULE?.text ?? 'backup-settings', () => {
    const r = upgradeDatabase(schema11(), { kind: 'workspace', now, target: 12 });
    const check = () => checkInvariants({ kind: 'workspace', db: r.db }, RULE ? [RULE] : []).violations.map((v) => v.problem);
    const set = (sql: string) => r.db.prepare(`UPDATE workspace_settings SET ${sql}`).run();
    try {
      expect(check()).toEqual([]);
      // Both path forms pass on every platform: a workspace moved between Windows and Linux stays valid.
      set("backup_dir = 'C:\\Users\\a\\OneDrive\\Valmu', export_dir = '/home/a/export', export_enabled = 1");
      expect(check()).toEqual([]);
      set("backup_dir = '\\\\palvelin\\jako\\valmu'");
      expect(check()).toEqual([]);
      set("backup_dir = 'relative\\folder', export_dir = 'export'");
      expect(check()).toEqual(['backup_dir is not an absolute path', 'export_dir is not an absolute path']);
      set('export_dir = NULL');
      expect(check()).toEqual(['backup_dir is not an absolute path', 'the export is on without an export folder']);
    } finally {
      r.db.close();
    }
  });
});
