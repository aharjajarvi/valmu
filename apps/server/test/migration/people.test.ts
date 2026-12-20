// Migration test of workspace migration 0006-people (task T-014 C5; spec § 12.2): a schema-5
// database with tasks upgrades to it with every existing value unchanged; a waiting task gets the
// time it waits since; the new tables and the rebuilt task table enforce their rules in the
// database itself (trap T1: the rules are checked through SQL, not only through the API).
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, listTables, openDatabase, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'people');
const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const LATER = '2026-01-15T10:30:00.000Z';
const COMMON = (id: string, updated = NOW) => `'${id}', '${NOW}', 'U1', '${updated}', 'U1', 1, NULL`;
const WORKSPACE_ID = '01KF0E44M0WSRANDQMPARTXYZ7';
const PROJECT = '01KF0E44M0C0000000000000A1';
const TASK_TODO = '01KF0E44M0T0000000000000A1';
const TASK_WAITING = '01KF0E44M0T0000000000000A2';
const TASK_DONE = '01KF0E44M0T0000000000000A3';
const PERSON = '01KF0E44M0P0000000000000A1';
const ORGANIZATION = '01KF0E44M0R0000000000000A1';

function audit(db: ReturnType<typeof openDatabase>, id: string, entity: string, entityId: string, containerId: string | null, at = NOW): void {
  db.prepare(
    `INSERT INTO audit_log (${COMMON_COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES ('${id}', '${NOW}', 'U1', '${at}', 'U1', 1, NULL, ?, ?, ?, 1, 'U1', NULL, '${NOW}', '${at}', 'create', '{}', 'create')`,
  ).run(entity, entityId, containerId);
}

/** A schema-5 database with a project and three tasks: to do, waiting (changed later than created), done. */
function schema5(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 5, { workspaceId: WORKSPACE_ID, name: 'Työ', createdBy: 'U1' });
  const db = openDatabase(file);
  db.prepare(`INSERT INTO container (${COMMON_COLUMNS}, kind, name, rank, status) VALUES (${COMMON(PROJECT)}, 'project', 'Covec', 'i', 'active')`).run();
  audit(db, '01KF0E44M0C0000000000000AA', 'container', PROJECT, PROJECT);
  const task = db.prepare(
    `INSERT INTO task (${COMMON_COLUMNS}, container_id, parent_task_id, rank, title, body_md, status, priority, due_date, start_date, done_at, source_ref)
     VALUES (?, '${NOW}', 'U1', ?, 'U1', 1, NULL, ?, NULL, ?, 'åäö "Ö" 🧪', NULL, ?, 2, '2026-02-01', NULL, ?, NULL)`,
  );
  const insert = (id: string, rank: string, status: string, updated: string, doneAt: string | null) => {
    task.run(id, updated, PROJECT, rank, status, doneAt);
    // The audit row's ID: the task's with Q in place of T.
    audit(db, id.replace('M0T', 'M0Q'), 'task', id, PROJECT, updated);
  };
  db.transaction(() => {
    insert(TASK_TODO, 'a', 'todo', NOW, null);
    insert(TASK_WAITING, 'b', 'waiting', LATER, null);
    insert(TASK_DONE, 'c', 'done', NOW, NOW);
  })();
  db.close();
  return file;
}

function migrated(): ReturnType<typeof upgradeDatabase> {
  const r = upgradeDatabase(schema5(), { kind: 'workspace', now, target: 6 });
  expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 5, 6, []]);
  return r;
}

