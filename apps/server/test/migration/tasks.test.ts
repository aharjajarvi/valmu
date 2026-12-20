// Migration test of workspace migration 0005-tasks (task T-011 C1, C2, C8; spec § 12.2): a
// schema-4 database with its data upgrades to it unchanged, and the new table enforces its rules
// in the database itself. Trap T1: a task without a container is refused by the column, not only by
// the API: the test inserts it through SQL.
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, listTables, openDatabase, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'tasks');
const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const COMMON = (id: string) => `'${id}', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
const WORKSPACE_ID = '01KF0E44M0WSRANDQMPARTXYZ7';
const PROJECT = '01KF0E44M0C0000000000000A1';

/** A schema-4 database with its settings row (and so its Inbox) and one project. */
function schema4(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 4, { workspaceId: WORKSPACE_ID, name: 'Työ', createdBy: 'U1' });
  const db = openDatabase(file);
  db.prepare(`INSERT INTO container (${COMMON_COLUMNS}, kind, name, rank, status) VALUES (${COMMON(PROJECT)}, 'project', 'Covec', 'i', 'active')`).run();
  db.prepare(
    `INSERT INTO audit_log (${COMMON_COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES (${COMMON('01KF0E44M0C0000000000000AA')}, 'container', ?, ?, 1, 'U1', NULL, '${NOW}', '${NOW}', 'create', '{}', 'create')`,
  ).run(PROJECT, PROJECT);
  db.close();
  return file;
}

describe('workspace migration 0005-tasks (T-011)', () => {
  it('is workspace migration 5, adds the table task, and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(5);
    expect(MIGRATION?.changes).toBeUndefined();
  });

  it('upgrades a schema-4 database: every existing row is unchanged, the task table is new and empty, the invariants hold', () => {
    const file = schema4();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 5 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 4, 5, []]);
      expect(readStoredState(r.db).version).toBe(5);
      expect(listTables(r.db).map((t) => t.name)).toContain('task');
      expect(r.db.prepare('SELECT count(*) FROM task').pluck().get()).toBe(0);
      expect(r.invariants.violations).toEqual([]);
      const ours = INVARIANTS.filter((i) => i.id === 'task-container' || i.id === 'subtasks');
      expect(checkInvariants({ kind: 'workspace', db: r.db }, ours)).toEqual({ checked: 2, violations: [] });
    } finally {
      r.db.close();
    }
    const after = dumpFile(file);
    for (const table of Object.keys(before.tables)) {
      if (table !== 'schema_migration') expect(after.tables[table], table).toEqual(before.tables[table]);
    }
  });

  it('C1, trap T1: a task with a null container is refused by the database itself (NOT NULL), and so is a missing container (foreign key)', () => {
    const r = upgradeDatabase(schema4(), { kind: 'workspace', now, target: 5 });
    const db = r.db;
    try {
      const insert = (id: string, values: Record<string, unknown>) => {
        const columns = Object.keys(values);
        return db
          .prepare(`INSERT INTO task (${COMMON_COLUMNS}, ${columns.join(', ')}) VALUES (${COMMON(id)}, ${columns.map(() => '?').join(', ')})`)
          .run(...Object.values(values));
      };
      const base = { container_id: PROJECT, rank: 'i', title: 'Koeajo', status: 'todo' };
      insert('01KF0E44M0T0000000000000A1', base);
      expect(() => insert('01KF0E44M0T0000000000000A2', { ...base, container_id: null })).toThrow(/NOT NULL constraint failed: task.container_id/);
      expect(() => insert('01KF0E44M0T0000000000000A3', { rank: 'j', title: 'x', status: 'todo' })).toThrow(/NOT NULL constraint failed: task.container_id/);
      expect(() => insert('01KF0E44M0T0000000000000A4', { ...base, container_id: '01KF0E44M0NOSUCHCONTAINER0' })).toThrow(/FOREIGN KEY constraint failed/);
      // The container of a task cannot be removed or set to null afterwards either.
      expect(() => db.prepare('UPDATE task SET container_id = NULL').run()).toThrow(/NOT NULL constraint failed/);
      expect(() => db.prepare('DELETE FROM container WHERE id = ?').run(PROJECT)).toThrow(/FOREIGN KEY constraint failed/);
    } finally {
      db.close();
    }
  });

  it('C2 and the other column rules: no task is its own parent, a parent exists; status, priority, dates, rank, title and done_at are checked', () => {
    const r = upgradeDatabase(schema4(), { kind: 'workspace', now, target: 5 });
    const db = r.db;
    try {
      const insert = (id: string, values: Record<string, unknown>) => {
        const all = { container_id: PROJECT, rank: 'i', title: 'Tehtävä åäö 🧪', status: 'todo', ...values };
        const columns = Object.keys(all);
        return db
          .prepare(`INSERT INTO task (${COMMON_COLUMNS}, ${columns.join(', ')}) VALUES (${COMMON(id)}, ${columns.map(() => '?').join(', ')})`)
          .run(...Object.values(all));
      };
      insert('01KF0E44M0T0000000000000B1', { priority: 1, due_date: '2026-01-16', start_date: '2026-01-15', body_md: '# Otsikko' });
      insert('01KF0E44M0T0000000000000B2', { parent_task_id: '01KF0E44M0T0000000000000B1', status: 'done', done_at: NOW });
      const refused: [string, Record<string, unknown>, RegExp][] = [
        ['own parent', { parent_task_id: '01KF0E44M0T0000000000000C1' }, /CHECK constraint failed/],
        ['missing parent', { parent_task_id: '01KF0E44M0NOSUCHTASK000000' }, /FOREIGN KEY constraint failed/],
        ['status', { status: 'paused' }, /CHECK constraint failed/],
        ['priority', { priority: 4 }, /CHECK constraint failed/],
        ['due date', { due_date: '16.1.2026' }, /CHECK constraint failed/],
        ['start date', { start_date: '2026-1-5' }, /CHECK constraint failed/],
        ['empty rank', { rank: '' }, /CHECK constraint failed/],
        ['empty title', { title: '' }, /CHECK constraint failed/],
        ['done without done_at', { status: 'done' }, /CHECK constraint failed/],
        ['done_at while open', { done_at: NOW }, /CHECK constraint failed/],
      ];
      for (const [what, values, error] of refused) {
        expect(() => insert('01KF0E44M0T0000000000000C1', values), what).toThrow(error);
      }
      // The rules that span rows (same container, one level deep) are the invariant `subtasks`.
      insert('01KF0E44M0T0000000000000B3', { parent_task_id: '01KF0E44M0T0000000000000B2' });
      const subtasks = INVARIANTS.filter((i) => i.id === 'subtasks');
      expect(checkInvariants({ kind: 'workspace', db }, subtasks).violations.map((v) => v.problem)).toEqual([
        'task 01KF0E44M0T0000000000000B3: its parent 01KF0E44M0T0000000000000B2 is itself a subtask',
      ]);
    } finally {
      db.close();
    }
  });
});
