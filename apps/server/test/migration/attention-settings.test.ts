// Migration test of task T-021 (C7; spec § 12.2, § 12.3): workspace migration 0014-attention-settings
// adds the five thresholds of the rules engine to the settings row with every existing value
// unchanged; the columns enforce their ranges in the database; the new rule has an invariant whose
// test title is its text (spec § 12.8).
import path from 'node:path';
import { DEFAULT_ATTENTION_SETTINGS } from '@valmu/schema';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'attention-settings');
const RULE = INVARIANTS.find((i) => i.id === 'attention-settings');

function schema13(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 13, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: `Toiminimi "Ö'ljy" 🏠`, createdBy: 'U1' });
  return file;
}

describe('workspace migration 0014-attention-settings (T-021)', () => {
  it('is workspace migration 14 and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(14);
    expect(MIGRATION?.changes).toBeUndefined();
  });

  it('upgrades a schema-13 database: the settings row keeps every value and gets the defaults of spec § 7', () => {
    const file = schema13();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 14 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 13, 14, []]);
      expect(readStoredState(r.db).version).toBe(14);
      const row = r.db.prepare('SELECT * FROM workspace_settings').get() as Record<string, unknown>;
      expect(row).toMatchObject({
        priority_one_limit: DEFAULT_ATTENTION_SETTINGS.priorityOneLimit,
        waiting_nudge_days: DEFAULT_ATTENTION_SETTINGS.waitingNudgeDays,
        stale_days: DEFAULT_ATTENTION_SETTINGS.staleDays,
        due_soon_days: DEFAULT_ATTENTION_SETTINGS.dueSoonDays,
        attention_list_size: DEFAULT_ATTENTION_SETTINGS.attentionListSize,
        name: `Toiminimi "Ö'ljy" 🏠`,
      });
      expect([3, 14, 30, 7, 6]).toEqual([row['priority_one_limit'], row['waiting_nudge_days'], row['stale_days'], row['due_soon_days'], row['attention_list_size']]);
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

  it('the columns enforce their ranges: each end is accepted, one past it and NULL are refused', () => {
    const r = upgradeDatabase(schema13(), { kind: 'workspace', now, target: 14 });
    const set = (sql: string) => () => r.db.prepare(`UPDATE workspace_settings SET ${sql}`).run();
    try {
      const ranges: [string, number, number][] = [
        ['priority_one_limit', 1, 99],
        ['waiting_nudge_days', 1, 365],
        ['stale_days', 1, 3650],
        ['due_soon_days', 1, 365],
        ['attention_list_size', 1, 50],
      ];
      for (const [column, min, max] of ranges) {
        set(`${column} = ${min}`)();
        set(`${column} = ${max}`)();
        expect(set(`${column} = ${min - 1}`), column).toThrow(/CHECK constraint failed/);
        expect(set(`${column} = ${max + 1}`), column).toThrow(/CHECK constraint failed/);
        expect(set(`${column} = NULL`), column).toThrow(/NOT NULL constraint failed/);
      }
    } finally {
      r.db.close();
    }
  });

  it(RULE?.text ?? 'attention-settings', () => {
    const r = upgradeDatabase(schema13(), { kind: 'workspace', now, target: 14 });
    const check = () => checkInvariants({ kind: 'workspace', db: r.db }, RULE ? [RULE] : []).violations.map((v) => v.problem);
    try {
      expect(check()).toEqual([]);
      // A row written past the CHECKs (another tool, a damaged file): the invariant still reports it.
      r.db.pragma('ignore_check_constraints = ON');
      // (The table is STRICT, so a value that is not a whole number cannot be stored at all.)
      r.db.prepare('UPDATE workspace_settings SET priority_one_limit = 0, stale_days = 3651, attention_list_size = 51').run();
      expect(check()).toEqual(['priority_one_limit 0 is not a whole number 1-99', 'stale_days 3651 is not a whole number 1-3650', 'attention_list_size 51 is not a whole number 1-50']);
    } finally {
      r.db.close();
    }
  });
});
