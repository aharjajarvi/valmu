// Migration test of workspace migration 0008-sites-and-locations (task T-013 C6; spec § 12.2): a
// schema-7 database with a project and tasks upgrades to it with every existing value unchanged; the
// new columns start empty (no site, no presence needed); the new tables and the rebuilt task table
// enforce their rules in the database itself, not only through the API.
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, listTables, openDatabase, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'sites-and-locations');
const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const COMMON = (id: string) => `'${id}', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
const WORKSPACE_ID = '01KF0E44M0WSRANDQMPARTXYZ7';
const PROJECT = '01KF0E44M0C0000000000000A1';
const TASK_TODO = '01KF0E44M0T0000000000000A1';
const TASK_DONE = '01KF0E44M0T0000000000000A2';
const SITE = '01KF0E44M0S0000000000000A1';
const SITE_2 = '01KF0E44M0S0000000000000A2';
const LOCATION = '01KF0E44M0L0000000000000A1';

function audit(db: ReturnType<typeof openDatabase>, id: string, entity: string, entityId: string, containerId: string | null): void {
  db.prepare(
    `INSERT INTO audit_log (${COMMON_COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES ('${id}', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, ?, ?, ?, 1, 'U1', NULL, '${NOW}', '${NOW}', 'create', '{}', 'create')`,
  ).run(entity, entityId, containerId);
}

/** A schema-7 database with a project and two tasks (to do with an owner-less row, done). */
function schema7(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 7, { workspaceId: WORKSPACE_ID, name: 'Työ', createdBy: 'U1' });
  const db = openDatabase(file);
  db.prepare(`INSERT INTO container (${COMMON_COLUMNS}, kind, name, rank, status) VALUES (${COMMON(PROJECT)}, 'project', 'Energiamittaus', 'i', 'active')`).run();
  audit(db, '01KF0E44M0C0000000000000AA', 'container', PROJECT, PROJECT);
  const task = db.prepare(
    `INSERT INTO task (${COMMON_COLUMNS}, container_id, parent_task_id, rank, title, body_md, status, priority, due_date, start_date, done_at, source_ref)
     VALUES (?, '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, ?, NULL, ?, 'åäö "Ö" 🧪', '## Teksti', ?, 1, '2026-02-01', NULL, ?, NULL)`,
  );
  db.transaction(() => {
    task.run(TASK_TODO, PROJECT, 'a', 'todo', null);
    audit(db, '01KF0E44M0Q0000000000000A1', 'task', TASK_TODO, PROJECT);
    task.run(TASK_DONE, PROJECT, 'b', 'done', NOW);
    audit(db, '01KF0E44M0Q0000000000000A2', 'task', TASK_DONE, PROJECT);
  })();
  db.close();
  return file;
}

function migrated(): ReturnType<typeof upgradeDatabase> {
  const r = upgradeDatabase(schema7(), { kind: 'workspace', now, target: 8 });
  expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 7, 8, []]);
  return r;
}

