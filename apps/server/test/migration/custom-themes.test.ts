// Migration test of task T-067 (C6; spec § 12.2, § 12.3): instance migration 0004-custom-themes adds the
// table of custom themes and a column to the user settings, with every existing setting unchanged; the
// tables enforce their rules; the new rule has an invariant whose test title is its text (spec § 12.8).
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, upgradeDatabase, type Db } from '../../src/db/index.ts';
import { dumpFile, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.instance.find((m) => m.name === 'custom-themes');
const RULE = INVARIANTS.find((i) => i.id === 'custom-themes');

/** A schema-3 instance database with two users, each with settings of their own. */
function schema3(): string {
  const file = path.join(tempDir(), 'instance.db');
  const v3 = upgradeDatabase(file, { kind: 'instance', now, target: 3 });
  v3.db.exec(`INSERT INTO user (id, name, created_at) VALUES ('U1', 'Åsa Öhman', '${NOW}'), ('U2', 'Testi 🙂', '${NOW}');
    INSERT INTO user_setting (user_id, language, theme, key_bindings_json, updated_at) VALUES
      ('U1', 'fi', 'dark', '{"goto.tasks":"q"}', '${NOW}'), ('U2', NULL, 'system', '{}', '${NOW}');`);
  v3.db.close();
  return file;
}

function insert(db: Db, id: string, change: Partial<Record<string, string>> = {}): void {
  const row = { user_id: 'U1', name: `Teema ${id}`, base: 'dark', background: '#10201a', panel: '#182b23', line: '#2f4a3e', text: '#e6f2ec', secondary_text: '#9db8ab', ...change };
  db.prepare(
    `INSERT INTO custom_theme (id, user_id, name, base, background, panel, line, text, secondary_text, created_at, updated_at)
     VALUES (?, @user_id, @name, @base, @background, @panel, @line, @text, @secondary_text, '${NOW}', '${NOW}')`,
  ).run(id, row);
}

describe('instance migration 0004-custom-themes (T-067)', () => {
  it('is instance migration 4 and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(4);
    expect(MIGRATION?.changes).toBeUndefined();
  });

  it('C6: upgrades a schema-3 database: every user keeps their settings and has no custom theme', () => {
    const file = schema3();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'instance', now, target: 4 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 3, 4, []]);
      expect(r.db.prepare('SELECT count(*) FROM custom_theme').pluck().get()).toBe(0);
      expect(r.db.prepare('SELECT DISTINCT custom_theme_id FROM user_setting').pluck().all()).toEqual([null]);
      expect(r.invariants.violations).toEqual([]);
    } finally {
      r.db.close();
    }
    const after = dumpFile(file);
    const width = before.tables['user_setting']?.columns.length ?? 0;
    expect(before.tables['user_setting']?.rows).toHaveLength(2);
    expect((after.tables['user_setting']?.rows ?? []).map((row) => row.slice(0, width))).toEqual(before.tables['user_setting']?.rows);
    for (const t of Object.keys(before.tables).filter((t) => t !== 'user_setting' && t !== 'schema_migration')) expect(after.tables[t], t).toEqual(before.tables[t]);
  });

  it('the table enforces its rules: a trimmed name, a base, colours #rrggbb in lower case, a real user; a deleted theme is no longer in use', () => {
    const r = upgradeDatabase(schema3(), { kind: 'instance', now, target: 4 });
    const { db } = r;
    db.pragma('foreign_keys = ON');
    try {
      insert(db, 'A');
      for (const bad of [{ name: '' }, { name: ' x' }, { name: 'x'.repeat(81) }, { base: 'system' }, { text: '#FFFFFF' }, { line: 'red' }, { panel: '#12345' }, { background: '#12345g' }]) {
        expect(() => insert(db, 'B', bad), JSON.stringify(bad)).toThrow(/CHECK constraint failed/);
      }
      expect(() => insert(db, 'B', { user_id: 'ghost' })).toThrow(/FOREIGN KEY constraint failed/);
      expect(() => insert(db, 'B', { name: 'Teema A' })).toThrow(/UNIQUE constraint failed/);
      expect(() => db.prepare("UPDATE user_setting SET custom_theme_id = 'ghost' WHERE user_id = 'U1'").run()).toThrow(/FOREIGN KEY constraint failed/);
      db.prepare("UPDATE user_setting SET custom_theme_id = 'A' WHERE user_id = 'U1'").run();
      db.prepare("DELETE FROM custom_theme WHERE id = 'A'").run();
      expect(db.prepare("SELECT theme, custom_theme_id FROM user_setting WHERE user_id = 'U1'").get()).toEqual({ theme: 'dark', custom_theme_id: null });
    } finally {
      db.close();
    }
  });

  it(RULE?.text ?? 'custom-themes', () => {
    const r = upgradeDatabase(schema3(), { kind: 'instance', now, target: 4 });
    const { db } = r;
    const check = () => checkInvariants({ kind: 'instance', db }, RULE ? [RULE] : []).violations.map((v) => v.problem);
    try {
      insert(db, 'A', { name: 'Yö' });
      insert(db, 'B', { name: 'yö', user_id: 'U2', base: 'light' });
      db.prepare("UPDATE user_setting SET custom_theme_id = 'A' WHERE user_id = 'U1'").run();
      expect(check()).toEqual([]);
      // Damage that the constraints of the table would refuse.
      db.pragma('ignore_check_constraints = ON');
      db.pragma('foreign_keys = OFF');
      insert(db, 'C', { name: 'YÖ' });
      db.prepare("UPDATE custom_theme SET text = 'red', base = 'blue' WHERE id = 'B'").run();
      db.prepare("UPDATE user_setting SET theme = 'light' WHERE user_id = 'U1'").run();
      db.prepare("UPDATE user_setting SET custom_theme_id = 'A' WHERE user_id = 'U2'").run();
      expect(check()).toEqual([
        'custom_theme B: base blue is not light or dark',
        'custom_theme B: text red is not a colour #rrggbb',
        'custom_theme C: another theme of the user has the same name',
        'user_setting U1: theme light is not the base of the custom theme A',
        'user_setting U2: A is not a theme of the user',
      ]);
    } finally {
      db.close();
    }
  });
});
