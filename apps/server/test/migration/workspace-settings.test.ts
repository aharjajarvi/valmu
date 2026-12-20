// Migration tests of task T-007 (C7, spec § 12.2): instance migration 0002 (local user, user
// settings) and workspace migration 0003 (workspace settings). Each upgrades a database of the
// previous version with data, keeps every row, and adds its constraints.
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { describe, expect, it } from 'vitest';
import { listTables, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const LOCAL_USER = MIGRATIONS.instance.find((m) => m.name === 'local-user-and-user-settings');
const SETTINGS = MIGRATIONS.workspace.find((m) => m.name === 'workspace-settings');

describe('instance migration 0002-local-user-and-user-settings (T-007)', () => {
  function upgradedFromV1() {
    const file = path.join(tempDir(), 'instance.db');
    const v1 = upgradeDatabase(file, { kind: 'instance', now, target: 1 });
    v1.db.exec(`INSERT INTO user (id, name, created_at) VALUES ('U1', 'Åsa Öhman', '${NOW}'), ('U2', 'Testi 🙂', '${NOW}');
      INSERT INTO workspace (id, dir, registered_at) VALUES ('W1', 'W1', '${NOW}');
      INSERT INTO membership (user_id, workspace_id, role) VALUES ('U1', 'W1', 'owner'), ('U2', 'W1', 'viewer');`);
    v1.db.close();
    const before = dumpFile(file);
    // No data directory in the context: the registry's W1 has no file here, and the
    // workspace-files invariant is not what this test checks.
    const r = upgradeDatabase(file, { kind: 'instance', now, target: LOCAL_USER?.version ?? 0 });
    return { r, before };
  }

  it('is instance migration 2 and declares no change to existing content', () => {
    expect(LOCAL_USER?.version).toBe(2);
    expect(LOCAL_USER?.changes).toBeUndefined();
  });

  it('upgrades a schema-1 instance database: users, registry and memberships unchanged; the new tables exist and are empty', () => {
    const { r, before } = upgradedFromV1();
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 1, 2, []]);
      expect(readStoredState(r.db).version).toBe(2);
      expect(listTables(r.db).map((t) => t.name)).toEqual(['instance_settings', 'membership', 'schema_migration', 'user', 'user_setting', 'workspace']);
      expect(r.db.prepare('SELECT count(*) FROM instance_settings').pluck().get()).toBe(0);
      expect(r.db.prepare('SELECT count(*) FROM user_setting').pluck().get()).toBe(0);
    } finally {
      r.db.close();
    }
    const after = dumpFile(r.file);
    for (const t of ['user', 'workspace', 'membership']) expect(after.tables[t], t).toEqual(before.tables[t]);
  });

  it('the new tables enforce their rules: one instance_settings row naming a real user; user_setting language, theme and a JSON object of key bindings', () => {
    const file = path.join(tempDir(), 'instance.db');
    const r = upgradeDatabase(file, { kind: 'instance', now });
    const db = r.db;
    try {
      db.prepare(`INSERT INTO user (id, name, created_at) VALUES ('U1', 'Åsa', '${NOW}')`).run();
      expect(() => db.prepare(`INSERT INTO instance_settings (id, local_user_id, created_at) VALUES (1, 'ghost', '${NOW}')`).run()).toThrow(
        /FOREIGN KEY constraint failed/,
      );
      db.prepare(`INSERT INTO instance_settings (id, local_user_id, created_at) VALUES (1, 'U1', '${NOW}')`).run();
      expect(() => db.prepare(`INSERT INTO instance_settings (id, local_user_id, created_at) VALUES (2, 'U1', '${NOW}')`).run()).toThrow(
        /CHECK constraint failed/,
      );
      const setting = (language: string | null, theme: string, keys: string) =>
        db.prepare('INSERT OR REPLACE INTO user_setting (user_id, language, theme, key_bindings_json, updated_at) VALUES (?, ?, ?, ?, ?)').run('U1', language, theme, keys, NOW);
      setting(null, 'system', '{}');
      setting('fi', 'dark', '{"a":"Alt+Shift+1"}');
      expect(() => setting('sv', 'dark', '{}')).toThrow(/CHECK constraint failed/);
      expect(() => setting('en', 'blue', '{}')).toThrow(/CHECK constraint failed/);
      expect(() => setting('en', 'light', '[]')).toThrow(/CHECK constraint failed/);
      expect(() => db.prepare(`INSERT INTO user_setting (user_id, theme, key_bindings_json, updated_at) VALUES ('ghost', 'light', '{}', '${NOW}')`).run()).toThrow(
        /FOREIGN KEY constraint failed/,
      );
    } finally {
      db.close();
    }
  });
});

describe('workspace migration 0003-workspace-settings (T-007)', () => {
  function upgradedFromV2() {
    const file = path.join(tempDir(), 'data.db');
    makeWorkspaceDb(file, MIGRATIONS.workspace, 2, { workspaceId: 'W1', name: `Toiminimi "Ö'ljy" 🏠`, createdBy: 'U1' });
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: SETTINGS?.version ?? 0 });
    return { r, before };
  }

  it('is workspace migration 3 and declares no change to existing content', () => {
    expect(SETTINGS?.version).toBe(3);
    expect(SETTINGS?.changes).toBeUndefined();
  });

  it('upgrades a schema-2 database: the settings row keeps its values and gets the defaults', () => {
    const { r, before } = upgradedFromV2();
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 2, 3, []]);
      const row = r.db.prepare('SELECT * FROM workspace_settings').get();
      expect(row).toEqual({
        id: 1,
        workspace_id: 'W1',
        name: `Toiminimi "Ö'ljy" 🏠`,
        created_at: NOW,
        created_by: 'U1',
        accent_colour: '#3b6ea5',
        sort_order: 0,
        archived_at: null,
        capture_prefix: null,
        enabled_features_json: '[]',
        time_zone: 'Europe/Helsinki',
        currency: 'EUR',
        vat_basis_points: 2550,
        version: 1,
        updated_at: null,
        updated_by: null,
      });
    } finally {
      r.db.close();
    }
    const after = dumpFile(r.file);
    for (const t of ['container', 'audit_log']) expect(after.tables[t], t).toEqual(before.tables[t]);
  });

  it('the new columns enforce their rules: #rrggbb colour, ISO currency, VAT 0-10000, a JSON array of features, version 1 or more', () => {
    const { r } = upgradedFromV2();
    const db = r.db;
    try {
      const set = (sql: string) => () => db.prepare(`UPDATE workspace_settings SET ${sql}`).run();
      set("accent_colour = '#00ff7f', currency = 'SEK', vat_basis_points = 0, enabled_features_json = '[\"ideas\"]'")();
      expect(set("accent_colour = '#00FF7F'")).toThrow(/CHECK constraint failed/);
      expect(set("accent_colour = 'green'")).toThrow(/CHECK constraint failed/);
      expect(set("currency = 'eur'")).toThrow(/CHECK constraint failed/);
      expect(set('vat_basis_points = 10001')).toThrow(/CHECK constraint failed/);
      expect(set('vat_basis_points = -1')).toThrow(/CHECK constraint failed/);
      expect(set("enabled_features_json = '{}'")).toThrow(/CHECK constraint failed/);
      expect(set("enabled_features_json = 'ideas'")).toThrow(/CHECK constraint failed/);
      expect(set('version = 0')).toThrow(/CHECK constraint failed/);
    } finally {
      db.close();
    }
  });
});