describe('workspace migration 0006-people (T-014)', () => {
  it('is workspace migration 6, adds organization and person, rebuilds task, and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(6);
    expect(MIGRATION?.changes).toBeUndefined();
  });

  it('upgrades a schema-5 database: every existing value is unchanged, a waiting task waits since its last change, the invariants hold', () => {
    const file = schema5();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 6 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 5, 6, []]);
      expect(readStoredState(r.db).version).toBe(6);
      expect(listTables(r.db).map((t) => t.name)).toEqual(expect.arrayContaining(['person', 'organization', 'task']));
      expect(r.db.prepare('SELECT count(*) FROM person').pluck().get()).toBe(0);
      const rows = r.db.prepare('SELECT id, owner_person_id, waiting_person_id, waiting_organization_id, waiting_since FROM task ORDER BY id').all();
      expect(rows).toEqual([
        { id: TASK_TODO, owner_person_id: null, waiting_person_id: null, waiting_organization_id: null, waiting_since: null },
        { id: TASK_WAITING, owner_person_id: null, waiting_person_id: null, waiting_organization_id: null, waiting_since: LATER },
        { id: TASK_DONE, owner_person_id: null, waiting_person_id: null, waiting_organization_id: null, waiting_since: null },
      ]);
      expect(r.invariants.violations).toEqual([]);
      const ours = INVARIANTS.filter((i) => i.id === 'waiting-on' || i.id === 'task-container' || i.id === 'subtasks');
      expect(checkInvariants({ kind: 'workspace', db: r.db }, ours)).toEqual({ checked: 3, violations: [] });
      // The indexes of the task table are back, and the new ones are there.
      const indexes = r.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'task' AND sql IS NOT NULL ORDER BY name").pluck().all();
      expect(indexes).toEqual(['task_container', 'task_owner', 'task_parent', 'task_waiting_organization', 'task_waiting_person']);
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

  it('trap T1: the database refuses a waiting-on without the status waiting, a task waiting on two, a done task with a waiting time, and a missing person', () => {
    const r = migrated();
    try {
      const db = r.db;
      db.pragma('foreign_keys = ON');
      db.prepare(`INSERT INTO organization (${COMMON_COLUMNS}, name, kind) VALUES (${COMMON(ORGANIZATION)}, 'Esimerkki Oy', 'supplier')`).run();
      db.prepare(`INSERT INTO person (${COMMON_COLUMNS}, name, organization_id, user_id) VALUES (${COMMON(PERSON)}, 'Matti', ?, 'U1')`).run(ORGANIZATION);
      const set = (sql: string, ...params: unknown[]) => () => db.prepare(sql).run(...params);
      expect(set('UPDATE task SET waiting_person_id = ? WHERE id = ?', PERSON, TASK_TODO)).toThrow(/CHECK constraint failed/);
      expect(set('UPDATE task SET waiting_person_id = ?, waiting_organization_id = ? WHERE id = ?', PERSON, ORGANIZATION, TASK_WAITING)).toThrow(/CHECK constraint failed/);
      expect(set('UPDATE task SET waiting_since = ? WHERE id = ?', NOW, TASK_DONE)).toThrow(/CHECK constraint failed/);
      expect(set('UPDATE task SET waiting_since = NULL WHERE id = ?', TASK_WAITING)).toThrow(/CHECK constraint failed/);
      expect(set("UPDATE task SET owner_person_id = '01KF0E44M0NOSUCHPERSON0000' WHERE id = ?", TASK_TODO)).toThrow(/FOREIGN KEY constraint failed/);
      expect(set("UPDATE person SET organization_id = '01KF0E44M0NOSUCHORGANIZAT1' WHERE id = ?", PERSON)).toThrow(/FOREIGN KEY constraint failed/);
      // Allowed: waiting on one person, an owner, and a person without an organization.
      set('UPDATE task SET waiting_person_id = ?, owner_person_id = ? WHERE id = ?', PERSON, PERSON, TASK_WAITING)();
      set('UPDATE person SET organization_id = NULL WHERE id = ?', PERSON)();
    } finally {
      r.db.close();
    }
  });

  it('the database refuses a person without a name, an organization of an unknown kind, and two people of one user', () => {
    const r = migrated();
    try {
      const db = r.db;
      const person = (id: string, name: string, userId: string | null) => () =>
        db.prepare(`INSERT INTO person (${COMMON_COLUMNS}, name, user_id) VALUES (${COMMON(id)}, ?, ?)`).run(name, userId);
      expect(person('01KF0E44M0P0000000000000B1', '', null)).toThrow(/CHECK constraint failed/);
      person('01KF0E44M0P0000000000000B2', 'Minä', 'U1')();
      expect(person('01KF0E44M0P0000000000000B3', 'Toinen minä', 'U1')).toThrow(/UNIQUE constraint failed: person.user_id/);
      // Any number of people without a user.
      person('01KF0E44M0P0000000000000B4', 'Ei käyttäjää', null)();
      person('01KF0E44M0P0000000000000B5', 'Ei käyttäjää 2', null)();
      expect(() => db.prepare(`INSERT INTO organization (${COMMON_COLUMNS}, name, kind) VALUES (${COMMON(ORGANIZATION)}, 'X', 'customer')`).run()).toThrow(
        /CHECK constraint failed/,
      );
    } finally {
      r.db.close();
    }
  });
});