describe('workspace migration 0008-sites-and-locations (T-013)', () => {
  it('is workspace migration 8, adds site and location, rebuilds task, adds the default site of a project, and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(8);
    expect(MIGRATION?.changes).toBeUndefined();
  });

  it('upgrades a schema-7 database: every existing value is unchanged, no task has a site or needs presence, the invariants hold', () => {
    const file = schema7();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 8 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 7, 8, []]);
      expect(readStoredState(r.db).version).toBe(8);
      expect(listTables(r.db).map((t) => t.name)).toEqual(expect.arrayContaining(['site', 'location', 'task', 'container']));
      expect(r.db.prepare('SELECT id, site_id, needs_presence FROM task ORDER BY id').all()).toEqual([
        { id: TASK_TODO, site_id: null, needs_presence: 0 },
        { id: TASK_DONE, site_id: null, needs_presence: 0 },
      ]);
      expect(r.db.prepare('SELECT site_id FROM container ORDER BY id').pluck().all()).toEqual([null, null]);
      expect(r.invariants.violations).toEqual([]);
      const ours = INVARIANTS.filter((i) => ['site-codes', 'site-references', 'task-container', 'subtasks', 'waiting-on'].includes(i.id));
      expect(checkInvariants({ kind: 'workspace', db: r.db }, ours)).toEqual({ checked: 5, violations: [] });
      const indexes = r.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'task' AND sql IS NOT NULL ORDER BY name").pluck().all();
      expect(indexes).toEqual(['task_container', 'task_owner', 'task_parent', 'task_site', 'task_waiting_organization', 'task_waiting_person']);
    } finally {
      r.db.close();
    }
    // Every table and every column that existed before keeps its values.
    const after = dumpFile(file);
    for (const table of Object.keys(before.tables)) {
      if (table === 'schema_migration') continue;
      const b = before.tables[table];
      const a = after.tables[table];
      if (!a || !b) throw new Error(table);
      const keep = b.columns.map((c) => a.columns.indexOf(c));
      expect(
        a.rows.map((row) => keep.map((i) => row[i])),
        table,
      ).toEqual(b.rows);
    }
  });

  it('the database refuses a missing site, a site on the Inbox, a needs_presence other than 0 or 1, a location without its site, a shared code and an empty name', () => {
    const r = migrated();
    try {
      const db = r.db;
      db.pragma('foreign_keys = ON');
      const set = (sql: string, ...params: unknown[]) => () => db.prepare(sql).run(...params);
      set(`INSERT INTO site (${COMMON_COLUMNS}, name, capture_code, rank) VALUES (${COMMON(SITE)}, 'Pohjala', 'pj', 'a')`)();
      expect(set(`INSERT INTO site (${COMMON_COLUMNS}, name, capture_code, rank) VALUES (${COMMON(SITE_2)}, 'Toinen', 'pj', 'b')`)).toThrow(/UNIQUE constraint failed: site.capture_code/);
      expect(set(`INSERT INTO site (${COMMON_COLUMNS}, name, rank) VALUES (${COMMON(SITE_2)}, '', 'b')`)).toThrow(/CHECK constraint failed/);
      expect(set(`INSERT INTO site (${COMMON_COLUMNS}, name, capture_code, rank) VALUES (${COMMON(SITE_2)}, 'Pitkä', 'abcdefghijklm', 'b')`)).toThrow(/CHECK constraint failed/);
      expect(set(`INSERT INTO location (${COMMON_COLUMNS}, site_id, name, rank) VALUES (${COMMON(LOCATION)}, '01KF0E44M0ZZZZZZZZZZZZZZZZ', 'Halli', 'a')`)).toThrow(
        /FOREIGN KEY constraint failed/,
      );
      set(`INSERT INTO location (${COMMON_COLUMNS}, site_id, name, rank) VALUES (${COMMON(LOCATION)}, ?, 'Halli', 'a')`, SITE)();
      expect(set("UPDATE task SET site_id = '01KF0E44M0ZZZZZZZZZZZZZZZZ' WHERE id = ?", TASK_TODO)).toThrow(/FOREIGN KEY constraint failed/);
      expect(set('UPDATE task SET needs_presence = 2 WHERE id = ?', TASK_TODO)).toThrow(/CHECK constraint failed/);
      expect(set('UPDATE task SET needs_presence = NULL WHERE id = ?', TASK_TODO)).toThrow(/NOT NULL constraint failed/);
      const inbox = db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string;
      expect(set('UPDATE container SET site_id = ? WHERE id = ?', SITE, inbox)).toThrow(/CHECK constraint failed/);
      // Allowed: a task with a site that needs presence, a project with a default site.
      set('UPDATE task SET site_id = ?, needs_presence = 1 WHERE id = ?', SITE, TASK_TODO)();
      set('UPDATE container SET site_id = ? WHERE id = ?', SITE, PROJECT)();
    } finally {
      r.db.close();
    }
  });
});
